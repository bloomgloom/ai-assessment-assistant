import { recordColumns } from '../../lib/recordTitles';
import { lazy, Suspense, useState, useEffect, useCallback, useMemo, useRef, type CSSProperties } from 'react';
import { recordsApi, criteriaApi, classesApi, aiApi, settingsApi, activityApi } from '../../lib/api';
import { useAiBatchStore } from '../../stores/aiBatchStore';
import { useRecordsUnsavedStore } from '../../stores/recordsUnsavedStore';
import { Loader2 } from 'lucide-react';
import { RECORDS_CELL_HOVER_DELAY_MS, RECORDS_GUIDE_KEY, RECORDS_LAST_CLASS_KEY, RECORDS_PAGE_TEXT, RECORDS_VIEW_PREFS_PREFIX, SUBJECT_COMPREHENSIVE_DOMAIN, isWrittenExamFilter, writtenExamFilter } from './constants';
import { ClassItem, ContentItem, EvalItem, RecordsTreeNode, ScoreHistoryItem, ScoringContent, SpellcheckResult, Student, WrittenExam, WrittenExamScore } from './types';
import { useRecordsHeader } from './useRecordsHeader';
import { useAiEnabled } from '../../hooks/useAiEnabled';
import { useRecordsTree } from './useRecordsTree';
import { useRecordsUpload } from './useRecordsUpload';
import { saveBlob } from '../../lib/desktopFiles';
import { treeBackupFilename } from '../../lib/backupFilename';
import { diffChars, type Change } from 'diff';
import { StableTextarea } from '../../components/common/StableTextarea';
import { filterColumnGroups } from '../../components/common/HeaderViewControls';
import { BulkImportResultDialog } from '../../components/common/BulkImportResultDialog';
import { useResizableTable } from '../../components/common/useResizableTable';
import { RecordsFrozenHeader, RecordsFrozenStudentCells, recordsFrozenLayout } from '../../components/common/RecordsTableFrozenColumns';
import { ClaudeBatchResultsDialog } from '../../components/common/ClaudeBatchResultsDialog';
import { bulkExistingPolicyActions, isExistingArtifactsConflict, type BulkExistingPolicy } from '../../lib/bulkArtifactImport';
import { useRecordActions } from '../../hooks/useRecordActions';
import { ScoringReasonPopover } from './ScoringReasonPopover';
import { achievementLevel, calculateGradeTotal, calculateRelativeGrades, GradeCohort, isFiveGradeCohort } from './gradeAnalysis';
import { RankGradeValue } from './RankGradeValue';
import { useRememberedScroll } from '../../hooks/useRememberedScroll';
import { useStudentSelection } from './useStudentSelection';
import { RecordsFindDialog } from './RecordsFindDialog';
import { ContentHistoryCell } from './ContentHistoryCell';
import { findTargetClass, useRecordsFindTarget } from './useRecordsFindTarget';
import { recordsFindFieldKey, recordsStudentNumber, type RecordsFindField, type RecordsFindTarget } from './recordsFind';

const ArtifactViewer = lazy(() => import('../../components/ArtifactViewer'));

const RECORD_TEXTAREA_MIN_HEIGHT = 80;
const RECORD_ROW_CELL_PADDING = 8;
const rankTooltipTiming = { '--rank-hover-delay': `${RECORDS_CELL_HOVER_DELAY_MS}ms` } as CSSProperties;

function getDomainColumnDefaultWidth(type: string) {
  if (type === 'comments' || type === 'comments_item') return 200;
  if (type === 'artifact') return 56;
  if (type === 'total') return 64;
  if (type === 'written') return 76;
  if (type === 'written_answer') return 42;
  return 80;
}

function hasScoringCriteria(items: EvalItem[] | undefined) {
  return !!items?.some(item => item.item_type !== 'formula');
}

function normalizeStoredValue(value: unknown): string {
  if (value == null) return '';
  return String(value);
}

function stableContentStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableContentStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableContentStringify((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? '');
}

function formatScore(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '';
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, '');
}

function buildSpellcheckDiff(originalText: string, correctedText: string): Change[] {
  return diffChars(
    originalText.replace(/\r\n?/g, '\n').normalize('NFC'),
    correctedText.replace(/\r\n?/g, '\n').normalize('NFC')
  ).filter(part => !part.removed);
}

interface RecordsViewPrefs {
  showWritten?: boolean;
  writtenViewKey?: string;
  writtenViewKeys?: Record<number, string>;
  showScoring?: boolean;
  showComments?: boolean;
  showActivity?: boolean;
  showComprehensive?: boolean;
  domainFilter?: string;
}

function writtenViewKey(classId: number, exams: WrittenExam[]) {
  return `${classId}:${exams.map(exam => exam.file_id).filter(Boolean).sort().join(',')}`;
}

function savedWrittenViewKey(prefs: RecordsViewPrefs | null, classId: number) {
  return prefs?.writtenViewKeys?.[classId]
    ?? (prefs?.writtenViewKey?.startsWith(`${classId}:`) ? prefs.writtenViewKey : undefined);
}

function recordsDomainKey(domain: { name: string; __kind?: string }) {
  return domain.__kind === 'written' ? `written:${domain.name}` : domain.name;
}

interface BulkZipUploadResultItem {
  path: string;
  status: 'uploaded' | 'unmatched' | 'conflict' | 'read_error' | 'unchanged' | 'ready' | 'existing';
  studentId?: number;
  student?: string;
  filename?: string;
  reason?: string;
}

interface BulkZipUploadResult {
  message: string;
  count: number;
  total: number;
  studentCount: number;
  unmatchedCount: number;
  conflictCount: number;
  errorCount: number;
  skippedCount?: number;
  existingStudentCount?: number;
  existingArtifactCount?: number;
  readyCount?: number;
  results: BulkZipUploadResultItem[];
  failed?: boolean;
  requiresExistingPolicy?: boolean;
}

type PendingBulkArtifactUpload = { file?: File; folderPath?: string };

function recordsViewPrefsKey(classItem: ClassItem) {
  return [
    RECORDS_VIEW_PREFS_PREFIX,
    classItem.year,
    classItem.semester,
    classItem.grade,
    classItem.subject,
  ].join(':');
}

function readRecordsViewPrefs(classItem: ClassItem): RecordsViewPrefs | null {
  try {
    const raw = localStorage.getItem(recordsViewPrefsKey(classItem));
    return raw ? JSON.parse(raw) as RecordsViewPrefs : null;
  } catch {
    return null;
  }
}

function writeRecordsViewPrefs(classItem: ClassItem, prefs: RecordsViewPrefs) {
  localStorage.setItem(recordsViewPrefsKey(classItem), JSON.stringify(prefs));
}

export function useRecordsPage() {
  const aiEnabled = useAiEnabled();
  const [llmProvider, setLlmProvider] = useState('');
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [subjects, setSubjects] = useState<any[]>([]);
  const [selectedClass, setSelectedClass] = useState<ClassItem | null>(null);
  const [loadingClass, setLoadingClass] = useState(false);
  const [selectedDomain, setSelectedDomain] = useState<string>('');

  const [students, setStudents] = useState<Student[]>([]);
  const [evalItems, setEvalItems] = useState<EvalItem[]>([]);

  const [contents, setContents] = useState<Record<string, any>>({});
  const [savedContents, setSavedContents] = useState<Record<string, any>>({});
  const [evalItemsMap, setEvalItemsMap] = useState<Record<string, EvalItem[]>>({});
  const [commentsItemsMap, setCommentsItemsMap] = useState<Record<string, ReturnType<typeof recordColumns>>>({});
  const [writtenExams, setWrittenExams] = useState<WrittenExam[]>([]);
  const [writtenScores, setWrittenScores] = useState<Record<string, string>>({});
  const [writtenAnswers, setWrittenAnswers] = useState<Record<string, WrittenExamScore['answers']>>({});
  const [gradeCohort, setGradeCohort] = useState<{ classId: number; data: GradeCohort } | null>(null);
  const [scoreHistories, setScoreHistories] = useState<ScoreHistoryItem[]>([]);
  const [activeScoreReason, setActiveScoreReason] = useState<string | null>(null);
  const [manualScoreReasons, setManualScoreReasons] = useState<Record<string, string>>({});
  const [manualScoreEdits, setManualScoreEdits] = useState<Set<string>>(new Set());
  const [activitySummaries, setActivitySummaries] = useState<Record<number, string>>({});

  const recordActions = useRecordActions();
  const editingLocked = recordActions.activeAction === 'save' || recordActions.activeAction === 'restore';
  const [uploadingZip, setUploadingZip] = useState(false);
  const [artifactRefreshKey, setArtifactRefreshKey] = useState(0);
  const [spellcheckingIds, setSpellcheckingIds] = useState<Set<number>>(new Set());
  const [spellcheckDiffs, setSpellcheckDiffs] = useState<Record<number, Change[]>>({});
  const [focusedSpellcheckId, setFocusedSpellcheckId] = useState<number | null>(null);
  const [spellcheckProgress, setSpellcheckProgress] = useState<{ completed: number; total: number } | null>(null);
  const [spellcheckStopping, setSpellcheckStopping] = useState(false);
  const [showScoring, setShowScoring] = useState(true);
  const [showComments, setShowComments] = useState(true);
  const [showActivity, setShowActivity] = useState(false);
  const [showComprehensive, setShowComprehensive] = useState(true);
  const [domainFilter, setDomainFilter] = useState<string>('all');
  const [showFind, setShowFind] = useState(false);
  const tableViewKey = `records:${selectedClass?.id ?? 0}`;
  const [selectedStudentIds, setSelectedStudentIds] = useStudentSelection(tableViewKey, students);
  const tableScrollRef = useRememberedScroll<HTMLDivElement>(tableViewKey, !!selectedClass && !loadingClass && students.length > 0);
  const [deleting, setDeleting] = useState(false);
  const [showClaudeBatchDialog, setShowClaudeBatchDialog] = useState(false);
  const [bulkZipResult, setBulkZipResult] = useState<BulkZipUploadResult | null>(null);
  const [pendingBulkArtifactUpload, setPendingBulkArtifactUpload] = useState<PendingBulkArtifactUpload | null>(null);

  const [showGuide, setShowGuide] = useState(() => localStorage.getItem(RECORDS_GUIDE_KEY) !== '1');
  const recordsTree = useRecordsTree(classes);
  const spellcheckAbortRef = useRef<AbortController | null>(null);
  const recordsRestoredRef = useRef(false);

  const fullRecordsInputRef = useRef<HTMLInputElement>(null);
  const spellcheckHighlightRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const {
    tableRef,
    columnWidths: colWidths,
    rowHeights,
    handleColumnResizeStart: handleResizeStart,
    renderCellResizeHandles,
    handleKeyNavigation: handleKeyNav,
  } = useResizableTable<number>({
    storageKey: 'records',
    defaultRowHeight: RECORD_TEXTAREA_MIN_HEIGHT,
    minRowHeight: 1,
    rowHeightOffset: RECORD_ROW_CELL_PADDING,
  });
  const aiBatchJob = useAiBatchStore(state => state.currentJob);
  const claudeBatchJobs = useAiBatchStore(state => state.claudeBatchJobs);
  const aiBatchUpdates = useAiBatchStore(state => state.updates);
  const startAiBatch = useAiBatchStore(state => state.startBatch);
  const loadClaudeBatchJobs = useAiBatchStore(state => state.loadClaudeBatchJobs);
  const startClaudeBatch = useAiBatchStore(state => state.startClaudeBatch);
  const startClaudeSpellcheckBatch = useAiBatchStore(state => state.startClaudeSpellcheckBatch);
  const checkClaudeBatchResults = useAiBatchStore(state => state.checkClaudeBatchResults);
  const isAiCellLocked = useAiBatchStore(state => state.isCellLocked);
  const hasLockedAiCells = useAiBatchStore(state => state.hasLockedCells);
  const setHasUnsavedRecords = useRecordsUnsavedStore(state => state.setHasUnsavedChanges);
  const appliedUpdateCountRef = useRef(0);
  const classSelectionRef = useRef(0);
  const batchGenerating = aiBatchJob?.status === 'running' || aiBatchJob?.status === 'stopping';
  const isDirty = useMemo(
    () => manualScoreEdits.size > 0
      || stableContentStringify(contents) !== stableContentStringify(savedContents),
    [manualScoreEdits, contents, savedContents]
  );
  const scoreHistoriesByCell = useMemo(() => {
    const grouped: Record<string, ScoreHistoryItem[]> = {};
    for (const item of scoreHistories) {
      const key = `${item.student_id}||${item.domain}||${item.item_name}`;
      (grouped[key] ||= []).push(item);
    }
    return grouped;
  }, [scoreHistories]);
  useEffect(() => {
    let cancelled = false;
    settingsApi.get()
      .then((res) => {
        if (!cancelled) setLlmProvider(String(res.data?.provider || ''));
      })
      .catch(() => {
        if (!cancelled) setLlmProvider('');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const classClaudeBatchJobs = useMemo(
    () => selectedClass
      ? claudeBatchJobs
        .filter((job) => job.classId === selectedClass.id && String(job.contentType) !== 'activity')
        .sort((a, b) => a.startedAt - b.startedAt)
      : [],
    [claudeBatchJobs, selectedClass]
  );

  useEffect(() => {
    if (!selectedClass) return;
    void loadClaudeBatchJobs(selectedClass.id);
  }, [loadClaudeBatchJobs, selectedClass]);

  useEffect(() => {
    setHasUnsavedRecords(isDirty);
    return () => setHasUnsavedRecords(false);
  }, [isDirty, setHasUnsavedRecords]);

  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      if ((window as any).__allowNextUnload === true) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDirty]);

  const loadData = useCallback(async () => {
    const [cr, sr] = await Promise.all([classesApi.getAll(), criteriaApi.getSubjects()]);
    setClasses(cr.data);
    setSubjects(sr.data);
    return { classes: cr.data as ClassItem[], subjects: sr.data };
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const parseContent = (c: string) => {
    try {
      if (c.trim().startsWith('{')) return JSON.parse(c);
      return { text: c };
    } catch {
      return { text: c };
    }
  };

  const countTextBytes = (text: string) => new TextEncoder().encode(text).length + text.split('\n').length - 1;

  const refreshSpellcheckDiff = (studentId: number, originalText?: string, correctedText?: string) => {
    const source = originalText
      ?? String(contents[`${studentId}_comments_${SUBJECT_COMPREHENSIVE_DOMAIN}`]?.text || '');
    const result = correctedText
      ?? String(contents[`${studentId}_spellcheck_${SUBJECT_COMPREHENSIVE_DOMAIN}`]?.text || '');
    setSpellcheckDiffs(prev => ({
      ...prev,
      [studentId]: buildSpellcheckDiff(source, result),
    }));
  };

  const loadDomainData = useCallback(async (c: ClassItem) => {
    const selection = classSelectionRef.current;
    // Load students
    const str = await fetch(`/api/classes/${c.id}/students`);
    const sData = await str.json();
    sData.sort((a: Student, b: Student) => a.student_num - b.student_num);

    const subj = subjects.find(s => s.year === c.year && s.semester === c.semester && s.grade === c.grade && s.subject === c.subject);
    // Load eval items for all fixed domains
    const eMap: Record<string, EvalItem[]> = {};
    for (const fd of subj?.fixedDomains || []) {
      const er = await criteriaApi.getEval(c.year, c.semester, c.grade, c.subject, fd.name);
      eMap[fd.name] = er.data;
    }

    // Load comments activity items for all domains
    const siMap: Record<string, ReturnType<typeof recordColumns>> = {};
    const allDoms = [...(subj?.fixedDomains || []), ...(subj?.customDomains || [])];
    await Promise.all(allDoms.map(async (d: any) => {
      try {
        const sr = await criteriaApi.getComments(c.year, c.semester, c.grade, c.subject, d.name);
        siMap[d.name] = recordColumns(sr.data);
      } catch { siMap[d.name] = []; }
    }));

    // Load all content
    const [cr, wr, ar, hr, cohort] = await Promise.all([
      fetch(`/api/records/classes/${c.id}/content`),
      recordsApi.getWrittenExams(c.id),
      activityApi.getSemesterSummaries(c.id),
      recordsApi.getScoreHistory(c.id),
      recordsApi.getGradeCohort(c.id).then(response => response.data as GradeCohort, () => null),
    ]);
    const cData = await cr.json() as ContentItem[];
    const map: Record<string, any> = {};
    for (const item of cData) {
      map[`${item.student_id}_${item.content_type}_${item.domain}`] = parseContent(item.content);
    }
    const writtenData = wr.data as { exams: WrittenExam[]; scores: WrittenExamScore[] };
    const writtenScoreMap: Record<string, string> = {};
    const writtenAnswerMap: Record<string, WrittenExamScore['answers']> = {};
    for (const item of writtenData.scores || []) {
      writtenScoreMap[`${item.student_id}_${item.domain_name}`] = item.score ?? '';
      writtenAnswerMap[`${item.student_id}_${item.domain_name}`] = item.answers;
    }
    if (selection !== classSelectionRef.current) return null;
    setStudents(sData);
    setEvalItemsMap(eMap);
    setCommentsItemsMap(siMap);
    setWrittenExams(writtenData.exams || []);
    setWrittenScores(writtenScoreMap);
    setWrittenAnswers(writtenAnswerMap);
    setScoreHistories(hr.data || []);
    setGradeCohort(cohort && Array.isArray(cohort.students) ? { classId: c.id, data: cohort } : null);
    setManualScoreReasons({});
    setManualScoreEdits(new Set());
    setActivitySummaries(Object.fromEntries((ar.data || []).map((item: any) => [Number(item.student_id), String(item.summary || '')])));
    setContents(map);
    setSavedContents(map);
    setSpellcheckDiffs({});
    setFocusedSpellcheckId(null);
    return { evalItemsMap: eMap, commentsItemsMap: siMap, writtenExams: writtenData.exams || [] };
  }, [subjects]);

  const handleSelectClass = useCallback(async (c: ClassItem, options?: { focusWritten?: string }) => {
    if (isDirty && !confirm('저장되지 않은 변경 사항이 있습니다. 이동하시겠습니까?')) return;
    const selection = ++classSelectionRef.current;
    setLoadingClass(true);
    const loaded = await loadDomainData(c).catch(error => {
      if (selection === classSelectionRef.current) {
        setLoadingClass(false);
        alert(error?.response?.data?.error || '채점 기록을 불러오지 못했습니다.');
      }
      return null;
    });
    if (!loaded || selection !== classSelectionRef.current) return;
    setSelectedClass(c);
    setSelectedDomain('');
    localStorage.setItem(RECORDS_LAST_CLASS_KEY, String(c.id));
    const subj = subjects.find(s => s.year === c.year && s.semester === c.semester && s.grade === c.grade && s.subject === c.subject);
    const fixedDomains = subj?.fixedDomains || [];
    const allDomains = [...fixedDomains, ...(subj?.customDomains || [])];
    const hasPerformanceScoring = fixedDomains.some((d: any) => hasScoringCriteria(loaded.evalItemsMap[d.name]));
    const hasWrittenExam = loaded.writtenExams.some(exam => exam.file_id);
    const defaultShowComments = allDomains.some((d: any) => (loaded.commentsItemsMap[d.name] || []).length > 0);
    const savedPrefs = readRecordsViewPrefs(c);
    const currentWrittenKey = writtenViewKey(c.id, loaded.writtenExams);
    const previousWrittenKey = savedWrittenViewKey(savedPrefs, c.id);
    const newWrittenExam = hasWrittenExam && previousWrittenKey !== undefined && previousWrittenKey !== currentWrittenKey;
    const canOpenScoring = hasPerformanceScoring || loaded.writtenExams.length > 0;
    const finalShowScoring = canOpenScoring && (
      !!options?.focusWritten || newWrittenExam
        || (savedPrefs?.showScoring ?? (savedPrefs?.showWritten === true || hasPerformanceScoring || hasWrittenExam))
    );
    const restoredShowComments = savedPrefs?.showComments ?? defaultShowComments;
    const restoredShowActivity = savedPrefs?.showActivity === true;
    const restoredShowComprehensive = savedPrefs?.showComprehensive ?? true;
    const allowedDomains = [
      ...fixedDomains.map((d: any) => d.name),
      ...(restoredShowComments ? (subj?.customDomains || []).map((d: any) => d.name) : []),
      ...(finalShowScoring ? loaded.writtenExams.map(exam => writtenExamFilter(exam.domain_name)) : []),
    ];
    const focused = options?.focusWritten ? writtenExamFilter(options.focusWritten) : '';
    const restoredDomain = allowedDomains.includes(focused) ? focused
      : savedPrefs?.domainFilter && allowedDomains.includes(savedPrefs.domainFilter) ? savedPrefs.domainFilter : 'all';
    const finalShowComments = defaultShowComments ? restoredShowComments : false;
    const finalShowComprehensive = restoredShowComprehensive || (!finalShowScoring && !finalShowComments && !restoredShowActivity);
    setDomainFilter(restoredDomain);
    setShowScoring(finalShowScoring);
    setShowComments(finalShowComments);
    setShowActivity(restoredShowActivity);
    setShowComprehensive(finalShowComprehensive);
    setLoadingClass(false);
  }, [isDirty, loadDomainData, subjects]);

  // 마지막 선택 강의실 복원
  useEffect(() => {
    if (recordsRestoredRef.current || classes.length === 0 || subjects.length === 0) return;
    recordsRestoredRef.current = true;
    const savedId = localStorage.getItem(RECORDS_LAST_CLASS_KEY);
    if (!savedId) return;
    const cls = classes.find(c => c.id === Number(savedId));
    if (cls) handleSelectClass(cls);
  }, [classes, subjects, handleSelectClass]);

  const hideGuide = () => {
    localStorage.setItem(RECORDS_GUIDE_KEY, '1');
    setShowGuide(false);
  };

  const recordsUpload = useRecordsUpload({
    selectedClass,
    setClasses,
    setSelectedClass,
    setStudents,
    setContents,
    setSavedContents,
    onSelectClass: handleSelectClass,
  });

  const handleDeleteScoring = useCallback(async (c: ClassItem) => {
    const label = `${c.year}학년도 ${c.semester}학기 ${c.grade}학년 ${c.subject} ${c.room}`;
    if (!confirm(`"${label}" 채점 파일을 삭제하시겠습니까?\n수업 데이터와 세특 파일은 유지됩니다.`)) return;
    try {
      await classesApi.deleteScoring(c.id);
      if (selectedClass?.id === c.id) {
        setSelectedClass(prev => prev ? { ...prev, scoring_filename: '' } : prev);
        setShowScoring(false);
        setShowComments(!!selectedClass.comments_filename);
        setShowComprehensive(!!selectedClass.comments_filename);
      }
      await loadData();
    } catch (err: any) {
      alert(err?.response?.data?.error || '채점 파일 삭제 중 오류가 발생했습니다.');
    }
  }, [selectedClass, loadData]);

  const handleDeleteComments = useCallback(async (c: ClassItem) => {
    const label = `${c.year}학년도 ${c.semester}학기 ${c.grade}학년 ${c.subject} ${c.room}`;
    if (!confirm(`"${label}" 세특 파일을 삭제하시겠습니까?\n학생 개인번호도 초기화됩니다.`)) return;
    try {
      await classesApi.deleteComments(c.id);
      if (selectedClass?.id === c.id) {
        setSelectedClass(prev => prev ? { ...prev, comments_filename: '' } : prev);
        setShowComments(false);
        setShowComprehensive(false);
        setShowScoring(!!selectedClass.scoring_filename);
      }
      await loadData();
    } catch (err: any) {
      alert(err?.response?.data?.error || '세특 파일 삭제 중 오류가 발생했습니다.');
    }
  }, [selectedClass, loadData]);

  const handleSelectDomain = useCallback(async (c: ClassItem, d: string) => {
    // Legacy support if needed, but tree no longer calls this.
  }, []);

  const handleDeleteWrittenExam = useCallback(async (classItem: ClassItem) => {
    if (!confirm(`"${classItem.room}"의 지필 파일, 정오 및 점수를 삭제하시겠습니까?`)) return;
    try {
      await classesApi.deleteWrittenExams(classItem.id);
      setClasses(current => current.map(item => item.id === classItem.id ? { ...item, has_written_exam: 0 } : item));
      if (selectedClass?.id === classItem.id) {
        setWrittenExams(current => current.map(exam => ({ ...exam, file_id: null, filename: null, questions: [] })));
        setWrittenScores({});
        setWrittenAnswers({});
      }
    } catch (err: any) {
      alert(err?.response?.data?.error || '지필 평가 파일 삭제 중 오류가 발생했습니다.');
    }
  }, [selectedClass]);

  const updateContent = (studentId: number, type: 'scoring' | 'comments' | 'spellcheck', field: string, value: string, explicitDomain?: string) => {
    setContents(prev => {
      const targetDomain = explicitDomain || selectedDomain;
      const key = `${studentId}_${type}_${targetDomain}`;
      const obj = prev[key] || {};

      const newObj = { ...obj, [field]: value };
      if (type === 'scoring' && field !== 'total' && newObj.__reasons) {
        const nextReasons = { ...(newObj.__reasons as Record<string, string>) };
        delete nextReasons[field];
        newObj.__reasons = nextReasons;
      }

      // Auto-calc total if evaluating scoring
      if (type === 'scoring' && explicitDomain && evalItemsMap[explicitDomain]) {
        let total = 0;
        let base = 0;
        evalItemsMap[explicitDomain].forEach(item => {
          if (item.item_type === 'formula') base = Number(item.score) || 0;
          else if (item.item_type === 'llm') total += (Number(newObj[item.name]) || 0);
        });
        newObj['total'] = total + base;
      }

      return { ...prev, [key]: newObj };
    });
  };

  const updateScoringScore = (studentId: number, domain: string, field: string, value: string) => {
    const contentKey = `${studentId}_scoring_${domain}`;
    const editKey = `${contentKey}||${field}`;
    setManualScoreEdits(prev => prev.has(editKey) ? prev : new Set(prev).add(editKey));
    setContents(prev => {
      const current = prev[contentKey] || {};
      const nextReasons = { ...(current.__reasons || {}) };
      if (!manualScoreEdits.has(editKey)) delete nextReasons[field];
      const newObj = { ...current, [field]: value, __reasons: nextReasons };
      let total = 0;
      let base = 0;
      (evalItemsMap[domain] || []).forEach(item => {
        if (item.item_type === 'formula') base = Number(item.score) || 0;
        else total += Number(newObj[item.name]) || 0;
      });
      newObj.total = total + base;
      return { ...prev, [contentKey]: newObj };
    });
  };

  const updateManualScoreReason = (contentKey: string, field: string, reason: string) => {
    const editKey = `${contentKey}||${field}`;
    setManualScoreReasons(prev => ({ ...prev, [editKey]: reason }));
    setContents(prev => {
      const current = prev[contentKey] || {};
      return {
        ...prev,
        [contentKey]: {
          ...current,
          __reasons: { ...(current.__reasons || {}), [field]: reason },
        },
      };
    });
  };

  const selectedStudents = useMemo(
    () => students.filter((student) => selectedStudentIds.has(student.id)),
    [students, selectedStudentIds]
  );
  const allStudentsSelected = students.length > 0 && selectedStudentIds.size === students.length;

  const toggleStudentSelection = (studentId: number) => {
    setSelectedStudentIds(prev => {
      const next = new Set(prev);
      if (next.has(studentId)) next.delete(studentId);
      else next.add(studentId);
      return next;
    });
  };

  const toggleAllStudents = () => {
    setSelectedStudentIds(prev => (
      prev.size === students.length ? new Set() : new Set(students.map(student => student.id))
    ));
  };

  const applyGeneratedContent = (studentId: number, type: 'scoring' | 'comments', domain: string, content: string | null) => {
    if (!content) return;
    setContents(prev => ({
      ...prev,
      [`${studentId}_${type}_${domain}`]: parseContent(content),
    }));
  };

  const isContentFieldDirty = (key: string, field: string) => {
    return normalizeStoredValue(contents[key]?.[field]) !== normalizeStoredValue(savedContents[key]?.[field]);
  };

  const isScoringReasonDirty = (key: string, field: string) => {
    return normalizeStoredValue((contents[key] as ScoringContent | undefined)?.__reasons?.[field])
      !== normalizeStoredValue((savedContents[key] as ScoringContent | undefined)?.__reasons?.[field]);
  };

  const dirtyControlClass = (dirty: boolean) =>
    dirty ? 'bg-amber-50 border-amber-300 focus:border-amber-500 focus:ring-amber-400' : '';

  const llmErrorTooltip = (scoreData?: Record<string, any>, commentsData?: Record<string, any>) => {
    const parts: string[] = [];
    const scoringError = String(scoreData?.__llmError || '').trim();
    const scoringResult = String(scoreData?.__llmErrorResult || '').trim();
    const commentsError = String(commentsData?.__llmError || '').trim();
    const commentsResult = String(commentsData?.__llmErrorResult || '').trim();
    if (scoringError || scoringResult) {
      parts.push(['[채점 오류]', scoringError, scoringResult].filter(Boolean).join('\n'));
    }
    if (commentsError || commentsResult) {
      parts.push(['[기록/세특 오류]', commentsError, commentsResult].filter(Boolean).join('\n'));
    }
    return parts.join('\n\n').trim();
  };

  const renderLlmErrorTooltip = (message: string) => {
    if (!message) return null;
    return (
      <div className="pointer-events-none absolute left-1/2 top-full z-50 mt-2 hidden max-h-80 w-96 max-w-[min(24rem,calc(100vw-2rem))] -translate-x-1/2 overflow-auto rounded-md border border-rose-200 bg-rose-50 p-3 text-left text-xs font-normal leading-relaxed text-rose-950 shadow-lg ring-1 ring-rose-100 group-hover:block group-focus-within:block">
        <div className="mb-1 text-[11px] font-semibold text-rose-700">LLM 오류</div>
        <div className="whitespace-pre-wrap">{message}</div>
      </div>
    );
  };

  useEffect(() => {
    if (aiBatchUpdates.length < appliedUpdateCountRef.current) {
      appliedUpdateCountRef.current = 0;
    }
    if (!selectedClass) return;
    const pendingUpdates = aiBatchUpdates.slice(appliedUpdateCountRef.current)
      .filter(update => update.contentType !== 'activity' && (!update.classId || update.classId === selectedClass.id));
    if (!pendingUpdates.length) return;

    const spellcheckUpdates = pendingUpdates.filter(update => update.contentType === 'spellcheck');
    if (spellcheckUpdates.length) {
      setSpellcheckDiffs(prev => {
        const next = { ...prev };
        for (const update of spellcheckUpdates) {
          if (!update.content) continue;
          try {
            const parsed = JSON.parse(update.content) as SpellcheckResult;
            if (!parsed.correctedText) continue;
            const originalText = String(contents[`${update.studentId}_comments_${SUBJECT_COMPREHENSIVE_DOMAIN}`]?.text || '');
            next[update.studentId] = buildSpellcheckDiff(originalText, parsed.correctedText);
          } catch {
            // 형식이 잘못된 배치 결과는 기존 diff를 유지합니다.
          }
        }
        return next;
      });
      const errorCount = spellcheckUpdates.filter(update => update.error).length;
      if (errorCount) window.setTimeout(() => alert(`교정 배치 결과 ${errorCount}건을 반영하지 못했습니다.`), 0);
    }

    setContents(prev => {
      let next = prev;
      for (const update of pendingUpdates) {
        if (!students.some(student => student.id === update.studentId)) continue;
        if (update.contentType === 'spellcheck') {
          if (!update.content) continue;
          try {
            const parsed = JSON.parse(update.content) as SpellcheckResult;
            if (!parsed.correctedText) continue;
            next = {
              ...next,
              [`${update.studentId}_spellcheck_${SUBJECT_COMPREHENSIVE_DOMAIN}`]: {
                text: parsed.correctedText,
              },
            };
          } catch {
            // 형식이 잘못된 배치 결과는 기존 교정 내용을 유지합니다.
          }
          continue;
        }
        const key = `${update.studentId}_${update.contentType}_${update.domain}`;
        const generatedContent = update.content ? parseContent(update.content) : {};
        const nextContent = update.error
          ? {
              ...generatedContent,
              __llmError: update.error,
              __llmErrorResult: update.llmResult,
            }
          : generatedContent;
        next = {
          ...next,
          [key]: nextContent,
        };
      }
      return next;
    });
    appliedUpdateCountRef.current = aiBatchUpdates.length;
  }, [aiBatchUpdates, selectedClass, students]);

  const runSpellcheckComprehensive = async (studentId: number, text: string, signal?: AbortSignal) => {
    const trimmed = text.trim();
    if (!trimmed) {
      alert('맞춤법 검사할 세특 내용이 없습니다.');
      return;
    }

    setSpellcheckingIds(prev => new Set(prev).add(studentId));

    try {
      const res = await aiApi.spellcheck({ text }, signal);
      const correctedText = String(res.data.correctedText || text);
      setContents(prev => ({
        ...prev,
        [`${studentId}_spellcheck_${SUBJECT_COMPREHENSIVE_DOMAIN}`]: {
          text: correctedText,
        },
      }));
      setSpellcheckDiffs(prev => ({
        ...prev,
        [studentId]: buildSpellcheckDiff(text, correctedText),
      }));
    } catch (err: any) {
      if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') return;
      const message = err?.response?.data?.error || '맞춤법 검사 중 오류가 발생했습니다.';
      alert(message);
    } finally {
      setSpellcheckingIds(prev => {
        const next = new Set(prev);
        next.delete(studentId);
        return next;
      });
    }
  };

  const handleBatchSpellcheck = async () => {
    const targetStudents = selectedStudents.length > 0 ? selectedStudents : students;
    if (!targetStudents.length) return;

    const controller = new AbortController();
    spellcheckAbortRef.current = controller;
    setSpellcheckStopping(false);
    setSpellcheckProgress({ completed: 0, total: targetStudents.length });
    try {
      for (let i = 0; i < targetStudents.length; i++) {
        if (controller.signal.aborted) break;
        const student = targetStudents[i];
        const key = `${student.id}_comments_${SUBJECT_COMPREHENSIVE_DOMAIN}`;
        const text = contents[key]?.text || '';
        if (text.trim()) await runSpellcheckComprehensive(student.id, text, controller.signal);
        setSpellcheckProgress({ completed: i + 1, total: targetStudents.length });
      }
    } finally {
      setSpellcheckProgress(null);
      setSpellcheckStopping(false);
      spellcheckAbortRef.current = null;
    }
  };

  const handleStartClaudeSpellcheckBatch = async () => {
    if (!selectedClass) return;
    if (llmProvider !== 'anthropic') {
      alert('현재 선택한 AI 공급자는 배치 요청을 지원하지 않습니다.');
      return;
    }
    const targetStudents = selectedStudents.length > 0 ? selectedStudents : students;
    const items = targetStudents
      .map(student => ({
        studentId: student.id,
        text: String(contents[`${student.id}_comments_${SUBJECT_COMPREHENSIVE_DOMAIN}`]?.text || '').trim(),
      }))
      .filter(item => item.text);
    if (!items.length) {
      alert('교정할 세특 내용이 없습니다.');
      return;
    }
    if (!confirm(`${items.length}명 대상 교정 배치 요청을 실행하시겠습니까?`)) return;
    const submitted = await startClaudeSpellcheckBatch({
      classId: selectedClass.id,
      classLabel: `${selectedClass.year}학년도 ${selectedClass.semester}학기 ${selectedClass.grade}학년 ${selectedClass.subject} ${selectedClass.room}`,
      items,
    });
    if (!submitted) alert('교정 배치 요청을 제출하지 못했습니다.');
  };

  const applySpellcheckResult = async (studentId: number) => {
    const correctedText = String(
      contents[`${studentId}_spellcheck_${SUBJECT_COMPREHENSIVE_DOMAIN}`]?.text || ''
    );
    if (!correctedText) return;

    const key = `${studentId}_comments_${SUBJECT_COMPREHENSIVE_DOMAIN}`;
    const nextContent = { text: correctedText };
    setContents(prev => ({ ...prev, [key]: nextContent }));
    setSpellcheckDiffs(prev => ({
      ...prev,
      [studentId]: buildSpellcheckDiff(correctedText, correctedText),
    }));
  };

  const handleSaveAll = () => {
    if (!selectedClass) return;
    return recordActions.save({
      hasChanges: isDirty,
      persist: async () => {
        const promises = [];
        const savedKeys: string[] = [];
        const studentIds = new Set(students.map(student => student.id));
        for (const [key, content] of Object.entries(contents)) {
          const match = /^(\d+)_(scoring|comments|spellcheck)_([\s\S]+)$/.exec(key);
          if (!match || !content) continue;
          const [, id, type, domain] = match;
          const studentId = Number(id);
          if (!studentIds.has(studentId)) continue;

          const scoreChanges = type === 'scoring'
            ? Object.fromEntries((evalItemsMap[domain] || [])
              .filter(item => item.item_type === 'llm')
              .filter(item => manualScoreEdits.has(`${key}||${item.name}`)
                || isContentFieldDirty(key, item.name) || isScoringReasonDirty(key, item.name))
              .map(item => {
                const editKey = `${key}||${item.name}`;
                const source = manualScoreEdits.has(editKey) ? 'manual' as const : 'llm' as const;
                const reason = source === 'manual'
                  ? String(manualScoreReasons[editKey] || '').trim()
                  : String((content as ScoringContent).__reasons?.[item.name] || '').trim();
                return [item.name, { source, reason }];
              }))
            : undefined;
          const hasScoreChanges = scoreChanges && Object.keys(scoreChanges).length > 0;
          if (!hasScoreChanges && stableContentStringify(content) === stableContentStringify(savedContents[key])) continue;

          savedKeys.push(key);
          promises.push(recordsApi.saveStudentContent(studentId, {
            content_type: type,
            domain,
            content: JSON.stringify(content),
            ...(hasScoreChanges ? { score_changes: scoreChanges } : {}),
          }));
        }
        const results = await Promise.allSettled(promises);
        return {
          savedKeys: savedKeys.filter((_, index) => results[index].status === 'fulfilled'),
          failure: results.find(result => result.status === 'rejected'),
        };
      },
      onSaved: async ({ savedKeys, failure }) => {
        setSavedContents(prev => {
          const next = { ...prev };
          for (const key of savedKeys) next[key] = contents[key];
          return next;
        });
        const wasSaved = (editKey: string) => savedKeys.some(key => editKey.startsWith(`${key}||`));
        setManualScoreReasons(current => Object.fromEntries(Object.entries(current).filter(([key]) => !wasSaved(key))));
        setManualScoreEdits(current => new Set([...current].filter(key => !wasSaved(key))));
        if (savedKeys.length) {
          const historyResponse = await recordsApi.getScoreHistory(selectedClass.id);
          setScoreHistories(historyResponse.data || []);
        }
        if (failure) throw failure.reason;
      },
      failureMessage: '저장 중 오류가 발생했습니다.',
    });
  };

  const handleDeleteContent = async () => {
    if (!selectedClass) return;

    const targetStudents = selectedStudents.length > 0 ? selectedStudents : students;
    if (targetStudents.length === 0) return;

    const writtenSelected = isWrittenExamFilter(domainFilter);
    const enabledDomainTypes = [
      ...(showScoring && !writtenSelected ? ['scoring'] : []),
      ...(showComments && !writtenSelected ? ['comments'] : []),
    ];
    if (enabledDomainTypes.length === 0 && !showComprehensive) return;

    const subj = subjects.find(sub =>
      sub.year === selectedClass.year &&
      sub.semester === selectedClass.semester &&
      sub.grade === selectedClass.grade &&
      sub.subject === selectedClass.subject
    );
    const domainPool = [
      ...(subj?.fixedDomains || []),
      ...(showComments ? (subj?.customDomains || []) : []),
    ];
    const domainsToDelete = domainFilter === 'all'
      ? domainPool.map((d: any) => d.name)
      : domainPool.filter((d: any) => d.name === domainFilter).map((d: any) => d.name);

    const domainLabel = domainFilter === 'all' ? '전체 영역' : writtenSelected ? '과목 종합' : domainFilter;
    const typeLabels = [
      ...(showScoring && !writtenSelected ? ['채점'] : []),
      ...(showComments && !writtenSelected ? ['기록'] : []),
      ...(showComprehensive ? ['세특'] : []),
    ];
    const typeLabel = typeLabels.join(', ');
    const targetLabel = selectedStudents.length > 0 ? `선택한 ${targetStudents.length}명` : `${targetStudents.length}명 전체`;

    if (!confirm(`${targetLabel}의 "${domainLabel}" ${typeLabel} 기록 데이터를 정말 삭제하시겠습니까?\n(학생 명단은 유지되며 생성된 기록 내용만 삭제됩니다)`)) return;

    setDeleting(true);
    try {
      const studentIds = selectedStudents.length > 0 ? selectedStudents.map(s => s.id) : undefined;
      const requests = [];
      if (enabledDomainTypes.length > 0) {
        for (const domain of domainsToDelete) {
          requests.push(recordsApi.deleteStudentContent({
            classId: selectedClass.id,
            studentIds,
            domain,
            contentTypes: enabledDomainTypes,
          }));
        }
      }
      if (showComprehensive) {
        requests.push(recordsApi.deleteStudentContent({
          classId: selectedClass.id,
          studentIds,
          domain: SUBJECT_COMPREHENSIVE_DOMAIN,
          contentTypes: ['comments', 'spellcheck'],
        }));
      }
      await Promise.all(requests);

      await loadDomainData(selectedClass);
      alert('삭제되었습니다.');
    } catch (e) {
      alert('삭제 중 오류가 발생했습니다.');
    } finally {
      setDeleting(false);
    }
  };

  const handleBatchGenerate = async (type: 'scoring' | 'comments', explicitDomain?: string) => {
    if (!selectedClass) return;

    const subj = subjects.find(s =>
      s.year === selectedClass.year && s.semester === selectedClass.semester &&
      s.grade === selectedClass.grade && s.subject === selectedClass.subject
    );

    let domainsToProcess: string[];
    if (explicitDomain) {
      domainsToProcess = [explicitDomain];
    } else if (domainFilter === 'all') {
      domainsToProcess = [
        ...(subj?.fixedDomains || []),
        ...(type === 'comments' ? (subj?.customDomains || []) : []),
      ].map((d: any) => d.name);
    } else {
      domainsToProcess = [domainFilter];
    }
    if (domainsToProcess.length === 0) return;
    const targetStudents = selectedStudents.length > 0 ? selectedStudents : students;
    if (targetStudents.length === 0) return;

    const domainLabel = domainsToProcess.length > 1
      ? `전체 ${domainsToProcess.length}개 영역`
      : (domainsToProcess[0] === SUBJECT_COMPREHENSIVE_DOMAIN ? '세특' : domainsToProcess[0]);
    const typeLabel = type === 'comments'
      ? (explicitDomain === SUBJECT_COMPREHENSIVE_DOMAIN ? '세특' : '기록')
      : '채점';
    const targetLabel = selectedStudents.length > 0 ? `선택한 ${targetStudents.length}명` : `${targetStudents.length}명 전체`;
    if (!confirm(`${targetLabel} "${domainLabel}" ${typeLabel} 일괄 생성하시겠습니까?`)) return;

    void startAiBatch({
      classId: selectedClass.id,
      classLabel: `${selectedClass.year}학년도 ${selectedClass.semester}학기 ${selectedClass.grade}학년 ${selectedClass.subject} ${selectedClass.room}`,
      domains: domainsToProcess,
      contentType: type,
      studentIds: targetStudents.map(student => student.id),
    });
  };

  const getGenerationTargets = (type: 'scoring' | 'comments' | 'combined', explicitDomain?: string) => {
    if (!selectedClass) return null;

    const subj = subjects.find(s =>
      s.year === selectedClass.year && s.semester === selectedClass.semester &&
      s.grade === selectedClass.grade && s.subject === selectedClass.subject
    );
    const domainsToProcess = explicitDomain
      ? [explicitDomain]
      : domainFilter === 'all'
        ? [
            ...(subj?.fixedDomains || []),
            ...(type === 'comments' ? (subj?.customDomains || []) : []),
          ].map((d: any) => d.name)
        : [domainFilter];
    const targetStudents = selectedStudents.length > 0 ? selectedStudents : students;
    if (domainsToProcess.length === 0 || targetStudents.length === 0) return null;
    return { domainsToProcess, targetStudents };
  };

  const selectedGenerationTasks = (): Array<{ type: 'scoring' | 'comments' | 'combined'; domain?: string; label: string }> => {
    return showScoring && showComments
      ? [{ type: 'combined' as const, label: '채점/기록' }]
      : [
          ...(showScoring ? [{ type: 'scoring' as const, label: '채점' }] : []),
          ...(showComments ? [{ type: 'comments' as const, label: '기록' }] : []),
          ...(showComprehensive ? [{ type: 'comments' as const, domain: SUBJECT_COMPREHENSIVE_DOMAIN, label: '세특' }] : []),
        ];
  };

  const runGenerateRequest = async (type: 'scoring' | 'comments' | 'combined', explicitDomain?: string, useBatch = false) => {
    if (!selectedClass) return;
    const targets = getGenerationTargets(type, explicitDomain);
    if (!targets) return;
    const { domainsToProcess, targetStudents } = targets;

    if (hasLockedAiCells(selectedClass.id, targetStudents.map(student => student.id), type, domainsToProcess)) {
      alert('배치 작업 진행중인 셀이 포함되어 있습니다. 해당 배치 결과를 먼저 확인하세요.');
      return;
    }

    const args = {
      classId: selectedClass.id,
      classLabel: `${selectedClass.year}학년도 ${selectedClass.semester}학기 ${selectedClass.grade}학년 ${selectedClass.subject} ${selectedClass.room}`,
      domains: domainsToProcess,
      contentType: type,
      studentIds: targetStudents.map(student => student.id),
    };
    if (useBatch) {
      const submitted = await startClaudeBatch(args);
      if (!submitted) alert('배치 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.');
    } else {
      await startAiBatch(args);
    }
  };

  const handleGenerateSelected = async () => {
    if (!selectedClass) return;

    if (showComprehensive && (showScoring || showComments)) {
      alert('세특은 채점/기록과 동시에 생성할 수 없습니다. 세특만 선택한 상태에서 생성하세요.');
      return;
    }
    const tasks = selectedGenerationTasks();
    if (!tasks.length) return;
    const targetStudents = selectedStudents.length > 0 ? selectedStudents : students;
    const label = tasks.map(task => task.label).join('/');
    if (!confirm(`${targetStudents.length}명 대상 ${label} 생성을 실행하시겠습니까?`)) return;

    for (const task of tasks) {
      await runGenerateRequest(task.type, task.domain, false);
    }
  };

  const handleStartClaudeBatch = async () => {
    if (!selectedClass) return;
    if (showComprehensive && (showScoring || showComments)) {
      alert('세특은 채점/기록과 동시에 생성할 수 없습니다. 세특만 선택한 상태에서 생성하세요.');
      return;
    }
    if (llmProvider !== 'anthropic') {
      alert('현재 선택한 AI 공급자는 배치 요청을 지원하지 않습니다.');
      return;
    }
    const tasks = selectedGenerationTasks();
    if (!tasks.length) return;
    const targetStudents = selectedStudents.length > 0 ? selectedStudents : students;
    const label = tasks.map(task => task.label).join('/');
    if (!confirm(`${targetStudents.length}명 대상 ${label} 배치 요청을 실행하시겠습니까?`)) return;
    for (const task of tasks) {
      await runGenerateRequest(task.type, task.domain, true);
    }
  };

  const handleOpenClaudeBatchResults = () => {
    if (classClaudeBatchJobs.length) setShowClaudeBatchDialog(true);
  };

  const batchKindLabel = (type: 'scoring' | 'comments' | 'combined' | 'spellcheck', domains: string[]) => {
    if (type === 'spellcheck') return '교정';
    if (domains.includes(SUBJECT_COMPREHENSIVE_DOMAIN)) return '세특';
    if (type === 'combined') return '채점/기록';
    return type === 'scoring' ? '채점' : '기록';
  };

  const batchDomainLabel = (domains: string[]) => {
    if (domains.length > 1) return '전체';
    const domain = domains[0] || '';
    return domain === SUBJECT_COMPREHENSIVE_DOMAIN ? '세특' : domain;
  };

  const handleBulkArtifactUpload = async ({ file, folderPath, existingPolicy }: PendingBulkArtifactUpload & { existingPolicy?: BulkExistingPolicy }) => {
    if (!selectedClass || domainFilter === 'all' || (!file && !folderPath)) return;
    setUploadingZip(true);
    const formData = new FormData();
    if (file) formData.append('file', file);
    if (folderPath) formData.append('folderPath', folderPath);
    formData.append('domain', domainFilter);
    if (existingPolicy) formData.append('existingPolicy', existingPolicy);

    try {
      const res = await fetch(`/api/artifacts/bulk-upload/${selectedClass.id}`, {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (res.status === 409 && isExistingArtifactsConflict(data)) {
        setPendingBulkArtifactUpload({ file, folderPath });
        setBulkZipResult({
          message: data.message,
          count: 0,
          total: data.total || 0,
          studentCount: (data.existingStudentCount || 0) + (data.readyCount || 0),
          unmatchedCount: data.unmatchedCount || 0,
          conflictCount: data.conflictCount || 0,
          errorCount: 0,
          existingStudentCount: data.existingStudentCount || 0,
          existingArtifactCount: data.existingArtifactCount || 0,
          readyCount: data.readyCount || 0,
          results: data.results || [],
          requiresExistingPolicy: true,
        });
        return;
      }
      if (!res.ok) throw new Error(data.error || '업로드 실패');

      setPendingBulkArtifactUpload(null);
      setBulkZipResult(data as BulkZipUploadResult);
      await loadDomainData(selectedClass);
      setArtifactRefreshKey(k => k + 1);
    } catch (err: any) {
      setBulkZipResult({
        message: `오류: ${err.message}`,
        count: 0,
        total: 0,
        studentCount: 0,
        unmatchedCount: 0,
        conflictCount: 0,
        errorCount: 1,
        results: [],
        failed: true,
      });
    } finally {
      setUploadingZip(false);
    }
  };
  const handleBulkZipUpload = (file: File) => handleBulkArtifactUpload({ file });
  const handleBulkFolderUpload = (folderPath: string) => handleBulkArtifactUpload({ folderPath });
  const handleBulkExistingPolicy = (existingPolicy: BulkExistingPolicy) => {
    if (!pendingBulkArtifactUpload) return;
    const pending = pendingBulkArtifactUpload;
    setPendingBulkArtifactUpload(null);
    setBulkZipResult(null);
    void handleBulkArtifactUpload({ ...pending, existingPolicy });
  };

  const handleExport = async (type: 'comments' | 'scoring') => {
    if (!selectedClass) return;
    try {
      const r = await fetch(`/api/records/export/${selectedClass.id}?type=${type}`);
      if (!r.ok) throw new Error('Export failed');
      const blob = await r.blob();
      // Content-Disposition 헤더에서 원본 파일명 추출
      const disposition = r.headers.get('Content-Disposition') || '';
      const utf8Match = disposition.match(/filename\*=UTF-8''(.+)/i);
      const plainMatch = disposition.match(/filename="?([^";]+)"?/i);
      const filename = utf8Match
        ? decodeURIComponent(utf8Match[1])
        : plainMatch
          ? plainMatch[1]
          : `${type === 'comments' ? '세특' : '채점'}_${selectedClass.year}_${selectedClass.subject}_${selectedClass.room}.xlsx`;
      await saveBlob(filename, blob);
    } catch { alert('내보내기 실패'); }
  };

  const handleExportFullRecords = () => {
    if (!selectedClass) return;
    return recordActions.backup({
      exportFile: () => recordsApi.exportFull(selectedClass.id),
      fallbackFilename: treeBackupFilename({ ...selectedClass, scope: selectedClass.room, menu: '채점기록관리' }),
      failureMessage: '전체 기록 다운로드 실패',
    });
  };

  const handleImportFullRecords = (event: React.ChangeEvent<HTMLInputElement>) => recordActions.restore(event, {
    confirmation: selectedClass
      ? '업로드한 엑셀 내용으로 현재 강의실의 저장된 AI 채점/활동/세특 내용을 덮어씁니다. 계속하시겠습니까?'
      : '엑셀 파일의 기본정보에 있는 강의실로 전체 기록을 업로드합니다. 강의실이 없으면 새로 만듭니다. 계속하시겠습니까?',
    restoreFile: async file => {
      const response = selectedClass
        ? await recordsApi.importFull(selectedClass.id, file)
        : await recordsApi.importFullFile(file);
      const refreshed = await loadData();
      const importedClassId = Number(response.data.classId || selectedClass?.id);
      const targetClass = refreshed.classes.find(c => c.id === importedClassId);
      if (targetClass) await handleSelectClass(targetClass);
      return `전체 기록 업로드 완료: ${response.data.saved}개 항목 저장`;
    },
    failureMessage: detail => `전체 기록 업로드 실패: ${detail}`,
  });

  const isScoringDomain = evalItems.length > 0;

  // ── Table column layout ────────────────────────────────────────────────────
  const tableLayout = useMemo(() => {
    if (!selectedClass) return { visibleDomains: [] as any[], domainCols: new Map<string, any[]>(), compCommentsColIdx: -1 };
    const subj = subjects.find(s =>
      s.year === selectedClass.year && s.semester === selectedClass.semester &&
      s.grade === selectedClass.grade && s.subject === selectedClass.subject
    );
    const fixedDomains: any[] = (subj?.fixedDomains || []).map((domain: any) => ({ ...domain, __kind: 'performance' }));
    const customDomains: any[] = subj?.customDomains || [];
    const writtenDomains: any[] = showScoring
      ? writtenExams.map(exam => ({
        name: exam.domain_name,
        max_score: exam.max_score,
        ratio: exam.ratio,
        sort_order: exam.sort_order,
        __kind: 'written',
        file_id: exam.file_id,
        filename: exam.filename,
        questions: exam.questions,
      }))
      : [];
    const allDomains = [...writtenDomains, ...fixedDomains, ...(showComments ? customDomains : [])];
    const visibleDomains = filterColumnGroups(allDomains, domainFilter, domain =>
      domain.__kind === 'written' ? writtenExamFilter(domain.name) : domain.name
    );

    let fi = 0;
    const domainCols = new Map<string, Array<{ id: string; label: string; type: string; fi: number; recordKey?: string }>>();
    for (const d of visibleDomains) {
      const isFixed = d.__kind === 'performance';
      const isWritten = d.__kind === 'written';
      const evalList = (evalItemsMap[d.name] || []) as EvalItem[];
      const cols: Array<{ id: string; label: string; type: string; fi: number; recordKey?: string }> = [];
      if (showScoring && isFixed) {
        cols.push({ id: 'artifact', label: '산출물', type: 'artifact', fi: -1 });
        evalList.filter(e => e.item_type === 'llm').forEach(e =>
          cols.push({ id: e.name, label: `${e.name} (${e.score})`, type: 'llm', fi: fi++ })
        );
        if (evalList.some(e => e.item_type === 'formula'))
          cols.push({ id: 'total', label: '합계', type: 'total', fi: -1 });
      }
      if (isWritten) {
        d.questions.forEach((number: string, index: number) => cols.push({ id: `answer_${index}`, label: number, type: 'written_answer', fi: index }));
        cols.push({ id: 'written', label: `점수 (${d.max_score || 0})`, type: 'written', fi: -1 });
      }
      if (showComments && !isWritten) {
        if (!cols.find(c => c.id === 'artifact'))
          cols.push({ id: 'artifact', label: '산출물', type: 'artifact', fi: -1 });
        const sitems = commentsItemsMap[d.name] || [];
        if (sitems.length > 0) {
          sitems.forEach((item, i) =>
            cols.push({ id: `comments_${i}`, label: item.title, type: 'comments_item', fi: fi++, recordKey: item.key })
          );
        }
      }
      domainCols.set(recordsDomainKey(d), cols);
    }
    return { visibleDomains, domainCols, compCommentsColIdx: showComprehensive ? fi : -1 };
  }, [selectedClass, subjects, domainFilter, evalItemsMap, commentsItemsMap, writtenExams, showScoring, showComments, showComprehensive]);

  // ── Frozen column widths & sticky left offsets ─────────────────────────────
  const frozenLayout = recordsFrozenLayout(colWidths);
  const setFindTarget = useRecordsFindTarget(tableRef, tableScrollRef, frozenLayout.total);
  useEffect(() => {
    setShowFind(false);
  }, [selectedClass?.id]);

  const revealFindTarget = (target: RecordsFindTarget) => {
    setShowFind(false);
    const field = target.field;
    if (field?.type === 'record') {
      setShowComments(true);
      if (domainFilter !== 'all' && domainFilter !== field.domain) setDomainFilter('all');
    }
    if (field?.type === 'activity') setShowActivity(true);
    if (field?.type === 'comprehensive') setShowComprehensive(true);
    setFindTarget(target);
  };

  const cw = frozenLayout.width;
  const compWidth = colWidths['_comp'] ?? 320;
  const activityWidth = colWidths['_activity'] ?? 280;
  const compCountWidth = colWidths['_comp_count'] ?? 74;
  const compSpellWidth = colWidths['_comp_spell'] ?? 320;
  const grandTotalWidth = colWidths['_grand_total'] ?? 70;
  const achievementWidth = colWidths['_achievement'] ?? 64;
  const rankGradeWidth = colWidths['_rank_grade'] ?? 76;
  const tableColumnWidths = [
    cw.chk,
    cw.cls,
    cw.num,
    cw.name,
    ...tableLayout.visibleDomains.flatMap((d: any) => {
      const cols = tableLayout.domainCols.get(recordsDomainKey(d)) || [];
      return cols.map((c: any) => {
        const wk = `${recordsDomainKey(d)}||${c.id}`;
        return colWidths[wk] ?? getDomainColumnDefaultWidth(c.type);
      });
    }),
    ...(showScoring ? [grandTotalWidth, achievementWidth, rankGradeWidth] : []),
    ...(showActivity ? [activityWidth] : []),
    ...(showComprehensive ? [compWidth, compCountWidth, compSpellWidth] : []),
  ];
  const tableTotalWidth = tableColumnWidths.reduce((sum, width) => sum + width, 0);
  const selectedSubject = selectedClass
    ? subjects.find(s =>
      s.year === selectedClass.year &&
      s.semester === selectedClass.semester &&
      s.grade === selectedClass.grade &&
      s.subject === selectedClass.subject
    )
    : undefined;

  const gradeAnalysis = useMemo(() => {
    const performance = selectedSubject?.fixedDomains || [];
    const written = writtenExams.map(exam => ({ ...exam, name: exam.domain_name }));
    const totals = new Map(students.map(student => [
      student.id,
      calculateGradeTotal(performance, written,
        name => contents[`${student.id}_scoring_${name}`]?.total,
        name => writtenScores[`${student.id}_${name}`]),
    ]));
    if (!selectedClass || gradeCohort?.classId !== selectedClass.id) {
      return { totals, ranks: calculateRelativeGrades(new Map(), 0), enrollment: 0, scored: 0 };
    }
    const cohort = gradeCohort.data;
    const savedPerformance = new Map(cohort.performance.map(item => [`${item.studentId}_${item.domain}`, item.score]));
    const savedWritten = new Map(cohort.written.map(item => [`${item.studentId}_${item.domain}`, item.score]));
    const rankedScores = new Map<number, number>();
    let completeCount = 0;
    for (const student of cohort.students) {
      const result = student.classId === selectedClass.id ? totals.get(student.studentId)
        : calculateGradeTotal(performance, written,
          name => savedPerformance.get(`${student.studentId}_${name}`),
          name => savedWritten.get(`${student.studentId}_${name}`));
      if (result?.complete) completeCount++;
      if (result?.total != null) rankedScores.set(student.studentId, result.total);
    }
    return {
      totals,
      ranks: isFiveGradeCohort(selectedClass.year, selectedClass.grade)
        ? calculateRelativeGrades(rankedScores, cohort.students.length) : calculateRelativeGrades(new Map(), 0),
      enrollment: cohort.students.length,
      scored: completeCount,
    };
  }, [selectedClass, selectedSubject, students, contents, writtenScores, writtenExams, gradeCohort]);

  const fixedDomains: Array<{ name: string }> = selectedSubject?.fixedDomains || [];
  const customDomains: Array<{ name: string }> = selectedSubject?.customDomains || [];
  const hasScoring = ({ name }: { name: string }) => hasScoringCriteria(evalItemsMap[name]);
  const hasComments = ({ name }: { name: string }) => (commentsItemsMap[name] || []).length > 0;
  const commentDomains = [...fixedDomains, ...customDomains];
  const findDomains = showFind ? [...new Set(commentDomains.map(domain => domain.name))]
    .filter(domain => commentsItemsMap[domain]?.length) : [];
  const findFields: RecordsFindField[] = showFind ? [
    ...findDomains.flatMap(domain => commentsItemsMap[domain].map(item => ({
      key: recordsFindFieldKey(domain, item.key),
      type: 'record' as const,
      domain,
      label: `${domain} · ${item.title}`,
      read: (id: number) => contents[`${id}_comments_${domain}`]?.[item.key],
    }))),
    { key: '_activity', type: 'activity', label: '활동', read: id => activitySummaries[id] },
    { key: '_comp', type: 'comprehensive', label: '세특', read: id => contents[`${id}_comments_${SUBJECT_COMPREHENSIVE_DOMAIN}`]?.text },
    { key: '_comp_spell', type: 'comprehensive', label: '세특 · 맞춤법 검사 결과', read: id => contents[`${id}_spellcheck_${SUBJECT_COMPREHENSIVE_DOMAIN}`]?.text },
  ] : [];
  const canShowScoring = writtenExams.length > 0 || fixedDomains.some(hasScoring);
  const canShowComments = commentDomains.some(hasComments);
  const canGenerateInFilter = showComprehensive
    || (showScoring && filterColumnGroups(fixedDomains, domainFilter, domain => domain.name).some(hasScoring))
    || (showComments && filterColumnGroups(commentDomains, domainFilter, domain => domain.name).some(hasComments));

  useEffect(() => {
    if (!selectedClass || loadingClass) return;
    if (!canShowScoring && showScoring) setShowScoring(false);
    if (!canShowComments && showComments) setShowComments(false);
    if (!showScoring && !showComments && !showActivity && !showComprehensive) setShowComprehensive(true);
  }, [selectedClass, loadingClass, canShowScoring, canShowComments, showScoring, showComments, showActivity, showComprehensive]);

  useEffect(() => {
    if (loadingClass || domainFilter === 'all') return;
    const allowedDomains = [
      ...(selectedSubject?.fixedDomains || []).map((d: any) => d.name),
      ...(showScoring ? writtenExams.map(exam => writtenExamFilter(exam.domain_name)) : []),
      ...(showComments ? (selectedSubject?.customDomains || []).map((d: any) => d.name) : []),
    ];
    if (!allowedDomains.includes(domainFilter)) setDomainFilter('all');
  }, [selectedSubject, loadingClass, showScoring, showComments, writtenExams, domainFilter]);

  useEffect(() => {
    if (!selectedClass || loadingClass) return;
    const savedPrefs = readRecordsViewPrefs(selectedClass);
    const legacyClassId = Number(savedPrefs?.writtenViewKey?.split(':', 1)[0]);
    const writtenViewKeys = { ...savedPrefs?.writtenViewKeys };
    if (savedPrefs?.writtenViewKey && Number.isInteger(legacyClassId)) {
      writtenViewKeys[legacyClassId] ??= savedPrefs.writtenViewKey;
    }
    writeRecordsViewPrefs(selectedClass, {
      showScoring,
      writtenViewKeys: { ...writtenViewKeys, [selectedClass.id]: writtenViewKey(selectedClass.id, writtenExams) },
      showComments,
      showActivity,
      showComprehensive,
      domainFilter,
    });
  }, [selectedClass, loadingClass, showScoring, showComments, showActivity, showComprehensive, domainFilter, writtenExams]);

  const recordsHeader = useRecordsHeader({
    selectedClass,
    selectedSubject,
    writtenExams,
    showScoring,
    showComments,
    showActivity,
    showComprehensive,
    claudeBatchJobCount: classClaudeBatchJobs.length,
    canShowScoring,
    canShowComments,
    canGenerateInFilter,
    setShowScoring,
    setShowComments,
    setShowActivity,
    setShowComprehensive,
    domainFilter,
    setDomainFilter,
    uploadingZip,
    handleBulkZipUpload,
    handleBulkFolderUpload,
    handleGenerateSelected,
    handleStartClaudeBatch,
    handleOpenClaudeBatchResults,
    batchGenerating,
    handleBatchSpellcheck,
    handleStartClaudeSpellcheckBatch,
    spellcheckProgress,
    spellcheckingCount: spellcheckingIds.size,
    selectedStudentCount: selectedStudentIds.size,
    handleExport,
    isDirty,
    activeRecordAction: recordActions.activeAction,
    handleSaveAll,
    deleting,
    handleDeleteContent,
    fullRecordsInputRef,
    handleImportFullRecords,
    handleExportFullRecords,
    aiEnabled,
    claudeBatchAvailable: llmProvider === 'anthropic',
  });

  return {
    sidebar: {
        title: RECORDS_PAGE_TEXT.sidebarTitle,
        upload: {
          label: RECORDS_PAGE_TEXT.uploadLabel,
          loading: recordsUpload.uploadingFiles,
          input: (
            <input
              ref={recordsUpload.classFilesRef}
              type="file"
              className="hidden"
              accept=".xlsx"
              multiple
              onChange={recordsUpload.handleClassFilesUpload}
              disabled={recordsUpload.uploadingFiles}
            />
          ),
        },
        notices: [
          {
            type: 'guide' as const,
            visible: showGuide,
            sections: RECORDS_PAGE_TEXT.guideSections.map(section => ({
              ...section,
              lines: [...section.lines],
            })),
            onDismiss: hideGuide,
          },
          { type: 'message' as const, visible: !!recordsUpload.uploadMsg, tone: recordsUpload.uploadMsg?.type || 'success', text: recordsUpload.uploadMsg?.text },
        ],
        tree: {
          nodes: recordsTree.tree,
          empty: <p className="text-xs text-gray-400 text-center py-8">{RECORDS_PAGE_TEXT.emptyTree}</p>,
          node: {
            selected: (item: RecordsTreeNode) => item.kind === 'room' && selectedClass?.id === item.classItem?.id,
            clickable: (item: RecordsTreeNode) => !editingLocked && item.kind === 'room' && !!item.classItem,
            onSelect: (item: RecordsTreeNode) => !editingLocked && item.classItem && handleSelectClass(item.classItem),
            openStates: recordsTree.openStates,
            onToggleOpen: recordsTree.toggleNodeOpen,
            actions: (item: RecordsTreeNode) => item.kind === 'room' && item.classItem ? [
              {
                title: '채점 삭제',
                icon: 'trash' as const,
                variant: 'blue' as const,
                visible: item.classItem.scoring_filename ? 'always' as const : 'hidden' as const,
                onClick: (node: RecordsTreeNode) => handleDeleteScoring(node.classItem!),
              },
              {
                title: '세특 삭제',
                icon: 'trash' as const,
                variant: 'purple' as const,
                visible: item.classItem.comments_filename ? 'always' as const : 'hidden' as const,
                onClick: (node: RecordsTreeNode) => handleDeleteComments(node.classItem!),
              },
              {
                title: '지필 삭제',
                icon: 'trash' as const,
                variant: 'green' as const,
                visible: item.classItem.has_written_exam ? 'always' as const : 'hidden' as const,
                onClick: (node: RecordsTreeNode) => handleDeleteWrittenExam(node.classItem!),
              },
            ] : [],
          },
        },
      },
    header: loadingClass ? null : {
        leading: recordsHeader.leading,
        actions: [
          { kind: 'find' as const, key: 'find', onClick: () => setShowFind(true), disabled: !selectedClass },
          ...recordsHeader.actions,
        ],
        hideTitle: true,
        checkboxColumnWidth: frozenLayout.width.chk,
      },
    contentProps: {
      selected: !!selectedClass || loadingClass,
      uploadNotice: recordsUpload.uploadMsg?.type === 'error' ? recordsUpload.uploadMsg.text : undefined,
      spellcheckProgress,
      spellcheckStopping,
      onStopSpellcheck: () => {
          spellcheckAbortRef.current?.abort();
          setSpellcheckStopping(true);
        },
      children: loadingClass ? (
        <div className="flex flex-1 items-center justify-center text-gray-400" role="status">
          <Loader2 className="animate-spin" size={20} aria-label="채점 기록을 불러오는 중" />
        </div>
      ) : selectedClass && (
          <>
          <RecordsFindDialog key={selectedClass.id} open={showFind} students={students} fields={findFields} domains={findDomains}
            onFind={revealFindTarget} onClose={() => setShowFind(false)}/>
          {showClaudeBatchDialog && (
            <ClaudeBatchResultsDialog
              subtitle={`${selectedClass.year}학년도 ${selectedClass.semester}학기 ${selectedClass.grade}학년 ${selectedClass.subject} ${selectedClass.room}`}
              jobs={classClaudeBatchJobs}
              kindLabel={job => batchKindLabel(job.contentType as 'scoring' | 'comments' | 'combined' | 'spellcheck', job.domains)}
              domainLabel={job => batchDomainLabel(job.domains)}
              onReceive={checkClaudeBatchResults}
              onClose={() => setShowClaudeBatchDialog(false)}
            />
          )}
          {bulkZipResult && (
            <BulkImportResultDialog
              title={bulkZipResult.requiresExistingPolicy ? '산출물 매칭 결과' : '산출물 일괄 업로드 결과'}
              message={bulkZipResult.message}
              onClose={() => {
                setBulkZipResult(null);
                setPendingBulkArtifactUpload(null);
              }}
              results={bulkZipResult.results}
              stats={bulkZipResult.requiresExistingPolicy ? [
                { label: '전체 파일', value: bulkZipResult.total },
                { label: '기존 산출물 학생', value: bulkZipResult.existingStudentCount || 0 },
                { label: '기존 파일', value: bulkZipResult.existingArtifactCount || 0 },
                { label: '바로 등록 가능', value: bulkZipResult.readyCount || 0 },
                { label: '미매칭/충돌', value: bulkZipResult.unmatchedCount + bulkZipResult.conflictCount },
              ] : [
                { label: '전체 파일', value: bulkZipResult.total },
                { label: '등록', value: bulkZipResult.count },
                { label: '건너뜀', value: bulkZipResult.skippedCount || 0 },
                { label: '연결 학생', value: bulkZipResult.studentCount },
                { label: '미매칭', value: bulkZipResult.unmatchedCount },
                { label: '충돌/오류', value: bulkZipResult.conflictCount + bulkZipResult.errorCount },
              ]}
              actions={bulkZipResult.requiresExistingPolicy ? bulkExistingPolicyActions.map(action => ({
                label: action.label,
                className: action.className,
                onClick: () => handleBulkExistingPolicy(action.policy),
              })) : undefined}
            />
          )}
          {/* 테이블 뷰 */}
          <div ref={tableScrollRef} className="records-table-scroll-container flex-1 overflow-auto scrollbar-stable bg-white pb-32">
            {students.length === 0 ? (
              <div className="py-20 text-center text-gray-400">학생 명단이 없습니다.</div>
            ) : (
              <div className="w-max pr-32">
              <table
                ref={tableRef}
                className="records-table text-sm text-left"
                style={{ tableLayout: 'fixed', width: tableTotalWidth, minWidth: tableTotalWidth }}
              >
                <colgroup>
                  {tableColumnWidths.map((width, index) => (
                    <col key={index} style={{ width, minWidth: width }} />
                  ))}
                </colgroup>
                {/* ── HEADER ── */}
                <thead className="bg-gray-50 sticky top-0 z-20 shadow-sm">
                  <tr>
                    <RecordsFrozenHeader layout={frozenLayout} allSelected={allStudentsSelected} onToggleAll={toggleAllStudents} onResize={handleResizeStart}/>

                    {/* Domain group headers */}
                    {tableLayout.visibleDomains.map((d: any) => {
                      const cols = tableLayout.domainCols.get(recordsDomainKey(d)) || [];
                      if (!cols.length) return null;
                      return (
                        <th key={recordsDomainKey(d)} colSpan={cols.length}
                          className="px-2 py-1.5 font-semibold text-gray-700 text-center border-b border-r bg-gray-100/50 select-none">
                          <div className="flex items-center justify-center gap-1">
                            <span className="truncate">{d.name}</span>
                          </div>
                        </th>
                      );
                    })}

                    {/* Grand total header */}
                    {showScoring && [
                      { key: '_grand_total', label: '합계', width: grandTotalWidth, initial: 70, title: undefined },
                      { key: '_achievement', label: '성취도', width: achievementWidth, initial: 64, title: '기본 고정 기준으로 산출한 성취도' },
                      { key: '_rank_grade', label: '석차 등급', width: rankGradeWidth, initial: 76, title:
                          `수강자 ${gradeAnalysis.enrollment}명 · 점수 완료 ${gradeAnalysis.scored}명. 미완료 점수가 있으면 표시되는 석차는 잠정값입니다.` },
                    ].map(column => (
                      <th key={column.key} rowSpan={2} title={column.title}
                        className="relative whitespace-nowrap border-b border-r bg-green-50/60 px-2 py-3 text-center font-semibold text-gray-700 select-none"
                        style={{ width: column.width, minWidth: column.width }}>
                        {column.label}
                        <div className="records-table-column-resize-handle absolute inset-y-0 right-0 z-10 cursor-col-resize"
                          onMouseDown={e => handleResizeStart(e, column.key, column.initial)} />
                      </th>
                    ))}

                    {showActivity && (
                      <th rowSpan={2} className="relative px-4 py-3 font-semibold text-gray-800 border-b border-r bg-amber-50/60 text-center select-none"
                        style={{ width: activityWidth, minWidth: activityWidth }}>
                        활동
                        <div className="records-table-column-resize-handle absolute right-0 top-0 bottom-0 cursor-col-resize bg-transparent z-10"
                          onMouseDown={e => handleResizeStart(e, '_activity', 280)} />
                      </th>
                    )}
                    {showComprehensive && (
                      <>
                        <th rowSpan={2} className="relative px-4 py-3 font-semibold text-gray-800 border-b border-r bg-blue-50/50 text-center select-none"
                          style={{ width: compWidth, minWidth: compWidth }}>
                          과목별세부능력및특기사항
                          <div className="records-table-column-resize-handle absolute right-0 top-0 bottom-0 cursor-col-resize bg-transparent z-10"
                            onMouseDown={e => handleResizeStart(e, '_comp', 320)} />
                        </th>
                        <th rowSpan={2} className="relative px-2 py-3 font-semibold text-gray-700 border-b border-r bg-blue-50/50 text-center select-none"
                          style={{ width: compCountWidth, minWidth: compCountWidth }}>
                          글자수
                          <div className="records-table-column-resize-handle absolute right-0 top-0 bottom-0 cursor-col-resize bg-transparent z-10"
                            onMouseDown={e => handleResizeStart(e, '_comp_count', 74)} />
                        </th>
                        <th rowSpan={2} className="relative px-3 py-3 font-semibold text-gray-700 border-b bg-blue-50/50 text-center select-none"
                          style={{ width: compSpellWidth, minWidth: compSpellWidth }}>
                          맞춤법 검사 결과
                          <div className="records-table-column-resize-handle absolute right-0 top-0 bottom-0 cursor-col-resize bg-transparent z-10"
                            onMouseDown={e => handleResizeStart(e, '_comp_spell', 320)} />
                        </th>
                      </>
                    )}
                  </tr>
                  <tr>
                    {tableLayout.visibleDomains.map((d: any) => {
                      const cols = tableLayout.domainCols.get(recordsDomainKey(d)) || [];
                      return cols.map((c: any) => {
                        const wk = `${recordsDomainKey(d)}||${c.id}`;
                        const defW = getDomainColumnDefaultWidth(c.type);
                        const w = colWidths[wk] ?? defW;
                        return (
                          <th key={`${d.name}_${c.id}`}
                            className="relative px-2 py-1.5 font-medium text-gray-600 border-b border-r text-center select-none"
                            style={{ width: w, minWidth: w }}>
                            {c.label}
                            <div className="records-table-column-resize-handle absolute right-0 top-0 bottom-0 cursor-col-resize bg-transparent z-10"
                              onMouseDown={e => handleResizeStart(e, wk, defW)} />
                          </th>
                        );
                      });
                    })}
                  </tr>
                </thead>

                {/* ── BODY ── */}
                <tbody>
                  {students.map((s, rowIdx) => {
                    const compCommentsData = contents[`${s.id}_comments_${SUBJECT_COMPREHENSIVE_DOMAIN}`] || {};
                    const compCommentsText = compCommentsData.text || '';
                    const compCommentsLocked = !!selectedClass
                      && isAiCellLocked(selectedClass.id, s.id, 'comments', SUBJECT_COMPREHENSIVE_DOMAIN);
                    const compLlmError = llmErrorTooltip(undefined, compCommentsData);
                    const compCommentsBytes = countTextBytes(compCommentsText);
                    const isCompCommentsOver = compCommentsBytes > 1500;
                    const isSpellchecking = spellcheckingIds.has(s.id);
                    const spellcheckKey = `${s.id}_spellcheck_${SUBJECT_COMPREHENSIVE_DOMAIN}`;
                    const spellcheckText = String(contents[spellcheckKey]?.text || '');
                    const spellcheckLocked = isSpellchecking || (selectedClass
                      ? isAiCellLocked(selectedClass.id, s.id, 'spellcheck', SUBJECT_COMPREHENSIVE_DOMAIN)
                      : false);
                    const spellcheckDiff = spellcheckDiffs[s.id]
                      || buildSpellcheckDiff(compCommentsText, spellcheckText);
                    const showSpellcheckHighlight = focusedSpellcheckId !== s.id && !!spellcheckText;
                    const { room: classNum, number: stuNum } = recordsStudentNumber(s);
                    const savedRowHeight = rowHeights[s.id];
                    const rowTableHeight = savedRowHeight === undefined ? undefined : savedRowHeight + RECORD_ROW_CELL_PADDING;
                    const rowTextareaHeight = Math.max(RECORD_TEXTAREA_MIN_HEIGHT, savedRowHeight ?? 0);

                    return (
                      <tr key={s.id} data-find-student={s.id} tabIndex={-1} className={`records-table-row ${findTargetClass}`} style={{ height: rowTableHeight }}>
                        <RecordsFrozenStudentCells layout={frozenLayout} rowKey={s.id} classNum={classNum} studentNum={stuNum} name={s.name} selected={selectedStudentIds.has(s.id)} onToggle={() => toggleStudentSelection(s.id)} renderResizeHandles={renderCellResizeHandles}/>

                        {/* Domain cells */}
                        {tableLayout.visibleDomains.map((d: any) => {
                          const cols = tableLayout.domainCols.get(recordsDomainKey(d)) || [];
                          const scoreData = contents[`${s.id}_scoring_${d.name}`] || {};
                          const commentsData = contents[`${s.id}_comments_${d.name}`] || {};
                          const domainLlmError = llmErrorTooltip(scoreData, commentsData);

                          return cols.map((c: any) => {
                            const wk = `${recordsDomainKey(d)}||${c.id}`;
                            const defW = getDomainColumnDefaultWidth(c.type);
                            const w = colWidths[wk] ?? defW;

                            if (c.type === 'artifact') {
                              return (
                                <td key={`${d.name}_artifact`} className="group relative border-r align-middle text-center p-1"
                                  style={{ width: w, minWidth: w }}>
                                  {renderLlmErrorTooltip(domainLlmError)}
                                  <Suspense fallback={<Loader2 size={12} className="mx-auto animate-spin text-gray-400" />}>
                                    <ArtifactViewer key={`${s.id}_${d.name}_${artifactRefreshKey}`} studentId={s.id} domain={d.name} />
                                  </Suspense>
                                  {renderCellResizeHandles(s.id, wk, defW)}
                                </td>
                              );
                            }
                            if (c.type === 'llm') {
                              const locked = selectedClass
                                ? isAiCellLocked(selectedClass.id, s.id, 'scoring', d.name)
                                : false;
                              const contentKey = `${s.id}_scoring_${d.name}`;
                              const reason = (scoreData as ScoringContent).__reasons?.[c.id] || '';
                              const editKey = `${contentKey}||${c.id}`;
                              const history = scoreHistoriesByCell[`${s.id}||${d.name}||${c.id}`] || [];
                              const isManualEdit = manualScoreEdits.has(editKey);
                              const dirty = isManualEdit || isContentFieldDirty(contentKey, c.id) || isScoringReasonDirty(contentKey, c.id);
                              const score = normalizeStoredValue(scoreData[c.id]);
                              return (
                                <td key={`${d.name}_${c.id}`} className="group relative border-r align-top p-1"
                                  style={{ width: w, minWidth: w }}>
                                  {renderLlmErrorTooltip(domainLlmError)}
                                  <ScoringReasonPopover
                                    reason={reason}
                                    history={history}
                                    canEditReason={isManualEdit && !locked && !editingLocked}
                                    isOpen={activeScoreReason === editKey}
                                    onShow={() => setActiveScoreReason(editKey)}
                                    onHide={() => setActiveScoreReason(current => current === editKey ? null : current)}
                                    onManualReasonChange={value => updateManualScoreReason(contentKey, c.id, value)}
                                  >
                                    {showReasonEditor => {
                                      const enterScore = (value: string) => {
                                        if (locked || editingLocked) return;
                                        updateScoringScore(s.id, d.name, c.id, value);
                                        showReasonEditor();
                                      };
                                      return (
                                        <input type="text" className={`input w-full text-sm text-center read-only:bg-blue-50 read-only:text-gray-500 read-only:cursor-not-allowed ${dirtyControlClass(dirty)}`}
                                          value={score}
                                          onChange={event => enterScore(event.currentTarget.value)}
                                          onInput={event => {
                                            // React's onChange skips input events that leave the value unchanged.
                                            if (event.currentTarget.value === score) enterScore(score);
                                          }}
                                          onBeforeInput={event => {
                                            const { value, selectionStart, selectionEnd } = event.currentTarget;
                                            if (event.data && selectionStart !== null && selectionEnd !== null
                                              && value.slice(selectionStart, selectionEnd) === event.data) {
                                              enterScore(value);
                                            }
                                          }}
                                          readOnly={locked || editingLocked}
                                          tabIndex={locked || editingLocked ? -1 : undefined}
                                          aria-keyshortcuts="F2 Shift+F2"
                                          data-row={rowIdx} data-col={c.fi}
                                          onKeyDown={e => handleKeyNav(e, rowIdx, c.fi)}
                                          title={locked ? 'AI 채점 진행 중이라 수정할 수 없습니다.' : undefined}
                                        />
                                      );
                                    }}
                                  </ScoringReasonPopover>
                                  {renderCellResizeHandles(s.id, wk, defW)}
                                </td>
                              );
                            }
                            if (c.type === 'total') {
                              const contentKey = `${s.id}_scoring_${d.name}`;
                              const dirty = isContentFieldDirty(contentKey, 'total');
                              const hasTotal = Object.prototype.hasOwnProperty.call(scoreData, 'total');
                              return (
                                <td key={`${d.name}_total`} className={`group relative border-r text-center font-bold text-blue-600 align-middle p-2 ${dirty ? 'bg-amber-50' : 'bg-blue-50/30'}`}
                                  style={{ width: w, minWidth: w }}>
                                  {renderLlmErrorTooltip(domainLlmError)}
                                  <span>{hasTotal ? scoreData.total : ''}</span>
                                  {renderCellResizeHandles(s.id, wk, defW)}
                                </td>
                              );
                            }
                            if (c.type === 'written' || c.type === 'written_answer') {
                              const key = `${s.id}_${d.name}`;
                              const answer = c.type === 'written_answer' ? writtenAnswers[key]?.[c.fi] : undefined;
                              return (
                                <td key={`${d.name}_${c.id}`} className={`relative border-r p-1 text-center align-middle ${answer?.wrong ? 'bg-red-100 text-red-800' : ''}`}
                                  title={answer?.wrong ? '오답' : undefined}
                                  style={{ width: w, minWidth: w }}>
                                  {c.type === 'written' ? writtenScores[key] ?? '' : answer?.value ?? ''}
                                  {renderCellResizeHandles(s.id, wk, defW)}
                                </td>
                              );
                            }
                            if (c.type === 'comments_item') {
                              const locked = selectedClass
                                ? isAiCellLocked(selectedClass.id, s.id, 'comments', d.name)
                                : false;
                              const itemValue = commentsData[c.recordKey!] ?? '';
                              const contentKey = `${s.id}_comments_${d.name}`;
                              const dirty = isContentFieldDirty(contentKey, c.recordKey!);
                              return (
                                <ContentHistoryCell key={`${d.name}_${c.id}`} data-find-field={recordsFindFieldKey(d.name, c.recordKey!)}
                                  history={{ classId: selectedClass.id, studentId: s.id, kind: 'comments', scope: d.name, field: c.recordKey!, label: `${s.name} · ${d.name} · ${c.label}` }}
                                  tabIndex={-1} className={`group relative border-r align-top p-1 ${findTargetClass}`}
                                  style={{ width: w, minWidth: w }}>
                                  {renderLlmErrorTooltip(domainLlmError)}
                                  <StableTextarea className={`textarea w-full text-sm read-only:bg-blue-50 read-only:text-gray-500 read-only:cursor-not-allowed ${dirtyControlClass(dirty)}`} style={{ minHeight: RECORD_TEXTAREA_MIN_HEIGHT, height: rowTextareaHeight }}
                                    value={itemValue}
                                    onChange={ev => updateContent(s.id, 'comments', c.recordKey!, ev.target.value, d.name)}
                                    readOnly={locked || editingLocked}
                                    tabIndex={locked || editingLocked ? -1 : undefined}
                                    data-row={rowIdx} data-col={c.fi}
                                    onKeyDown={e => handleKeyNav(e, rowIdx, c.fi)}
                                    title={locked ? 'AI 기록 생성 진행 중이라 수정할 수 없습니다.' : undefined}
                                  />
                                  {renderCellResizeHandles(s.id, wk, defW)}
                                </ContentHistoryCell>
                              );
                            }
                            return null;
                          });
                        })}

                        {/* Grand total */}
                        {showScoring && (() => {
                          const result = gradeAnalysis.totals.get(s.id);
                          const rank = gradeAnalysis.ranks.get(s.id);
                          const tieKey = rank?.tie?.key;
                          const override = tieKey && gradeCohort?.classId === selectedClass.id
                            ? gradeCohort.data.overrides?.find(item => item.studentId === s.id && item.tieKey === tieKey)?.grade
                            : undefined;
                          const missing = '반영비율 합계가 100%이고 모든 반영 영역의 점수가 있어야 등급을 표시합니다.';
                          const rankHint = rank ? `석차: ${rank.rank}${rank.tie ? `\n동점자: ${rank.tie.tiedStudents} (잔여: ${rank.tie.remainingSeats})` : ''}`
                            : !isFiveGradeCohort(selectedClass.year, selectedClass.grade) ? '2022 개정 교육과정 적용 학년에만 5등급제를 표시합니다.'
                            : result?.total == null ? '입력된 점수가 없습니다.' : '과목 수강자 정보를 불러오지 못했습니다.';
                          return (
                            <>
                              <td className="relative border-r bg-green-50/30 p-2 text-center align-middle font-bold text-green-700"
                                style={{ width: grandTotalWidth, minWidth: grandTotalWidth }}>
                                {result?.total === 0 ? '0' : result?.total != null ? formatScore(result.total) : ''}
                                {renderCellResizeHandles(s.id, '_grand_total', 70)}
                              </td>
                              <td className="relative border-r p-2 text-center align-middle"
                                title={result?.complete ? '고정 성취율 기준(90·80·70·60점)' : missing}
                                style={{ width: achievementWidth, minWidth: achievementWidth }}>
                                {result?.complete ? achievementLevel(result.total) : '—'}
                                {renderCellResizeHandles(s.id, '_achievement', 64)}
                              </td>
                              <td className={`group/rank relative border-r p-2 text-center align-middle ${rank?.tie?.crossesBoundary ? 'bg-yellow-200 text-amber-900' : ''}`}
                                aria-describedby={`rank-grade-hint-${s.id}`}
                                style={{ width: rankGradeWidth, minWidth: rankGradeWidth }}>
                                {rank ? <RankGradeValue key={tieKey} grade={rank.grade} override={override}
                                  onSave={tieKey ? async grade => {
                                    await recordsApi.saveRankGrade(selectedClass.id, s.id, tieKey, grade);
                                    setGradeCohort(current => {
                                      if (current?.classId !== selectedClass.id) return current;
                                      const overrides = (current.data.overrides || []).filter(item => item.studentId !== s.id);
                                      if (grade !== null) overrides.push({ studentId: s.id, tieKey, grade });
                                      return { ...current, data: { ...current.data, overrides } };
                                    });
                                  } : undefined}/> : '—'}
                                <span id={`rank-grade-hint-${s.id}`} role="tooltip" style={rankTooltipTiming}
                                  className="pointer-events-none invisible absolute right-0 top-full z-50 mt-1 w-max max-w-56 whitespace-pre-line rounded bg-gray-900 px-2 py-1 text-left text-xs font-normal text-white opacity-0 shadow-lg transition-opacity duration-0 group-hover/rank:visible group-hover/rank:opacity-100 group-hover/rank:delay-[var(--rank-hover-delay)]">
                                  {rankHint}
                                </span>
                                {renderCellResizeHandles(s.id, '_rank_grade', 76)}
                              </td>
                            </>
                          );
                        })()}

                        {showActivity && (
                          <ContentHistoryCell data-find-field="_activity" tabIndex={-1}
                            history={{ classId: selectedClass.id, studentId: s.id, kind: 'activity-comprehensive', scope: '', field: 'text', label: `${s.name} · 활동 종합` }}
                            className={`group relative align-top p-1 border-r bg-amber-50/20 text-sm text-gray-700 ${findTargetClass}`}
                            style={{ width: activityWidth, minWidth: activityWidth, height: rowTextareaHeight + RECORD_ROW_CELL_PADDING }}>
                            <div className="absolute inset-1">
                              <textarea
                                className="block h-full w-full resize-none overflow-auto whitespace-pre-wrap rounded bg-transparent p-1"
                                aria-label={`${s.name} 활동`}
                                value={activitySummaries[s.id] || ''}
                                readOnly
                                tabIndex={-1}
                              />
                            </div>
                            {renderCellResizeHandles(s.id, '_activity', 280)}
                          </ContentHistoryCell>
                        )}
                        {showComprehensive && (
                          <>
                            <ContentHistoryCell data-find-field="_comp" tabIndex={-1}
                              history={{ classId: selectedClass.id, studentId: s.id, kind: 'comments', scope: SUBJECT_COMPREHENSIVE_DOMAIN, field: 'text', label: `${s.name} · 세특` }}
                              className={`group relative align-top p-1 border-r ${findTargetClass}`}
                              style={{ width: compWidth, minWidth: compWidth }}>
                              {renderLlmErrorTooltip(compLlmError)}
                              <StableTextarea className={`textarea w-full text-sm bg-blue-50/20 border-blue-100 read-only:bg-blue-50 read-only:text-gray-500 read-only:cursor-not-allowed ${dirtyControlClass(isContentFieldDirty(`${s.id}_comments_${SUBJECT_COMPREHENSIVE_DOMAIN}`, 'text'))}`} style={{ minHeight: RECORD_TEXTAREA_MIN_HEIGHT, height: rowTextareaHeight }}
                                value={compCommentsText}
                                onChange={ev => updateContent(s.id, 'comments', 'text', ev.target.value, SUBJECT_COMPREHENSIVE_DOMAIN)}
                                readOnly={editingLocked || compCommentsLocked}
                                tabIndex={editingLocked || compCommentsLocked ? -1 : undefined}
                                data-row={rowIdx} data-col={tableLayout.compCommentsColIdx}
                                onKeyDown={e => handleKeyNav(e, rowIdx, tableLayout.compCommentsColIdx)}
                                onBlur={() => refreshSpellcheckDiff(s.id, compCommentsText, spellcheckText)}
                                title={compCommentsLocked ? 'AI 세특 생성 진행 중이라 수정할 수 없습니다.' : undefined}
                              />
                              {renderCellResizeHandles(s.id, '_comp', 320)}
                            </ContentHistoryCell>
                            <td className="group relative align-top p-1 border-r text-center"
                              style={{ width: compCountWidth, minWidth: compCountWidth }}>
                              {renderLlmErrorTooltip(compLlmError)}
                              <div className={`text-xs font-semibold ${isCompCommentsOver ? 'text-red-600' : 'text-gray-600'}`}>
                                <div>{isCompCommentsOver ? '초과' : '적정'}</div>
                                <div>{compCommentsBytes}</div>
                              </div>
                              <button
                                type="button"
                                className="mt-2 inline-flex h-6 w-6 items-center justify-center rounded border border-blue-200 bg-white text-sm font-bold text-blue-600 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-40"
                                onClick={() => applySpellcheckResult(s.id)}
                                disabled={editingLocked || !spellcheckText.trim()}
                                title="맞춤법 검사 결과를 종합세특에 반영"
                              >
                                &lt;
                              </button>
                              {renderCellResizeHandles(s.id, '_comp_count', 74)}
                            </td>
                            <ContentHistoryCell data-find-field="_comp_spell" tabIndex={-1}
                              history={{ classId: selectedClass.id, studentId: s.id, kind: 'spellcheck', scope: SUBJECT_COMPREHENSIVE_DOMAIN, field: 'text', label: `${s.name} · 맞춤법 검사 결과` }}
                              className={`group relative align-top p-1 ${findTargetClass}`}
                              style={{ width: compSpellWidth, minWidth: compSpellWidth }}>
                              {renderLlmErrorTooltip(compLlmError)}
                              <div className={`relative rounded-md ${spellcheckLocked ? 'bg-blue-50' : 'bg-blue-50/20'}`}>
                                {showSpellcheckHighlight && (
                                  <div
                                    ref={element => {
                                      spellcheckHighlightRefs.current[s.id] = element;
                                    }}
                                    aria-hidden="true"
                                    className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words rounded-md border border-transparent px-3 py-2 text-sm leading-normal"
                                    style={{ minHeight: RECORD_TEXTAREA_MIN_HEIGHT, height: rowTextareaHeight }}
                                  >
                                    {spellcheckDiff.map((part, index) => (
                                      <span
                                        key={`${index}-${part.value.length}`}
                                        className={part.added ? 'font-medium text-red-600' : 'text-gray-800'}
                                      >
                                        {part.value}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                <StableTextarea
                                  className={`textarea relative z-[1] w-full border-blue-100 bg-transparent text-sm leading-normal read-only:cursor-not-allowed ${dirtyControlClass(isContentFieldDirty(spellcheckKey, 'text'))} ${
                                    showSpellcheckHighlight ? 'text-transparent caret-gray-900' : 'text-gray-800'
                                  }`}
                                  style={{ minHeight: RECORD_TEXTAREA_MIN_HEIGHT, height: rowTextareaHeight }}
                                  value={spellcheckText}
                                  onChange={event => updateContent(
                                    s.id,
                                    'spellcheck',
                                    'text',
                                    event.target.value,
                                    SUBJECT_COMPREHENSIVE_DOMAIN
                                  )}
                                  onFocus={() => setFocusedSpellcheckId(s.id)}
                                  onBlur={() => {
                                    refreshSpellcheckDiff(s.id, compCommentsText, spellcheckText);
                                    setFocusedSpellcheckId(current => current === s.id ? null : current);
                                  }}
                                  onScroll={event => {
                                    const highlight = spellcheckHighlightRefs.current[s.id];
                                    if (!highlight) return;
                                    highlight.scrollTop = event.currentTarget.scrollTop;
                                    highlight.scrollLeft = event.currentTarget.scrollLeft;
                                  }}
                                  readOnly={spellcheckLocked || editingLocked}
                                  tabIndex={spellcheckLocked || editingLocked ? -1 : undefined}
                                  data-row={rowIdx}
                                  data-col={tableLayout.compCommentsColIdx + 1}
                                  onKeyDown={event => handleKeyNav(event, rowIdx, tableLayout.compCommentsColIdx + 1)}
                                  title={spellcheckLocked ? 'AI 맞춤법 검사 진행 중이라 수정할 수 없습니다.' : undefined}
                                />
                              </div>
                              {renderCellResizeHandles(s.id, '_comp_spell', 320)}
                            </ContentHistoryCell>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            )}
          </div>
          </>
        ),
    },
  };
}
