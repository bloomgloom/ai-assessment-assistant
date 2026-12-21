import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react';
import { createPortal } from 'react-dom';
import { History, X } from 'lucide-react';
import { recordsApi } from '../../lib/api';

type HistoryTarget = {
  classId: number;
  studentId: number;
  kind: 'comments' | 'spellcheck' | 'activity' | 'observation' | 'reflection' | 'activity-comprehensive';
  scope: string;
  field: string;
  label: string;
};

type HistoryEntry = {
  id: number;
  created_at: string;
  previous_text: string | null;
  next_text: string | null;
};

function ContentHistoryDialog({ target, onClose }: { target: HistoryTarget; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState('');
  const { classId, studentId, kind, scope, field } = target;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    recordsApi.getContentHistory(classId, studentId, { kind, scope, field }, controller.signal)
      .then(response => setEntries(response.data))
      .catch(() => {
        if (!controller.signal.aborted) setError('변경 이력을 불러오지 못했습니다.');
      });
    return () => controller.abort();
  }, [classId, studentId, kind, scope, field]);

  return createPortal(<dialog ref={dialogRef} onClose={onClose} aria-labelledby={titleId}
    className="m-auto w-[calc(100%-2rem)] max-w-3xl overflow-hidden rounded-xl border border-gray-200 bg-white text-gray-900 shadow-xl backdrop:bg-gray-900/25">
    <section className="flex max-h-[85vh] flex-col">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b px-4 py-3">
        <div>
          <h2 id={titleId} className="text-base font-semibold">변경 이력</h2>
          <p className="mt-1 text-sm text-gray-600">{target.label}</p>
        </div>
        <button className="toolbar-action" type="button" aria-label="닫기" onClick={() => dialogRef.current?.close()}>
          <X size={18} aria-hidden="true"/>
        </button>
      </header>
      {error ? <p role="alert" className="p-4 text-sm text-red-700">{error}</p>
        : !entries?.length ? <p role="status" className="p-4 text-sm text-gray-500">
          {entries ? '저장된 변경 이력이 없습니다.' : '이력을 불러오는 중입니다.'}
        </p> : <ol className="min-h-0 divide-y overflow-auto">
          {entries.map(entry => <li key={entry.id} className="px-4 py-3">
            <time className="text-xs font-medium tabular-nums text-gray-600" dateTime={entry.created_at.replace(' ', 'T') + 'Z'}>
              {new Date(entry.created_at.replace(' ', 'T') + 'Z').toLocaleString('ko-KR')}
            </time>
            <dl className="mt-2 grid gap-3 text-sm sm:grid-cols-2">
              <div className="min-w-0 rounded bg-gray-50 p-2"><dt className="mb-1 text-xs font-medium text-gray-600">이전</dt>
                <dd className="whitespace-pre-wrap break-words">{entry.previous_text ?? '—'}</dd></div>
              <div className="min-w-0 rounded bg-blue-50 p-2"><dt className="mb-1 text-xs font-medium text-blue-700">변경 후</dt>
                <dd className="whitespace-pre-wrap break-words">{entry.next_text ?? '—'}</dd></div>
            </dl>
          </li>)}
        </ol>}
    </section>
  </dialog>, document.body);
}

export function ContentHistoryCell({ history, className, onKeyDown, children, ...props }:
  ComponentPropsWithoutRef<'td'> & { history?: HistoryTarget }) {
  const [open, setOpen] = useState(false);
  return <td {...props} className={history ? `${className ?? ''} group/history` : className} onKeyDown={event => {
    onKeyDown?.(event);
    if (!history || open || event.defaultPrevented || event.key !== 'F2' || !event.shiftKey) return;
    event.preventDefault();
    setOpen(true);
  }}>
    {children}
    {history && <>
      <button type="button" title="변경 이력 (Shift+F2)" aria-label={`${history.label} 변경 이력`} aria-keyshortcuts="Shift+F2"
        className="absolute bottom-2 right-2 z-[2] rounded border border-gray-200 bg-white p-1 text-gray-500 opacity-0 hover:text-blue-700 focus-visible:opacity-100 group-hover/history:opacity-100 group-focus-within/history:opacity-100"
        onClick={() => setOpen(true)}>
        <History size={14} aria-hidden="true"/>
      </button>
      {open && <ContentHistoryDialog target={history} onClose={() => setOpen(false)}/>}
    </>}
  </td>;
}
