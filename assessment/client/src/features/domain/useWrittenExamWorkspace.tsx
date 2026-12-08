import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Save, Upload } from 'lucide-react';
import api, { criteriaApi } from '../../lib/api';
import { downloadUrl, saveBlob } from '../../lib/desktopFiles';
import { downloadFilename, treeBackupFilename } from '../../lib/backupFilename';
import { PageHeaderAction } from '../../components/common/PageHeaderActions';
import { SubjectItem } from './types';
import { DomainTab } from './constants';
import { ItemsRow, WrittenExamItemsTable } from './WrittenExamItemsTable';
import type { WrittenStandard } from './WrittenStandardChips';

const Pdf = lazy(() => import('../../components/preview/PdfArtifactPreview'));
const Hwpx = lazy(() => import('../../components/preview/HwpxArtifactPreview'));
type ExamState = {
  items: { filename: string; revision: string; rows: ItemsRow[] } | null;
  paper: { filename: string; revision: string } | null;
  labels: string[];
};
type DocxRun = { text: string } | { image: string };
type DocxBlock = { paragraph: DocxRun[] } | { table: DocxRun[][][] };
const renderDocx = (runs: DocxRun[]) => runs.map((run, index) => 'image' in run
  ? <img key={index} src={run.image} alt="원안지 그림" className="my-2 max-w-full"/>
  : <span key={index}>{run.text}</span>);

function PaperPreview({ url, docxUrl, filename }: { url: string; docxUrl: string; filename: string }) {
  const [pages, setPages] = useState(0);
  const [doc, setDoc] = useState<DocxBlock[] | null>(null);
  const [error, setError] = useState(false);
  const ext = filename.split('.').pop()?.toLowerCase();
  useEffect(() => {
    if (ext !== 'docx') return;
    const controller = new AbortController();
    api.get<DocxBlock[]>(docxUrl, { signal: controller.signal }).then(result => setDoc(result.data), () => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [docxUrl, ext]);
  const loading = <div className="p-8 text-center text-gray-500">원안지 불러오는 중…</div>;
  if (ext === 'pdf') return <Suspense fallback={loading}><Pdf fileUrl={url} pdfPages={pages} setPdfPages={setPages}/></Suspense>;
  if (ext === 'hwpx') return <Suspense fallback={loading}><Hwpx fileUrl={url}/></Suspense>;
  if (error) return <p role="alert" className="p-8">DOCX 원안지를 열 수 없습니다.</p>;
  if (!doc) return loading;
  return <div className="h-full overflow-auto bg-gray-100 p-6">
    <article className="mx-auto min-h-full max-w-4xl space-y-2 bg-white p-8 text-sm shadow">
      {doc.map((block, index) => 'paragraph' in block
        ? <div key={index} className="min-h-4 whitespace-pre-wrap">{renderDocx(block.paragraph)}</div>
        : <table key={index} className="w-full border-collapse"><tbody>{block.table.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c} className="whitespace-pre-wrap border p-2">{renderDocx(cell)}</td>)}</tr>)}</tbody></table>)}
    </article>
  </div>;
}

export function useWrittenExamWorkspace(
  subject: SubjectItem | null,
  domain: string | null,
  tab: DomainTab,
  setDirty: (value: boolean) => void,
) {
  const [state, setState] = useState<ExamState | null>(null);
  const [rows, setRows] = useState<ItemsRow[]>([]);
  const [standards, setStandards] = useState<WrittenStandard[]>([]);
  const [standardsError, setStandardsError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadedScope, setLoadedScope] = useState('');
  const scope = useMemo(() => {
    if (!subject || !domain || !subject.writtenDomains?.some(item => item.name === domain)) return '';
    return new URLSearchParams({
      year: String(subject.year), semester: String(subject.semester), grade: String(subject.grade),
      subject: subject.subject, domain,
    }).toString();
  }, [subject, domain]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const endpoint = (subpath = '') => `/written-exam-documents${subpath}?${scope}`;
  const fail = (failure: any) => setError(failure?.response?.data?.error || failure?.message || '지필 자료 처리에 실패했습니다.');
  const receive = (value: ExamState) => {
    if (currentScope.current !== scope) return;
    setState(value);
    setRows(value.items?.rows || []);
    setLoadedScope(scope);
    setDirty(false);
  };
  useEffect(() => {
    setError('');
    if (!scope) return;
    const controller = new AbortController();
    api.get<ExamState>(endpoint(), { signal: controller.signal }).then(result => receive(result.data), error => {
      if (!controller.signal.aborted) fail(error);
    });
    return () => controller.abort();
  }, [scope]);
  useEffect(() => {
    setStandards([]);
    setStandardsError('');
    if (!scope || !subject) return;
    let cancelled = false;
    criteriaApi.getStandards(subject.year, subject.semester, subject.grade, subject.subject).then(result => {
      if (!cancelled) setStandards(result.data);
    }, () => {
      if (!cancelled) setStandardsError('성취 기준 관리의 원본 목록을 불러오지 못했습니다.');
    });
    return () => { cancelled = true; };
  }, [scope, subject]);

  const loaded = !!scope && scope === loadedScope;
  const doc = loaded ? (tab === 'written-paper' ? state?.paper : state?.items) : null;
  const dirty = loaded && JSON.stringify(rows) !== JSON.stringify(state?.items?.rows || []);
  const operation = async (action: () => Promise<void>, reload = true) => {
    setBusy(true);
    setError('');
    try {
      await action();
      if (reload) receive((await api.get<ExamState>(endpoint())).data);
    } catch (error) {
      if (currentScope.current === scope) fail(error);
    } finally {
      setBusy(false);
    }
  };
  const uploadAction = (kind: 'items' | 'paper' | 'restore'): PageHeaderAction => ({
    type: 'file', key: kind,
    icon: <Upload size={14}/>,
    title: kind === 'restore' ? '복원' : kind === 'items' ? '문항정보표 엑셀 업로드' : '원안지 파일 업로드',
    className: kind === 'restore' ? undefined : 'border-blue-300 text-blue-700 hover:bg-blue-50',
    accept: kind === 'restore' ? '.zip' : kind === 'items' ? '.xlsx' : '.hwpx,.docx,.pdf',
    disabled: busy,
    onChange: event => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      if ((kind === 'restore' || doc) && !confirm(kind === 'restore'
        ? '선택한 지필 영역의 문항정보표와 원안지를 백업 내용으로 복원하시겠습니까?'
        : '현재 파일을 새 파일로 바꾸시겠습니까?')) return;
      const form = new FormData();
      form.append('file', file);
      void operation(async () => { await api.post(endpoint(kind === 'restore' ? '/restore' : '/file/' + kind), form); });
    },
  });
  const kind = tab === 'written-paper' ? 'paper' : 'items';
  const persistItems = async () => {
    const items = state?.items;
    if (!items) return;
    const retained = new Set(rows.map(row => row.row));
    await api.put(endpoint('/items'), {
      revision: items.revision,
      rows: rows.map(({ row, cells }) => ({ row, cells })),
      deletedRows: items.rows.filter(row => !retained.has(row.row)).map(row => row.row),
    });
  };
  const save = () => {
    if (!state?.items || !dirty || busy) return;
    void operation(persistItems);
  };
  useEffect(() => {
    if (!scope) return;
    const onSave = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      save();
    };
    window.addEventListener('keydown', onSave);
    return () => window.removeEventListener('keydown', onSave);
  });
  const actions: PageHeaderAction[] = [
    ...(kind === 'items' ? [{
      key: 'save-written-items', label: '저장', variant: 'primary' as const, icon: <Save size={14}/>,
      disabled: busy || !dirty, onClick: save, title: '문항정보표 저장',
    }] : []),
    uploadAction(kind),
    {
      key: 'download-written', variant: 'success', icon: <Download size={14}/>, disabled: busy || !doc,
      title: kind === 'items' ? '문항정보표 엑셀 다운로드' : '원안지 파일 다운로드',
      onClick: () => {
        if (!doc) return;
        const url = '/api' + endpoint('/file/' + kind) + '&download=1';
        void operation(async () => {
          if (kind === 'items' && dirty) {
            await persistItems();
            receive((await api.get<ExamState>(endpoint())).data);
          }
          await downloadUrl(url, doc.filename);
        }, false);
      },
    },
    uploadAction('restore'),
    {
      key: 'backup-written', icon: <Download size={14}/>, title: '백업', disabled: busy || !loaded || (!state?.items && !state?.paper),
      onClick: () => void operation(async () => {
        if (dirty && state?.items) {
          await persistItems();
          receive((await api.get<ExamState>(endpoint())).data);
        }
        const result = await api.get(endpoint('/backup'), { responseType: 'blob' });
        const fallback = subject
          ? treeBackupFilename({ ...subject, scope: domain ?? undefined, menu: '평가영역관리', extension: 'zip' })
          : '평가영역관리.zip';
        await saveBlob(downloadFilename(result.headers['content-disposition'] || '', fallback), result.data);
      }, false),
    },
  ];
  const content = <div className="flex h-full min-h-0 flex-col overflow-hidden">
    {error && <p role="alert" className="border-b border-red-100 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}
    {kind === 'items' && standardsError && <p role="status" className="border-b border-amber-100 bg-amber-50 px-4 py-2 text-sm text-amber-800">{standardsError}</p>}
    {!loaded ? (!error && <p className="p-8 text-center text-gray-500">지필 자료 불러오는 중…</p>) : kind === 'paper'
      ? state?.paper
        ? <div className="min-h-0 flex-1"><PaperPreview key={state.paper.revision} url={'/api' + endpoint('/file/paper')} docxUrl={endpoint('/docx')} filename={state.paper.filename}/></div>
        : <p className="p-8 text-center text-gray-500">원안지 파일을 업로드하세요.</p>
      : !state?.items ? <p className="p-8 text-center text-gray-500">문항정보표 엑셀을 업로드하세요.</p>
        : <WrittenExamItemsTable key={state.items.revision} rows={rows} standards={standards} disabled={busy}
          onRowsChange={next => {
            setRows(next);
            setDirty(JSON.stringify(next) !== JSON.stringify(state.items?.rows));
          }}/>}
  </div>;
  return { active: !!scope, actions, content };
}
