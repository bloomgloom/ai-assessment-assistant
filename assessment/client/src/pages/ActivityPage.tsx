import { trackChange, type ActivityChange } from '../../../server/src/services/activityChanges';
import { activityProgressForLesson, lessonNumbers, nextActivityLessonNo, type ActivityLessons } from '../../../server/src/services/activityRules';
import { hasMaterials, type PlanSources } from '../lib/lessonSources';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { PageLayout } from '../components/common/PageLayout';
import { type PageHeaderAction } from '../components/common/PageHeaderActions';
import { ExecutionModeMenu, filterColumnGroups, HeaderColumnFilter, HeaderImportMenu, HeaderViewToggleGroup } from '../components/common/HeaderViewControls';
import { RecordsFrozenHeader, RecordsFrozenStudentCells, recordsFrozenLayout } from '../components/common/RecordsTableFrozenColumns';
import { useResizableTable } from '../components/common/useResizableTable';
import { BulkImportResultDialog } from '../components/common/BulkImportResultDialog';
import { subscribeLessonJournalLinkChanged } from '../components/common/LessonJournalLink';
import { StableTextarea } from '../components/common/StableTextarea';
import { CompactArtifactCell } from '../components/common/CompactArtifactCell';
import { ClaudeBatchResultsDialog } from '../components/common/ClaudeBatchResultsDialog';
import { ACTIVITY_LAST_CLASS_KEY, ACTIVITY_TREE_OPEN_STATES_KEY, RECORDS_PAGE_TEXT } from '../features/records/constants';
import { useRecordsTree } from '../features/records/useRecordsTree';
import type { ClassItem, RecordsTreeNode } from '../features/records/types';
import { activityApi, classesApi, lessonPlansApi, type AcademicSubjectScope } from '../lib/api';
import { openDirectory, saveBlob } from '../lib/desktopFiles';
import { treeBackupFilename } from '../lib/backupFilename';
import { openArtifactPreview } from '../lib/artifactPreview';
import { bulkExistingPolicyActions, isExistingArtifactsConflict, type BulkExistingPolicy } from '../lib/bulkArtifactImport';
import { useRecordActions } from '../hooks/useRecordActions';
import { useAiBatchStore, type ActivityGenerationRequest } from '../stores/aiBatchStore';
import { useRecordsUnsavedStore } from '../stores/recordsUnsavedStore';
import { useRememberedScroll } from '../hooks/useRememberedScroll';
import { useStudentSelection } from '../features/records/useStudentSelection';
import { RecordsFindDialog } from '../features/records/RecordsFindDialog';
import { ContentHistoryCell } from '../features/records/ContentHistoryCell';
import { type RecordsFindField, type RecordsFindTarget } from '../features/records/recordsFind';
import { findTargetClass, useRecordsFindTarget } from '../features/records/useRecordsFindTarget';

interface ActivityDate { id: number; activity_date: string; lesson_no: ActivityLessons; progress: string; journal: string; source_mode: string; pending_file_count: number; updated_at?: string }
interface ActivityFile { id: number; filename: string; summarized_at: string }
interface StudentRow { id: number; student_num: number; name: string; summary: string; saved_summary: string; manually_edited?: number; is_absent: number; observation: string; topic: string; plus_text: string; minus_text: string; interesting_text: string; semester_summary?: string; files: ActivityFile[] }
type ActivityTables = Record<string, StudentRow[]>;
type CellUpdate = { dateId: number; studentId: number } & Partial<Pick<StudentRow,
  'files' | 'is_absent' | 'observation' | 'topic' | 'plus_text' | 'minus_text' | 'interesting_text'>>;
interface UploadResult {
  fileCells: Array<CellUpdate & { files: ActivityFile[]; pending: number }>;
  reflectionCells?: CellUpdate[];
}

function patchTables(current: ActivityTables, updates: CellUpdate[]) {
  if (!updates.length) return current;
  const next = { ...current };
  for (const { dateId, studentId, ...fields } of updates) {
    const rows = next[dateId];
    const index = rows?.findIndex(row => row.id === studentId) ?? -1;
    if (index < 0) continue;
    if (rows === current[dateId]) next[dateId] = rows.slice();
    next[dateId][index] = { ...rows[index], ...fields };
  }
  return next;
}

interface PlanRow extends PlanSources { lessonNo: number; progress: string }
interface PendingActivityImport { preparedClassId?: number; file?: File; folderPath?: string; selectedDate: string; allowDateFolders: boolean }
type ActivityView = 'activity' | 'observation' | 'reflection' | 'comprehensive';
const activityFindTypes: Array<{ value: ActivityView; label: string }> = [
  { value: 'activity', label: '활동' },
  { value: 'observation', label: '관찰' },
  { value: 'reflection', label: '성찰' },
  { value: 'comprehensive', label: '종합' },
];
let rememberedActivityViews = new Set<ActivityView>(['activity']);
const rememberedActivityDates = new Map<number, string>();
const scopeOf = (item: ClassItem): AcademicSubjectScope => ({ year: item.year, semester: item.semester, grade: item.grade, subject: item.subject });
function nextDateAfter(value?: string) {
  const date = value ? new Date(`${value}T12:00:00`) : new Date();
  if (value) date.setDate(date.getDate() + 1);
  return date.toISOString().slice(0, 10);
}
const classAndSeat = (studentNum: number) => ({ classNum: Math.floor((studentNum % 10000) / 100), seatNum: studentNum % 100 });

export default function ActivityPage() {
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [classId, setClassId] = useState(0);
  const activeClassIdRef = useRef(0);
  const [changes, setChanges] = useState(new Map<string, ActivityChange>());
  const [dates, setDates] = useState<ActivityDate[]>([]);
  const [savedDates, setSavedDates] = useState<ActivityDate[]>([]);
  const [selectedDate, setSelectedDate] = useState('all');
  const [tables, setTables] = useState<Record<string, StudentRow[]>>({});
  const [savedTables, setSavedTables] = useState<Record<string, StudentRow[]>>({});
  const [rosterStudents, setRosterStudents] = useState<StudentRow[]>([]);
  const [views, setViews] = useState(() => rememberedActivityViews);
  const [result, setResult] = useState<any>(null);
  const [pendingActivityImport, setPendingActivityImport] = useState<PendingActivityImport | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadedClassId, setLoadedClassId] = useState(0);
  const recordActions = useRecordActions();
  const editingLocked = loading || recordActions.activeAction === 'save' || recordActions.activeAction === 'restore';
  const busy = loading || recordActions.activeAction !== null;
  const saving = recordActions.activeAction === 'save';
  const [settings, setSettings] = useState<any>(null);
  const [planRows, setPlanRows] = useState<PlanRow[]>([]);
  const [planLinkError, setPlanLinkError] = useState<{ classId: number; message: string }>();
  const [uploadingCell, setUploadingCell] = useState('');
  const [showBatchResults, setShowBatchResults] = useState(false);
  const [showFind, setShowFind] = useState(false);
  const [llmErrors, setLlmErrors] = useState<Record<string, { error: string; result?: string }>>({});
  const [savedSemesterSummaries, setSavedSemesterSummaries] = useState<Record<number, string>>({});
  const backupInputRef = useRef<HTMLInputElement>(null);
  const appliedUpdateCountRef = useRef(0);
  const { tableRef, columnWidths, rowHeights, handleColumnResizeStart, handleRowResizeStart, renderCellResizeHandles } = useResizableTable<number>({ storageKey: 'activity', defaultRowHeight: 80 });
  const frozenLayout = recordsFrozenLayout(columnWidths);
  const selectedClass = classes.find(item => item.id === classId);
  const selectedDateRow = dates.find(item => item.activity_date === selectedDate);
  const recordsTree = useRecordsTree(classes, {
    openStatesStorageKey: ACTIVITY_TREE_OPEN_STATES_KEY,
  });
  const excelMode = settings?.record_mode === 'excel';
  const setHasUnsavedChanges = useRecordsUnsavedStore(state => state.setHasUnsavedChanges);
  const aiBatchJob = useAiBatchStore(state => state.currentJob);
  const claudeBatchJobs = useAiBatchStore(state => state.claudeBatchJobs);
  const aiBatchUpdates = useAiBatchStore(state => state.updates);
  const loadClaudeBatchJobs = useAiBatchStore(state => state.loadClaudeBatchJobs);
  const startActivityBatch = useAiBatchStore(state => state.startActivityBatch);
  const startActivityClaudeBatch = useAiBatchStore(state => state.startActivityClaudeBatch);
  const checkClaudeBatchResults = useAiBatchStore(state => state.checkClaudeBatchResults);
  const isAiCellLocked = useAiBatchStore(state => state.isCellLocked);
  const batchJobs = useMemo(() => claudeBatchJobs.filter(job => job.classId === classId && job.contentType === 'activity'), [claudeBatchJobs, classId]);
  const batchGenerating = aiBatchJob?.status === 'running' || aiBatchJob?.status === 'stopping';
  const activityGenerating = batchGenerating && aiBatchJob.classId === classId && aiBatchJob.contentType === 'activity';

  const subjectKey = (scope: AcademicSubjectScope) => `${scope.year}:${scope.semester}:${scope.grade}:${scope.subject}`;

  const loadSettings = async (item = selectedClass) => {
    if (!item) return;
    const { data } = await lessonPlansApi.getPlans(scopeOf(item), { checkSources: false });
    if (activeClassIdRef.current !== item.id) return;
    setSettings(data.settings);
    setPlanRows((data.rows || []) as PlanRow[]);
    setPlanLinkError(data.linkError ? { classId: item.id, message: data.linkError } : undefined);
  };
  const loadDates = async (targetClassId = classId, beforeImport = false) => {
    if (!targetClassId) return [] as ActivityDate[];
    const { data } = await activityApi.getDates(targetClassId);
    const rows = data.dates as ActivityDate[];
    if (activeClassIdRef.current !== targetClassId) return rows;
    if (beforeImport) {
      // Only newly visible dates need a table. Keep existing file lists and edits.
      const additional = await fetchTables(rows.filter(date => !tables[date.id]), targetClassId);
      if (activeClassIdRef.current !== targetClassId) return rows;
      const mergeJournal = (current: ActivityTables) => {
        const next = Object.fromEntries(rows.map(date => [date.id, additional[date.id] ?? current[date.id]]));
        return patchTables(next, data.observations);
      };
      setTables(mergeJournal);
      setSavedTables(mergeJournal);
    }
    setSettings(data.settings);
    setPlanRows(data.plans);
    setPlanLinkError(undefined);
    setDates(rows);
    setSavedDates(rows);
    setSelectedDate(current => current === 'all' || rows.some(row => row.activity_date === current) ? current : 'all');
    return rows;
  };
  const loadRoster = async (targetClassId = classId) => {
    if (!targetClassId) return [] as StudentRow[];
    const [{ data }, { data: summaries }] = await Promise.all([classesApi.getStudents(targetClassId), activityApi.getSemesterSummaries(targetClassId)]);
    const summaryMap = Object.fromEntries((summaries as Array<{ student_id: number; summary: string }>).map(item => [item.student_id, item.summary || ''])) as Record<number, string>;
    const rows = (data as Array<{ id: number; student_num: number; name: string }>).map(student => ({
      ...student, summary: '', saved_summary: '', is_absent: 0, observation: '', topic: '',
      plus_text: '', minus_text: '', interesting_text: '', semester_summary: summaryMap[student.id] || '', files: [],
    }));
    if (activeClassIdRef.current !== targetClassId) return rows;
    setSavedSemesterSummaries(summaryMap);
    setRosterStudents(rows);
    return rows;
  };
  const fetchTables = async (rows: ActivityDate[], targetClassId: number): Promise<ActivityTables> => {
    const responses = await Promise.all(rows.map(row => activityApi.getTable(targetClassId, row.activity_date)));
    return Object.fromEntries(responses.map(({ data }) => [data.date.id, data.students]));
  };
  const loadTables = async (targetDates: ActivityDate[], targetClassId = classId) => {
    if (!targetClassId) return;
    const draftKeys = new Set(targetDates.filter(row => row.id < 0).map(row => String(row.id)));
    const actualDates = targetDates.filter(row => row.id > 0);
    const next = await fetchTables(actualDates, targetClassId);
    if (activeClassIdRef.current !== targetClassId) return;
    setTables(current => ({ ...Object.fromEntries(Object.entries(current).filter(([key]) => draftKeys.has(key))), ...next }));
    setSavedTables(structuredClone(next));
  };
  const refresh = async () => {
    if (!classId) return;
    if (!canDiscardChanges()) return;
    if (isDirty) discardChanges();
    setLoading(true);
    try {
      const rows = await loadDates();
      await Promise.all([loadTables(rows), loadClaudeBatchJobs(classId), loadRoster(classId)]);
    } catch (error: any) { alert(error?.response?.data?.error || '활동 기록을 새로고침하지 못했습니다.'); }
    finally { setLoading(false); }
  };

  useEffect(() => {
    classesApi.getAll().then(({ data }) => {
      setClasses(data);
      const savedClassId = Number(localStorage.getItem(ACTIVITY_LAST_CLASS_KEY));
      const initialClass = data.find((item: ClassItem) => item.id === savedClassId) || data[0];
      if (initialClass) {
        activeClassIdRef.current = initialClass.id;
        setClassId(initialClass.id);
        localStorage.setItem(ACTIVITY_LAST_CLASS_KEY, String(initialClass.id));
      }
    });
  }, []);
  useEffect(() => {
    setChanges(new Map());
    setDates([]); setSavedDates([]); setTables({}); setSavedTables({}); setRosterStudents([]); setSelectedDate(rememberedActivityDates.get(classId) ?? 'all'); setSettings(null); setPlanRows([]); setShowBatchResults(false); setLlmErrors({}); setSavedSemesterSummaries({});
    const item = classes.find(row => row.id === classId);
    if (!classId || !item) return;
    setLoading(true);
    void Promise.all([
      loadDates(classId).then(rows => loadTables(rows, classId)),
      loadClaudeBatchJobs(classId),
      loadRoster(classId),
    ]).catch((error: any) => {
      if (activeClassIdRef.current === classId) alert(error?.response?.data?.error || '활동 기록을 불러오지 못했습니다.');
    }).finally(() => {
      if (activeClassIdRef.current === classId) {
        setLoadedClassId(classId);
        setLoading(false);
      }
    });
  }, [classId, classes.length]);
  useEffect(() => {
    rememberedActivityViews = views;
  }, [views]);
  useEffect(() => {
    if (classId && loadedClassId === classId && !loading) rememberedActivityDates.set(classId, selectedDate);
  }, [classId, loadedClassId, loading, selectedDate]);
  useEffect(() => subscribeLessonJournalLinkChanged(detail => {
    if (selectedClass && subjectKey(scopeOf(selectedClass)) === subjectKey(detail.scope)) void loadSettings(selectedClass);
  }), [selectedClass?.id]);

  const currentSemesterSummaries = useMemo(() => Object.fromEntries(
    rosterStudents.map(row => [row.id, row.semester_summary || ''])
  ), [rosterStudents]);
  const isDirty = changes.size > 0;
  const track = (change: ActivityChange, changed: boolean) =>
    setChanges(current => trackChange(current, change, changed));
  const trackDate = (row: ActivityDate) => {
    const saved = savedDates.find(item => item.id === row.id);
    track({ kind: 'date', dateId: row.id, date: row.activity_date, lessonNo: row.lesson_no, journal: row.journal },
      !saved || row.activity_date !== saved.activity_date || String(row.lesson_no) !== String(saved.lesson_no) || row.journal !== saved.journal);
  };
  const editSummary = (studentId: number, dateId: number, summary: string, generated: boolean) => {
    if (!tables[dateId]?.some(row => row.id === studentId)) return;
    const saved = savedTables[dateId]?.find(row => row.id === studentId);
    track({ kind: 'summary', studentId, dateId, summary, generated }, summary !== (saved?.summary ?? ''));
    setTables(current => ({ ...current, [dateId]: current[dateId].map(row => row.id === studentId ? { ...row, summary } : row) }));
  };
  const editObservation = (dateId: number, row: StudentRow, isAbsent: boolean, note: string) => {
    const saved = savedTables[dateId]?.find(item => item.id === row.id);
    track({ kind: 'observation', dateId, studentId: row.id, isAbsent, note },
      isAbsent !== !!saved?.is_absent || note !== (saved?.observation ?? ''));
    setTables(current => ({ ...current, [dateId]: current[dateId].map(item =>
      item.id === row.id ? { ...item, is_absent: Number(isAbsent), observation: note } : item) }));
  };
  const editSemester = (studentId: number, summary: string) => {
    track({ kind: 'semester', studentId, summary }, summary !== (savedSemesterSummaries[studentId] ?? ''));
    setRosterStudents(current => current.map(row => row.id === studentId ? { ...row, semester_summary: summary } : row));
  };
  const canDiscardChanges = () => !isDirty || confirm('저장되지 않은 활동 기록 변경 사항이 있습니다. 이동하시겠습니까?');
  useEffect(() => {
    setHasUnsavedChanges(isDirty);
    window.__hasUnsavedChanges = isDirty;
    return () => {
      setHasUnsavedChanges(false);
      window.__hasUnsavedChanges = false;
    };
  }, [isDirty, setHasUnsavedChanges]);
  useEffect(() => {
    if (!isDirty) return;
    const handler = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDirty]);

  const savedDateValues = useMemo(() => new Map(savedDates.map(row => [row.id, row.activity_date])), [savedDates]);
  const visibleDates = filterColumnGroups(dates, selectedDate, date => date.activity_date);
  const students = useMemo(() => [...rosterStudents].sort((a, b) => a.student_num - b.student_num), [rosterStudents]);
  const tableViewKey = `activity:${classId}`;
  const [selectedStudentIds, setSelectedStudentIds] = useStudentSelection(tableViewKey, students);
  const tableScrollRef = useRememberedScroll<HTMLDivElement>(tableViewKey, !!selectedClass && loadedClassId === classId && !loading && students.length > 0);
  const setFindTarget = useRecordsFindTarget(tableRef, tableScrollRef, frozenLayout.total);
  useEffect(() => { setShowFind(false); }, [classId]);

  const findFields = useMemo<RecordsFindField[]>(() => {
    if (!showFind) return [];
    const fields = dates.flatMap(date => {
      const rows = new Map((tables[date.id] ?? []).map(row => [row.id, row]));
      const label = `${date.activity_date} · ${date.lesson_no}차시`;
      return [
        { key: `${date.id}-activity`, type: 'activity' as const, date: date.activity_date,
          label: `${label} · 활동`, read: (id: number) => rows.get(id)?.summary },
        { key: `${date.id}-observation`, type: 'observation' as const, date: date.activity_date,
          label: `${label} · 관찰`, read: (id: number) => rows.get(id)?.observation },
        { key: `${date.id}-reflection`, type: 'reflection' as const, date: date.activity_date,
          label: `${label} · 성찰`, read: (id: number) => {
            const row = rows.get(id);
            return row && [row.plus_text, row.minus_text, row.interesting_text].filter(Boolean).join('\n');
          } },
      ];
    });
    return [
      ...fields,
      { key: '_comprehensive', type: 'comprehensive', label: '종합', read: id => currentSemesterSummaries[id] },
    ];
  }, [showFind, dates, tables, currentSemesterSummaries]);
  const findDates = useMemo(() => [...new Set(dates.map(date => date.activity_date).filter(Boolean))].sort(), [dates]);

  const revealFindTarget = (target: RecordsFindTarget) => {
    const field = target.field;
    if (field && field.type !== 'record') {
      const view = field.type;
      setViews(current => current.has(view) ? current : new Set([...current, view]));
      if (field.date && selectedDate !== 'all' && selectedDate !== field.date) setSelectedDate(field.date);
    }
    setShowFind(false);
    setFindTarget(target);
  };

  useEffect(() => {
    if (saving || loading) return;
    if (aiBatchUpdates.length < appliedUpdateCountRef.current) appliedUpdateCountRef.current = 0;
    const pending = aiBatchUpdates.slice(appliedUpdateCountRef.current)
      .filter(update => update.classId === classId && update.contentType === 'activity');
    if (!pending.length) {
      appliedUpdateCountRef.current = aiBatchUpdates.length;
      return;
    }
    const generated = new Set<string>();
    const failed = new Set<string>();
    const errors: Record<string, { error: string; result?: string }> = {};
    for (const update of pending) {
      const key = `${update.studentId}:${update.domain}`;
      if (update.error) {
        failed.add(key);
        errors[key] = { error: update.error, result: update.llmResult };
      } else if (update.content) {
        generated.add(key);
      } else continue;
      const summary = update.error ? '' : update.content!;
      if (update.domain === '__ACTIVITY_SEMESTER__') editSemester(update.studentId, summary);
      else editSummary(update.studentId, Number(update.domain), summary, !update.error);
    }
    if (generated.size || failed.size) setLlmErrors(current => {
      const next = { ...current };
      generated.forEach(key => delete next[key]);
      Object.assign(next, errors);
      return next;
    });
    appliedUpdateCountRef.current = aiBatchUpdates.length;
  }, [aiBatchUpdates, classId, saving, loading]);
  const allStudentsSelected = students.length > 0 && students.every(student => selectedStudentIds.has(student.id));
  const toggleAllStudents = () => setSelectedStudentIds(allStudentsSelected ? new Set() : new Set(students.map(student => student.id)));
  const toggleStudentSelection = (studentId: number) => setSelectedStudentIds(current => {
    const next = new Set(current);
    if (next.has(studentId)) next.delete(studentId); else next.add(studentId);
    return next;
  });
  const rowFor = (studentId: number, dateId: number) => tables[String(dateId)]?.find(row => row.id === studentId);
  const updateActivitySummary = (studentId: number, dateId: number, value: string) => {
    const key = `${studentId}:${dateId}`;
    setLlmErrors(current => { const next = { ...current }; delete next[key]; return next; });
    editSummary(studentId, dateId, value, false);
  };
  const updateSemesterSummary = (studentId: number, value: string) => {
    const key = `${studentId}:__ACTIVITY_SEMESTER__`;
    setLlmErrors(current => { const next = { ...current }; delete next[key]; return next; });
    editSemester(studentId, value);
  };
  const planProgress = (lessons: ActivityLessons) => activityProgressForLesson(planRows, lessons);
  const insertDate = (index: number) => {
    if (excelMode || editingLocked) return;
    const previous = dates[index - 1];
    const following = dates[index];
    let date = previous ? nextDateAfter(previous.activity_date) : following
      ? new Date(new Date(`${following.activity_date}T12:00:00`).getTime() - 86400000).toISOString().slice(0, 10)
      : nextDateAfter();
    while (dates.some(item => item.activity_date === date)) date = nextDateAfter(date);
    const lessonNo = previous ? nextActivityLessonNo(previous.lesson_no) : Math.max(1, (lessonNumbers(following?.lesson_no)[0] || 2) - 1);
    const draft: ActivityDate = { id: -Date.now(), activity_date: date, lesson_no: lessonNo, progress: planProgress(lessonNo), journal: '', source_mode: 'app', pending_file_count: 0 };
    trackDate(draft);
    setDates(current => [...current.slice(0, index), draft, ...current.slice(index)]);
    setTables(current => ({ ...current, [String(draft.id)]: structuredClone(rosterStudents) }));
    setSelectedDate('all');
  };
  const updateDate = (id: number, patch: Partial<ActivityDate>) => {
    const currentDate = dates.find(date => date.id === id);
    if (patch.activity_date && currentDate && selectedDate === currentDate.activity_date) setSelectedDate(patch.activity_date);
    if (!currentDate) return;
    const next = { ...currentDate, ...patch };
    if (patch.lesson_no != null) next.progress = planProgress(patch.lesson_no);
    trackDate(next);
    setDates(current => current.map(date => date.id === id ? next : date));
  };
  const saveAll = () => {
    if (!classId || loading || uploadingCell || activityGenerating) return;
    return recordActions.save({
      hasChanges: isDirty,
      validate: () => {
        const editedDates = [...changes.values()].filter(change => change.kind === 'date');
        if (!editedDates.length) return;
        if (editedDates.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(date.date) || !lessonNumbers(date.lessonNo).length)) {
          return '날짜와 차시를 확인해 주세요. 여러 차시는 쉼표로 구분하세요. 예: 1, 2';
        }
        if (new Set(dates.map(date => date.activity_date)).size !== dates.length) {
          return '같은 날짜의 수업을 두 번 만들 수 없습니다.';
        }
      },
      persist: async () => (await activityApi.saveChanges(classId, [...changes.values()])).data,
      onSaved: result => {
        if (activeClassIdRef.current !== classId) return;
        const nextTables = { ...tables };
        const nextDates = [...dates];
        const summarizedDates = new Set<number>();
        for (const change of changes.values()) {
          if (change.kind !== 'summary') continue;
          if (change.generated) summarizedDates.add(change.dateId);
          const rows = nextTables[change.dateId];
          const index = rows.findIndex(row => row.id === change.studentId);
          const row = rows[index];
          if (rows === tables[change.dateId]) nextTables[change.dateId] = rows.slice();
          nextTables[change.dateId][index] = {
            ...row, saved_summary: change.summary, manually_edited: change.generated ? 0 : 1,
            files: change.generated ? row.files.map(file => ({ ...file, summarized_at: result.summarizedAt })) : row.files,
          };
        }
        for (const dateId of summarizedDates) {
          const index = nextDates.findIndex(date => date.id === dateId);
          const pending = nextTables[dateId].reduce((count, row) => count + row.files.filter(file => !file.summarized_at).length, 0);
          nextDates[index] = { ...nextDates[index], pending_file_count: pending };
        }
        for (const { clientId, id, lesson_no, progress, reflections } of result.dates) {
          const index = nextDates.findIndex(date => date.id === clientId);
          nextDates[index] = { ...nextDates[index], id, lesson_no, progress };
          const rows = nextTables[clientId];
          if (clientId !== id) delete nextTables[clientId];
          const byStudent = new Map(reflections?.map(item => [item.student_id, item]));
          nextTables[id] = !reflections ? rows : rows.map(row => {
            const reflection = byStudent.get(row.id);
            return { ...row, topic: reflection?.topic ?? '', plus_text: reflection?.plus_text ?? '',
              minus_text: reflection?.minus_text ?? '', interesting_text: reflection?.interesting_text ?? '' };
          });
        }
        if (result.dates.length || summarizedDates.size) {
          if (result.dates.length) nextDates.sort((a, b) => a.activity_date.localeCompare(b.activity_date));
          setDates(nextDates);
          setSavedDates(nextDates);
        }
        // Future edits replace rows immutably, so unchanged rows can share the saved snapshot.
        setTables(nextTables);
        setSavedTables(nextTables);
        setSavedSemesterSummaries(currentSemesterSummaries);
        setChanges(new Map());
        setLlmErrors({});
      },
      failureMessage: detail => detail || '활동 기록을 저장하지 못했습니다.',
    });
  };
  const deleteDate = async (date: ActivityDate) => {
    if (editingLocked) return;
    if (date.id < 0) {
      setChanges(current => new Map([...current].filter(([, change]) => !('dateId' in change) || change.dateId !== date.id)));
      setDates(current => current.filter(item => item.id !== date.id));
      setTables(current => {
        const next = { ...current };
        delete next[String(date.id)];
        return next;
      });
      return;
    }
    if (isDirty && !confirm('저장되지 않은 다른 변경 사항이 있습니다. 변경 사항을 취소하고 날짜를 삭제하시겠습니까?')) return;
    if (!confirm(`${date.activity_date} 날짜를 삭제하시겠습니까?`)) return;
    try {
      discardChanges();
      await activityApi.deleteDate(classId, date.id);
      setSelectedDate('all');
      const rows = await loadDates();
      await loadTables(rows);
    }
    catch (error: any) { alert(error?.response?.data?.error || '날짜를 삭제하지 못했습니다.'); }
  };
  const applyUpload = ({ fileCells, reflectionCells = [] }: UploadResult) => {
    const updates = [...reflectionCells, ...fileCells.map(({ studentId, dateId, files }) => ({ studentId, dateId, files }))];
    if (!updates.length) return;
    setTables(current => patchTables(current, updates));
    setSavedTables(current => patchTables(current, updates));
    if (fileCells.length) {
      const counts = new Map(fileCells.map(cell => [cell.dateId, cell.pending]));
      const updateCounts = (rows: ActivityDate[]) => rows.map(row =>
        counts.has(row.id) ? { ...row, pending_file_count: counts.get(row.id)! } : row);
      setDates(updateCounts);
      setSavedDates(updateCounts);
    }
  };
  const runActivityImport = async (pending: PendingActivityImport, existingPolicy: BulkExistingPolicy | '' = ''): Promise<void> => {
    if (!classId) return;
    setLoading(true);
    try {
      if (!pending.preparedClassId) {
        if (excelMode || !settings) await loadDates(classId, true);
        pending = { ...pending, preparedClassId: classId };
      }
      if (pending.preparedClassId !== classId || activeClassIdRef.current !== classId) return;
      const response = pending.file
        ? await activityApi.importZip(classId, pending.file, pending.selectedDate, pending.allowDateFolders, existingPolicy)
        : await activityApi.importFolder(classId, pending.folderPath || '', pending.selectedDate, pending.allowDateFolders, existingPolicy);
      if (activeClassIdRef.current !== classId) return;
      setPendingActivityImport(null);
      setResult(response.data);
      applyUpload(response.data);
    } catch (error: any) {
      const data = error?.response?.data;
      if (error?.response?.status === 409 && data?.code === 'DATE_FOLDERS_FOUND') {
        if (confirm(`${data.error}\n\n날짜 폴더를 무시하고 ${pending.selectedDate} 산출물로 계속 업로드하시겠습니까?`)) {
          await runActivityImport({ ...pending, allowDateFolders: true }, existingPolicy);
        }
        return;
      }
      if (error?.response?.status === 409 && isExistingArtifactsConflict(data)) {
        setPendingActivityImport(pending);
        setResult({ ...data, requiresExistingPolicy: true });
        return;
      }
      alert(data?.error || '산출물을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  };
  const importZip = async (file?: File) => {
    if (!file || !classId) return;
    if (isDirty) return alert('변경한 활동 기록을 먼저 저장해 주세요.');
    if (views.has('reflection') && !views.has('activity') && selectedDate !== 'all') return alert('성찰 기록 업로드는 전체 날짜 보기에서 사용할 수 있습니다.');
    await runActivityImport({ file, selectedDate: selectedDate === 'all' ? '' : selectedDate, allowDateFolders: false });
  };
  const importFolder = async (selectedFolder?: string) => {
    if (!classId) return;
    if (isDirty) return alert('변경한 활동 기록을 먼저 저장해 주세요.');
    if (views.has('reflection') && !views.has('activity') && selectedDate !== 'all') return alert('성찰 기록 업로드는 전체 날짜 보기에서 사용할 수 있습니다.');
    const folderPath = selectedFolder || await openDirectory();
    if (folderPath === null) return alert('폴더 업로드는 데스크톱 앱에서 사용할 수 있습니다.');
    if (!folderPath) return;
    await runActivityImport({ folderPath, selectedDate: selectedDate === 'all' ? '' : selectedDate, allowDateFolders: false });
  };
  const uploadStudentFiles = async (student: StudentRow, date: ActivityDate, files: File[]) => {
    const key = `${student.id}:${date.id}`;
    setUploadingCell(key);
    try {
      const { data } = await activityApi.uploadFiles(classId, student.id, date.activity_date, files);
      if (activeClassIdRef.current === classId) applyUpload(data);
    } catch (error: any) {
      alert(error?.response?.data?.error || '학생 산출물을 업로드하지 못했습니다.');
    } finally { setUploadingCell(''); }
  };
  const downloadJournal = async () => {
    if (!selectedClass) return;
    try {
      const { data } = await lessonPlansApi.exportJournal(scopeOf(selectedClass));
      await saveBlob(`${selectedClass.year} ${selectedClass.grade}학년 ${selectedClass.subject} 일지.xlsx`, data);
    } catch (error: any) { alert(error?.response?.data?.error || '일지 파일을 다운로드하지 못했습니다.'); }
  };
  const uploadBackup = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!selectedClass || loading) {
      event.target.value = '';
      return;
    }
    return recordActions.restore(event, {
      confirmation: '현재 과목의 수업 계획과 기준을 백업 파일 내용으로 덮어쓰시겠습니까?',
      restoreFile: async file => {
        await lessonPlansApi.importBackup(scopeOf(selectedClass), file);
        await refresh();
      },
      failureMessage: detail => detail || '백업 업로드에 실패했습니다.',
    });
  };
  const downloadBackup = () => {
    if (!selectedClass) return;
    return recordActions.backup({
      exportFile: () => lessonPlansApi.exportBackup(scopeOf(selectedClass), selectedClass.room),
      fallbackFilename: treeBackupFilename({ ...selectedClass, scope: selectedClass.room, menu: '활동기록관리' }),
      failureMessage: detail => detail || '백업 다운로드에 실패했습니다.',
    });
  };
  const startRecord = async (requestMode: 'immediate' | 'batch') => {
    if (!classId || !selectedClass) return;
    if (isDirty) return alert('변경한 활동 기록을 먼저 저장해 주세요.');
    const targetStudentIds = selectedStudentIds.size ? [...selectedStudentIds] : students.map(student => student.id);
    const targetSet = new Set(targetStudentIds);
    const requests: ActivityGenerationRequest[] = [];
    const isExcluded = (date: ActivityDate) => !lessonNumbers(date.lesson_no).some(n => hasMaterials(planRows.find(plan => plan.lessonNo === n)));
    const excludedDateIds = new Set(dates.filter(isExcluded).map(date => date.id));
    if (views.has('activity')) {
      const selectedDateRows = selectedDateRow ? (tables[String(selectedDateRow.id)] || []) : [];
      const targets = selectedDateRow
        ? targetStudentIds
          .filter(studentId => selectedDateRows.some(row => row.id === studentId && (row.files?.length || 0) > 0))
          .map(studentId => ({ studentId, activityDateId: selectedDateRow.id }))
        : Object.entries(tables).flatMap(([dateId, rows]) => rows
          .filter(row => targetSet.has(row.id) && !row.manually_edited && row.files?.some(file => !file.summarized_at))
          .map(row => ({ studentId: row.id, activityDateId: Number(dateId) })));
      const eligibleTargets = targets.filter(target => !excludedDateIds.has(target.activityDateId));
      if (eligibleTargets.length) requests.push({ mode: 'date', targets: eligibleTargets });
    }
    if (views.has('comprehensive')) requests.push({ mode: 'semester', targets: targetStudentIds.map(studentId => ({ studentId })) });
    if (!requests.length || !requests.some(request => request.targets.length)) {
      return alert(selectedDateRow && isExcluded(selectedDateRow) ? '이 날짜에 지정된 수업 자료가 없어 AI 요약을 요청하지 않습니다.' : '요청할 활동 기록이 없습니다.');
    }
    const hasLockedTarget = requests.some(request => request.targets.some(target =>
      isAiCellLocked(classId, target.studentId, 'activity', request.mode === 'semester' ? '__ACTIVITY_SEMESTER__' : String(target.activityDateId || ''))
    ));
    if (hasLockedTarget) return alert('배치 작업 진행중인 셀이 포함되어 있습니다. 해당 배치 결과를 먼저 확인하세요.');
    const label = requests.map(request => request.mode === 'semester' ? '활동 종합' : '활동 기록').join('/');
    const eligibleStudentCount = new Set(requests.flatMap(request => request.targets.map(target => target.studentId))).size;
    if (!confirm(`${eligibleStudentCount}명 대상 ${label} ${requestMode === 'batch' ? '배치 요청' : '생성'}을 실행하시겠습니까?`)) return;
    const args = {
      classId,
      classLabel: `${selectedClass.year}학년도 ${selectedClass.semester}학기 ${selectedClass.grade}학년 ${selectedClass.subject} ${selectedClass.room}`,
      requests,
    };
    if (requestMode === 'batch') {
      try {
        if (!await startActivityClaudeBatch(args)) alert('배치 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.');
      } catch (error) {
        alert(error instanceof Error ? error.message : '배치 요청에 실패했습니다.');
      }
    } else {
      await startActivityBatch(args);
    }
  };
  const toggleView = (value: ActivityView) => setViews(current => {
    const next = new Set(current);
    if (next.has(value)) {
      if (next.size > 1) next.delete(value);
    } else next.add(value);
    return next;
  });
  const discardChanges = () => {
    setChanges(new Map());
    setDates(savedDates);
    setTables(structuredClone(savedTables));
    setRosterStudents(current => current.map(row => ({ ...row, semester_summary: savedSemesterSummaries[row.id] || '' })));
    setLlmErrors({});
  };
  const selectClass = (nextClassId: number) => {
    if (nextClassId === classId || editingLocked) return;
    if (!canDiscardChanges()) return;
    discardChanges();
    activeClassIdRef.current = nextClassId;
    setClassId(nextClassId);
    localStorage.setItem(ACTIVITY_LAST_CLASS_KEY, String(nextClassId));
  };
  const deleteSelectedContent = async () => {
    if (!classId || !selectedStudentIds.size) return alert('내용을 삭제할 학생 행을 선택해 주세요.');
    if (!canDiscardChanges()) return;
    if (isDirty) discardChanges();
    const selectedViews = [...views];
    const targetDates = visibleDates.filter(date => date.id > 0).map(date => date.activity_date);
    if (!confirm(`선택한 ${selectedStudentIds.size}명의 현재 보기 내용을 삭제하시겠습니까?\n학생, 수업과 산출물 파일은 유지됩니다.`)) return;
    setLoading(true);
    try {
      await activityApi.deleteContent(classId, { studentIds: [...selectedStudentIds], dates: targetDates, views: selectedViews });
      const rows = await loadDates();
      await Promise.all([loadTables(rows), loadRoster()]);
    } catch (error: any) { alert(error?.response?.data?.error || '선택한 내용을 삭제하지 못했습니다.'); }
    finally { setLoading(false); }
  };

  const sidebar = {
    title: '활동 기록 관리',
    tree: {
      nodes: recordsTree.tree,
      empty: <p className="py-8 text-center text-xs text-gray-400">{RECORDS_PAGE_TEXT.sidebarTitle}에 등록된 수업이 없습니다.</p>,
      node: {
        selected: (item: RecordsTreeNode) => item.kind === 'room' && classId === item.classItem?.id,
        clickable: (item: RecordsTreeNode) => item.kind === 'room' && !!item.classItem,
        onSelect: (item: RecordsTreeNode) => item.classItem && selectClass(item.classItem.id),
        openStates: recordsTree.openStates, onToggleOpen: recordsTree.toggleNodeOpen,
      },
    },
  };

  const hasDateViews = views.has('activity') || views.has('observation') || views.has('reflection');
  const hasDateColumns = hasDateViews && visibleDates.length > 0;
  const leading = [
    <HeaderViewToggleGroup key="views" options={([['activity','활동'],['observation','관찰'],['reflection','성찰'],['comprehensive','종합']] as const).map(([value,label]) => ({ value, label, active: views.has(value) }))} onToggle={toggleView}/>,
    hasDateViews && (
      <HeaderColumnFilter key="date-filter" aria-label="활동 날짜 선택" allLabel="전체 날짜 보기" value={selectedDate} onChange={setSelectedDate}>
        {dates.filter(date => date.id > 0).map(date => <option key={date.id} value={date.activity_date}>{date.activity_date} · {date.lesson_no}차시 · {date.progress || '진도 없음'}{date.pending_file_count ? ` · 새 파일 ${date.pending_file_count}개` : ''}</option>)}
      </HeaderColumnFilter>
    ),
  ];
  const canGenerate = views.size === 1 && (views.has('activity') || views.has('comprehensive'));
  const headerActions: PageHeaderAction[] = [
    { kind: 'find', key: 'find', onClick: () => setShowFind(true), disabled: !selectedClass || loading },
    { kind: 'refresh', key: 'refresh', onClick: () => void refresh(), disabled: busy, title: '새로고침', ariaLabel: '새로고침' },
    ...(views.has('activity') || views.has('reflection') ? [{
      kind: 'upload' as const, key: 'artifacts', type: 'custom' as const,
      render: () => <HeaderImportMenu loading={busy} disabled={busy || !classId} onZip={importZip} onFolder={importFolder} />,
    }] : []),
    ...(canGenerate ? [{ kind: 'execute' as const, key: 'record', type: 'custom' as const, render: () => <ExecutionModeMenu label={views.has('comprehensive') ? '활동종합 작성' : '수업활동 작성'} onImmediate={() => void startRecord('immediate')} onBatch={() => void startRecord('batch')} disabled={busy || batchGenerating} immediateTitle="즉시 작성" batchTitle="배치 작성"/> }] : []),
    ...(batchJobs.length ? [{ kind: 'result' as const, key: 'batch-results', label: batchJobs.length, title: '배치 결과', onClick: () => setShowBatchResults(true), disabled: busy }] : []),
    { kind: 'save', key: 'save', loading: saving, onClick: () => void saveAll(), disabled: busy || !!uploadingCell || activityGenerating, title: '저장', ariaLabel: '저장' },
    { kind: 'delete', key: 'delete-content', title: '삭제', onClick: () => void deleteSelectedContent(), disabled: busy || !selectedStudentIds.size },
    {
      kind: 'download', key: 'download', title: '활동 기록 다운로드', ariaLabel: '활동 기록 다운로드',
      onClick: () => void downloadJournal(), disabled: !selectedClass || busy || isDirty,
    },
    { kind: 'restore', key: 'backup-upload', type: 'file', inputRef: backupInputRef, accept: '.xlsx', onChange: uploadBackup, loading: recordActions.activeAction === 'restore', disabled: busy || !selectedClass, title: '복원', ariaLabel: '활동 기록 복원' },
    { kind: 'backup', key: 'backup-download', onClick: () => void downloadBackup(), loading: recordActions.activeAction === 'backup', disabled: busy || !selectedClass, title: '백업', ariaLabel: '활동 기록 백업' },
  ];
  type ActivityColumnKind = 'files' | 'activity' | 'absent' | 'observation' | 'reflection';
  const columnTemplates: Array<{ kind: ActivityColumnKind; label: string; width: number; enabled: boolean }> = [
    { kind: 'files', label: '산출물', width: 56, enabled: views.has('activity') },
    { kind: 'activity', label: '활동 기록', width: 200, enabled: views.has('activity') },
    { kind: 'absent', label: '결석', width: 64, enabled: views.has('observation') },
    { kind: 'observation', label: '관찰 기록', width: 200, enabled: views.has('observation') },
    { kind: 'reflection', label: '성찰 기록', width: 200, enabled: views.has('reflection') },
  ];
  const enabledTemplates = columnTemplates.filter(column => column.enabled);
  const dateColumnCount = enabledTemplates.length;
  const dataColumns = visibleDates.flatMap(date => enabledTemplates.map(column => ({ ...column, date, key: `${date.id}-${column.kind}` })));
  const comprehensiveWidth = columnWidths._comprehensive ?? 320;
  const tableColumnWidths = [frozenLayout.width.chk, frozenLayout.width.cls, frozenLayout.width.num, frozenLayout.width.name, ...dataColumns.map(column => columnWidths[column.key] ?? column.width), ...(views.has('comprehensive') ? [comprehensiveWidth] : [])];
  const tableTotalWidth = tableColumnWidths.reduce((sum, width) => sum + width, 0);
  const dateSubHeaders = (date: ActivityDate, visibleIndex: number) => <>{dataColumns.filter(column => column.date.id === date.id).map((column, columnIndex, dateColumns) => {
    const width = columnWidths[column.key] ?? column.width;
    const dateIndex = dates.findIndex(item => item.id === date.id);
    return <th key={column.key} className="group/lesson-insert relative border-b border-r px-2 py-1.5 text-center font-medium text-gray-600 select-none" style={{ width, minWidth: width }}>{column.label}
      {!excelMode && columnIndex === 0 && <button type="button" className="absolute bottom-0 left-0 z-30 -translate-x-1/2 translate-y-1/2 rounded-full border border-blue-200 bg-white p-0.5 text-blue-600 opacity-0 shadow-sm transition-opacity hover:bg-blue-50 group-hover/lesson-insert:opacity-100 focus:opacity-100" title="왼쪽에 수업 추가" onClick={() => insertDate(dateIndex)}><Plus size={12}/></button>}
      {!excelMode && visibleIndex === visibleDates.length - 1 && columnIndex === dateColumns.length - 1 && <button type="button" className="absolute bottom-0 right-0 z-30 translate-x-1/2 translate-y-1/2 rounded-full border border-blue-200 bg-white p-0.5 text-blue-600 opacity-0 shadow-sm transition-opacity hover:bg-blue-50 group-hover/lesson-insert:opacity-100 focus:opacity-100" title="오른쪽에 수업 추가" onClick={() => insertDate(dateIndex + 1)}><Plus size={12}/></button>}
      <div className="records-table-column-resize-handle absolute bottom-0 right-0 top-0 z-10 cursor-col-resize bg-transparent" onMouseDown={event => handleColumnResizeStart(event, column.key, column.width)}/>
    </th>;
  })}</>;
  const dateCells = (student: StudentRow, date: ActivityDate) => {
    const row = rowFor(student.id, date.id);
    if (!row) return <td key={`${date.id}-empty`} className="border p-2 text-gray-300" colSpan={dateColumnCount}>-</td>;
    const rowTextareaHeight = rowHeights[String(student.id)];
    const pendingFiles = row.files?.some(file => !file.summarized_at);
    const activityCellKey = `${student.id}:${date.id}`;
    const activityCellLocked = isAiCellLocked(classId, student.id, 'activity', String(date.id));
    const activityError = llmErrors[activityCellKey];
    return <>{dataColumns.filter(column => column.date.id === date.id).map(column => {
      const width = columnWidths[column.key] ?? column.width;
      let content: React.ReactNode = '-';
      const tableKey = String(date.id);
      const savedRow = savedTables[tableKey]?.find(item => item.id === row.id);
      if (column.kind === 'files') content = <CompactArtifactCell files={row.files || []} pending={pendingFiles} uploading={uploadingCell === `${student.id}:${date.id}`} onPreview={file => openArtifactPreview({ id: file.id, filename: file.filename, source: 'activity' })} onUpload={editingLocked || !!uploadingCell || savedDateValues.get(date.id) !== date.activity_date ? undefined : files => uploadStudentFiles(student, date, files)}/>;
      if (column.kind === 'activity') content = <div className="records-table-fill-content group/llm-error relative"><StableTextarea className={`textarea w-full read-only:cursor-not-allowed read-only:bg-gray-100 read-only:text-gray-500 ${activityError ? 'border-rose-300 bg-rose-50' : row.summary !== (savedRow?.summary ?? '') ? 'border-amber-300 bg-amber-50' : ''}`} style={{ minHeight: 80, height: rowTextareaHeight }} readOnly={activityCellLocked || editingLocked} tabIndex={activityCellLocked || editingLocked ? -1 : undefined} title={activityCellLocked ? 'AI 생성 진행 중이라 수정할 수 없습니다.' : undefined} value={row.summary || ''} onChange={event => updateActivitySummary(row.id, date.id, event.target.value)}/>{activityError && <div className="pointer-events-none absolute left-1/2 top-full z-50 mt-2 hidden w-80 -translate-x-1/2 rounded-md border border-rose-200 bg-rose-50 p-3 text-left text-xs text-rose-950 shadow-lg group-hover/llm-error:block group-focus-within/llm-error:block"><div className="mb-1 font-semibold text-rose-700">LLM 오류</div><div className="whitespace-pre-wrap">{activityError.error}</div>{activityError.result && <div className="mt-2 whitespace-pre-wrap border-t border-rose-200 pt-2 text-rose-800">{activityError.result}</div>}</div>}</div>;
      if (column.kind === 'absent') content = <input type="checkbox" checked={!!row.is_absent} disabled={excelMode || editingLocked} onChange={event => editObservation(date.id, row, event.target.checked, row.observation)}/>;
      if (column.kind === 'observation') content = excelMode ? <span className="whitespace-pre-wrap">{row.observation || '-'}</span> : <StableTextarea className={`textarea w-full read-only:bg-gray-100 read-only:text-gray-400 ${row.observation !== (savedRow?.observation ?? '') ? 'border-amber-300 bg-amber-50' : ''}`} style={{ minHeight: 80, height: rowTextareaHeight }} readOnly={!!row.is_absent || editingLocked} tabIndex={row.is_absent || editingLocked ? -1 : undefined} value={row.observation || ''} onChange={event => editObservation(date.id, row, !!row.is_absent, event.target.value)}/>;
      if (column.kind === 'reflection') content = row.plus_text || row.minus_text || row.interesting_text
        ? <div className="whitespace-pre-wrap text-xs leading-5"><div><span className="font-medium text-gray-600">Plus:</span> {row.plus_text}</div><div><span className="font-medium text-gray-600">Minus:</span> {row.minus_text}</div><div><span className="font-medium text-gray-600">Interesting:</span> {row.interesting_text}</div></div>
        : <span className="text-gray-300">-</span>;
      const { kind } = column;
      const searchable = kind === 'activity' || kind === 'observation' || kind === 'reflection';
      return <ContentHistoryCell key={column.key} data-find-field={searchable ? column.key : undefined} tabIndex={searchable ? -1 : undefined}
        history={searchable ? {
          classId, studentId: student.id, field: 'text', kind,
          scope: kind === 'reflection' ? date.activity_date : String(date.id),
          label: `${student.name} · ${date.activity_date} · ${column.label}`,
        } : undefined}
        className={`relative border-r px-2 py-2 align-top ${column.kind === 'activity' || column.kind === 'observation' ? 'records-table-fill-cell' : ''} ${column.kind === 'absent' ? 'text-center' : ''} ${column.kind === 'files' && pendingFiles ? 'border-amber-300 bg-amber-50' : ''} ${searchable ? findTargetClass : ''}`}
        style={{ width, minWidth: width }}>{content}{renderCellResizeHandles(student.id, column.key, column.width)}</ContentHistoryCell>;
    })}</>;
  };
  const comprehensiveCell = (student: StudentRow) => {
    const key = `${student.id}:__ACTIVITY_SEMESTER__`;
    const locked = isAiCellLocked(classId, student.id, 'activity', '__ACTIVITY_SEMESTER__');
    const error = llmErrors[key];
    const height = rowHeights[String(student.id)];
    return <ContentHistoryCell data-find-field="_comprehensive" tabIndex={-1}
      history={{ classId, studentId: student.id, field: 'text', kind: 'activity-comprehensive', scope: '', label: `${student.name} · 활동 종합` }}
      className={`records-table-fill-cell relative border-r p-1 align-top ${findTargetClass}`}
      style={{ width: comprehensiveWidth, minWidth: comprehensiveWidth }}>
      <div className="records-table-fill-content group/llm-error relative">
        <StableTextarea
          className={`textarea w-full text-sm read-only:cursor-not-allowed read-only:bg-gray-100 read-only:text-gray-500 ${error ? 'border-rose-300 bg-rose-50' : currentSemesterSummaries[student.id] !== (savedSemesterSummaries[student.id] || '') ? 'border-amber-300 bg-amber-50' : ''}`}
          style={{ minHeight: 80, height }}
          value={student.semester_summary || ''}
          onChange={event => updateSemesterSummary(student.id, event.target.value)}
          readOnly={locked || editingLocked}
          tabIndex={locked || editingLocked ? -1 : undefined}
          title={locked ? 'AI 생성 진행 중이라 수정할 수 없습니다.' : undefined}
        />
        {error && <div className="pointer-events-none absolute left-1/2 top-full z-50 mt-2 hidden w-80 -translate-x-1/2 rounded-md border border-rose-200 bg-rose-50 p-3 text-left text-xs text-rose-950 shadow-lg group-hover/llm-error:block group-focus-within/llm-error:block"><div className="mb-1 font-semibold text-rose-700">LLM 오류</div><div className="whitespace-pre-wrap">{error.error}</div>{error.result && <div className="mt-2 whitespace-pre-wrap border-t border-rose-200 pt-2 text-rose-800">{error.result}</div>}</div>}
      </div>
      {renderCellResizeHandles(student.id, '_comprehensive', 320)}
    </ContentHistoryCell>;
  };
  const dateHeader = (date: ActivityDate) => {
    const headerRowKey = -1_000_000_000 - Math.abs(date.id);
    const height = rowHeights[String(headerRowKey)] ?? 168;
    const lastColumn = enabledTemplates[enabledTemplates.length - 1];
    const lastColumnKey = `${date.id}-${lastColumn?.kind || 'activity'}`;
    const lastColumnWidth = lastColumn ? (columnWidths[lastColumnKey] ?? lastColumn.width) : 200;
    return <th key={date.id} colSpan={dateColumnCount} className="relative border-b border-r bg-gray-100/50 px-2 py-2 text-left font-normal text-gray-700" style={{ height }}>
    <div className="grid h-full grid-cols-[34px_minmax(112px,1fr)] items-stretch gap-x-1.5 gap-y-1 text-xs" style={{ gridTemplateRows: '28px 28px minmax(28px, 28fr) minmax(48px, 48fr)' }}>
      <span className="text-[11px] text-gray-400">날짜</span>
      <input type="date" className="input h-full min-h-7 min-w-0 px-1.5 py-0 text-xs disabled:bg-gray-100" disabled={excelMode || editingLocked} value={date.activity_date} onChange={event => updateDate(date.id, { activity_date: event.target.value })}/>
      <span className="text-[11px] text-gray-400">차시</span>
      <input type="text" placeholder="예: 1, 2" aria-label="차시 (쉼표로 구분)" className="input h-full min-h-7 w-full min-w-0 px-1.5 py-0 text-xs disabled:bg-gray-100" disabled={excelMode || editingLocked} value={date.lesson_no} onChange={event => updateDate(date.id, { lesson_no: event.target.value })}/>
      <span className="text-[11px] text-gray-400">진도</span>
      <div className="h-full min-h-7 min-w-0 overflow-auto whitespace-pre-line rounded border border-gray-200 bg-gray-50 px-2 py-1 text-xs text-gray-600">{date.progress || '진도 없음'}</div>
      <span className="text-[11px] text-gray-400">일지</span>
      {excelMode ? <div className="h-full min-h-0 overflow-auto whitespace-pre-wrap rounded border border-gray-200 bg-gray-50 px-2 py-1">{date.journal || '-'}</div> : <StableTextarea className="textarea h-full min-h-0 w-full resize-none px-2 py-1 text-xs" value={date.journal || ''} readOnly={editingLocked} tabIndex={editingLocked ? -1 : undefined} onChange={event => updateDate(date.id, { journal: event.target.value })}/>}
    </div>
    <div className="records-table-column-resize-handle absolute inset-y-0 right-0 z-20 cursor-col-resize" title="드래그하여 수업 열 너비 조절" onMouseDown={event => handleColumnResizeStart(event, lastColumnKey, lastColumnWidth)}/>
    <div className="records-table-row-resize-handle absolute inset-x-0 bottom-0 z-20 cursor-row-resize" title="드래그하여 날짜·차시·진도·일지 영역 높이 조절" onMouseDown={event => handleRowResizeStart(event, headerRowKey, 168, 160)}/>
  </th>;
  };

  return <PageLayout<RecordsTreeNode> sidebar={sidebar} header={{ leading, actions: headerActions, checkboxColumnWidth: frozenLayout.width.chk }}>
    {selectedClass && <RecordsFindDialog key={classId} open={showFind && !loading} students={students} fields={findFields}
      types={activityFindTypes} dates={findDates} onFind={revealFindTarget} onClose={() => setShowFind(false)}/>}
    {selectedClass && planLinkError?.classId === selectedClass.id && (
      <p role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{planLinkError.message}</p>
    )}
    <div ref={tableScrollRef} className="flex-1 overflow-auto scrollbar-stable bg-white pb-32">
      {selectedClass && hasDateViews && !dates.length && <div className="flex items-center gap-3 border-b px-4 py-2 text-sm text-gray-500">
        <span>표시할 수업이 없습니다.</span>
        {!excelMode && <button type="button" className="btn-secondary" onClick={() => insertDate(0)}><Plus size={14}/> 수업 추가</button>}
      </div>}
      {!selectedClass ? <div className="flex h-full items-center justify-center text-gray-400">왼쪽에서 강의실을 선택하세요.</div> : <div className="w-max pr-32"><table ref={tableRef} className="records-table text-left text-sm" style={{ tableLayout: 'fixed', width: tableTotalWidth, minWidth: tableTotalWidth }}>
        <colgroup>{tableColumnWidths.map((width, index) => <col key={index} style={{ width, minWidth: width }}/>)}</colgroup>
        <thead className="sticky top-0 z-20 bg-gray-50 shadow-sm"><tr><RecordsFrozenHeader layout={frozenLayout} rowSpan={hasDateColumns ? 2 : 1} allSelected={allStudentsSelected} onToggleAll={toggleAllStudents} onResize={handleColumnResizeStart}/>{hasDateColumns && visibleDates.map(dateHeader)}{views.has('comprehensive') && <th rowSpan={hasDateColumns ? 2 : 1} className="relative border-b border-r bg-amber-50/60 px-4 py-3 text-center font-semibold text-gray-800 select-none" style={{ width: comprehensiveWidth, minWidth: comprehensiveWidth }}>활동 종합 기록<div className="records-table-column-resize-handle absolute bottom-0 right-0 top-0 z-10 cursor-col-resize bg-transparent" onMouseDown={event => handleColumnResizeStart(event, '_comprehensive', 320)}/></th>}</tr>{hasDateColumns && <tr>{visibleDates.map((date, index) => <Fragment key={date.id}>{dateSubHeaders(date, index)}</Fragment>)}</tr>}</thead>
        <tbody>{students.map(student => { const { classNum, seatNum } = classAndSeat(student.student_num); const rowHeight = rowHeights[String(student.id)] ? rowHeights[String(student.id)] + 10 : undefined; return <tr key={student.id} data-find-student={student.id} tabIndex={-1} className={`records-table-row ${findTargetClass}`} style={{ height: rowHeight }}><RecordsFrozenStudentCells layout={frozenLayout} rowKey={student.id} classNum={classNum} studentNum={seatNum} name={student.name} selected={selectedStudentIds.has(student.id)} onToggle={() => toggleStudentSelection(student.id)} renderResizeHandles={renderCellResizeHandles}/>{hasDateViews && visibleDates.map(date => <Fragment key={date.id}>{dateCells(student, date)}</Fragment>)}{views.has('comprehensive') && comprehensiveCell(student)}</tr>; })}
          {hasDateViews && visibleDates.length > 0 && <tr className="h-10 bg-gray-50/60"><td colSpan={4} className="border-r"/>{visibleDates.map(date => <td key={`delete-${date.id}`} colSpan={dateColumnCount} className="border-r text-center">{!excelMode && date.source_mode === 'app' && <button type="button" className="rounded p-1.5 text-red-500 hover:bg-red-50" title={`${date.activity_date} 수업 삭제`} aria-label={`${date.activity_date} 수업 삭제`} onClick={() => void deleteDate(date)}><Trash2 size={14}/></button>}</td>)}{views.has('comprehensive') && <td className="border-r"/>}</tr>}
        </tbody>
      </table></div>}
    </div>
    {showBatchResults && selectedClass && <ClaudeBatchResultsDialog
      title="활동 기록 배치 결과"
      subtitle={`${selectedClass.year}학년도 ${selectedClass.semester}학기 ${selectedClass.grade}학년 ${selectedClass.subject} ${selectedClass.room}`}
      jobs={batchJobs}
      kindLabel={job => job.domains.includes('__ACTIVITY_SEMESTER__') ? '활동 종합' : '활동 기록'}
      domainLabel={job => job.domains.includes('__ACTIVITY_SEMESTER__') ? '학기 전체' : '차시별'}
      onReceive={checkClaudeBatchResults}
      onClose={() => setShowBatchResults(false)}
    />}
    {result && <BulkImportResultDialog
      title={result.requiresExistingPolicy ? '산출물 매칭 결과' : '산출물 업로드 결과'}
      message={result.message}
      onClose={() => { setResult(null); setPendingActivityImport(null); }}
      results={(result.results || []).filter((item: any) => result.requiresExistingPolicy || item.status !== 'unchanged')}
      stats={result.requiresExistingPolicy ? [
        { label: '전체 파일', value: result.total || 0 },
        { label: '기존 산출물 칸', value: result.existingTargetCount || 0 },
        { label: '기존 파일', value: result.existingArtifactCount || 0 },
        { label: '바로 등록 가능', value: result.readyCount || 0 },
        { label: '미매칭/충돌', value: (result.unmatchedCount || 0) + (result.conflictCount || 0) + (result.dateMissingCount || 0) },
      ] : [
        {label:'전체 파일',value:result.total||0},{label:'새 파일',value:result.added||0},{label:'기존 파일 업데이트',value:result.updated||0},{label:'변경 없음',value:result.unchanged||0},{label:'연결 학생',value:result.studentCount||0},{label:'미매칭',value:result.unmatchedCount||0},{label:'날짜 칸 없음',value:result.dateMissingCount||0},{label:'충돌/오류',value:(result.conflictCount||0)+(result.errorCount||0)}
      ]}
      actions={result.requiresExistingPolicy && pendingActivityImport ? bulkExistingPolicyActions.map(action => ({
        label: action.label,
        className: action.className,
        onClick: () => {
          const pending = pendingActivityImport;
          setResult(null);
          setPendingActivityImport(null);
          void runActivityImport(pending, action.policy);
        },
      })) : undefined}
      groupLabel={(key,items) => { if (key === '연결 안 됨') return `연결 안 됨 — ${items.length}개`; const date = dates.find(item => item.activity_date === key); return `${key} · ${date?.lesson_no ?? '-'}차시 · ${date?.progress || '진도 없음'} — 새 파일 ${items.filter(item => item.status === 'added' || item.status === 'updated').length}개`; }}
    />}
  </PageLayout>;
}
