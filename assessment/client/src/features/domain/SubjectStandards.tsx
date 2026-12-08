import { ChangeEvent, useEffect, useRef, useState } from 'react';
import { Download, FileDown, Upload } from 'lucide-react';
import { PageHeaderAction } from '../../components/common/PageHeaderActions';
import api, { criteriaApi } from '../../lib/api';
import { downloadFilename, treeBackupFilename } from '../../lib/backupFilename';
import { saveBlob } from '../../lib/desktopFiles';
import { CriteriaContent } from '../criteria/CriteriaContent';
import { CriteriaStandardRow } from '../criteria/types';
import { SubjectItem } from './types';
import { useRecordsUnsavedStore } from '../../stores/recordsUnsavedStore';

type SubjectScope = Pick<SubjectItem, 'year' | 'semester' | 'grade' | 'subject'>;

export function SubjectStandards({ subject }: { subject: SubjectItem }) {
  const [result, setResult] = useState<{ subject: SubjectItem; rows: CriteriaStandardRow[] }>();
  const [failedSubject, setFailedSubject] = useState<SubjectItem>();

  useEffect(() => {
    let cancelled = false;
    const { year, semester, grade } = subject;
    void criteriaApi.getStandards(year, semester, grade, subject.subject).then(
      response => { if (!cancelled) setResult({ subject, rows: response.data }); },
      () => { if (!cancelled) setFailedSubject(subject); },
    );
    return () => { cancelled = true; };
  }, [subject]);

  if (failedSubject === subject && result?.subject !== subject) {
    return <p role="alert" className="p-6 text-sm text-red-700">성취 기준을 불러오지 못했습니다.</p>;
  }
  return <CriteriaContent standards={result?.subject === subject ? result.rows : []} loading={result?.subject !== subject} />;
}

export function useEvaluationBackupActions(
  subject: SubjectItem | null, domain: string | null, showStandardsSource: boolean,
  onRestored: (scope: SubjectScope & { domain: string }) => Promise<void>,
) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [restoring, setRestoring] = useState(false);

  const restore = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (inputRef.current) inputRef.current.value = '';
    if (!file) return;
    const target = subject ? `${subject.year}학년도 ${subject.semester}학기 ${subject.grade}학년 ${subject.subject}${domain ? ` / ${domain}` : ''}` : '파일에 기록된 과목';
    const dirty = useRecordsUnsavedStore.getState().hasUnsavedChanges;
    if (!confirm(`${target}의 ${domain ? '평가 영역 기준과 실시 관리' : '과목 탭 전체'}를 백업 내용으로 교체합니다.${dirty ? ' 저장하지 않은 변경은 사라집니다.' : ''} 계속하시겠습니까?`)) return;
    setRestoring(true);
    try {
      const form = new FormData();
      form.append('file', file);
      if (subject) {
        form.append('year', String(subject.year));
        form.append('semester', String(subject.semester));
        form.append('grade', String(subject.grade));
        form.append('subject', subject.subject);
        if (domain) form.append('domain', domain);
      }
      const response = await api.post('/evaluation-backup/restore', form);
      useRecordsUnsavedStore.getState().setHasUnsavedChanges(false, 'domains');
      useRecordsUnsavedStore.getState().setHasUnsavedChanges(false, 'lesson-plans');
      await onRestored(response.data);
    } catch (error: any) {
      alert(error?.response?.data?.error || '백업을 복원하지 못했습니다.');
    } finally {
      setRestoring(false);
    }
  };

  const backup = async (scope: SubjectScope) => {
    if (useRecordsUnsavedStore.getState().hasUnsavedChanges &&
        !confirm('저장하지 않은 변경은 백업에 포함되지 않습니다. 저장된 내용으로 백업하시겠습니까?')) return;
    try {
      const { year, semester, grade, subject } = scope;
      const response = await api.get('/evaluation-backup/export', {
        params: { year, semester, grade, subject, domain }, responseType: 'blob',
      });
      const fallback = treeBackupFilename({
        ...scope, scope: domain ?? undefined, menu: '평가영역관리',
        extension: response.data.type.includes('zip') ? 'zip' : 'xlsx',
      });
      await saveBlob(downloadFilename(response.headers['content-disposition'] || '', fallback), response.data);
    } catch (error: any) {
      const data = error?.response?.data;
      let message = '백업 파일을 다운로드하지 못했습니다.';
      if (data instanceof Blob) {
        try { message = JSON.parse(await data.text()).error || message; } catch { /* keep fallback */ }
      }
      alert(message);
    }
  };
  const downloadSource = async (scope: SubjectScope) => {
    try {
      const response = await criteriaApi.downloadSource('standards', scope.year, scope.semester, scope.grade, scope.subject);
      await saveBlob(downloadFilename(response.headers['content-disposition'] || '', `${scope.subject}_성취기준.xlsx`), response.data);
    } catch {
      alert('성취 기준 원본 파일을 다운로드하지 못했습니다.');
    }
  };

  const restoreAction: PageHeaderAction = {
    key: 'evaluation-backup-restore', type: 'file', inputRef, accept: domain ? '.xlsx,.zip' : '.xlsx', onChange: restore,
    icon: <Upload size={14} />, title: '복원', ariaLabel: '복원', loading: restoring,
  };
  const actions: PageHeaderAction[] = [
    ...(showStandardsSource && subject?.has_standards_source ? [{
      key: 'subject-standards-source', icon: <FileDown size={14} />, title: '성취 기준 원본 다운로드',
      onClick: () => void downloadSource(subject),
    }] : []),
    restoreAction,
    ...(subject ? [{
      key: 'evaluation-backup-download', icon: <Download size={14} />, title: '백업', ariaLabel: '백업',
      onClick: () => void backup(subject),
    }] : []),
  ];
  return actions;
}
