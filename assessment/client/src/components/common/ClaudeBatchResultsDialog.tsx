import { useEffect, useState } from 'react';

export interface ClaudeBatchResultJob {
  id: string;
  contentType: string;
  domains: string[];
  studentIds: number[];
  total: number;
  startedAt: number;
  providerBatchIds?: string[];
  lockedCells?: Array<{ contentType: string; domain: string; studentIds: number[] }>;
  status?: string;
  message?: string;
}

function startedAtLabel(value: number) {
  if (!value) return '-';
  return new Intl.DateTimeFormat('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}

export function ClaudeBatchResultsDialog({ title = 'Claude 배치 결과', subtitle, jobs, kindLabel, domainLabel, onReceive, onClose }: {
  title?: string;
  subtitle: string;
  jobs: ClaudeBatchResultJob[];
  kindLabel: (job: ClaudeBatchResultJob) => string;
  domainLabel: (job: ClaudeBatchResultJob) => string;
  onReceive: (jobId: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [receivingId, setReceivingId] = useState('');
  const [checkingAll, setCheckingAll] = useState(false);
  const busy = Boolean(receivingId) || checkingAll;
  const ready = jobs.filter(job => job.providerBatchIds?.length);

  const check = async (single?: ClaudeBatchResultJob) => {
    if (busy) return;
    const targets = single ? [single] : ready;
    let failed = 0;
    setCheckingAll(!single);
    try {
      for (const job of targets) {
        setReceivingId(job.id);
        try {
          const done = await onReceive(job.id);
          if (!done && single) alert('Claude 배치가 아직 서버에서 진행 중입니다.');
        } catch {
          failed++;
        }
      }
      if (failed) alert(`배치 ${failed}건의 결과 확인에 실패했습니다. 잠시 후 다시 시도해 주세요.`);
    } finally {
      setReceivingId('');
      setCheckingAll(false);
    }
  };

  useEffect(() => {
    if (jobs.length === 0) onClose();
  }, [jobs.length, onClose]);

  if (jobs.length === 0) return null;

  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onClick={() => { if (!busy) onClose(); }}>
    <div className="w-[48rem] max-w-[calc(100vw-2rem)] rounded-lg border border-gray-200 bg-white shadow-xl" onClick={event => event.stopPropagation()}>
      <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
        <div><h3 className="text-sm font-semibold text-gray-900">{title}</h3><p className="mt-1 text-xs text-gray-500">{subtitle}</p></div>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" className="btn-secondary h-8 whitespace-nowrap px-3 text-xs"
            disabled={busy || !ready.length} onClick={() => void check()}>
            {checkingAll ? '전체 확인 중...' : '전체 확인'}
          </button>
          <button type="button" className="rounded px-2 py-1 text-sm text-gray-500 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-50" onClick={onClose} disabled={busy}>닫기</button>
        </div>
      </div>
      <div className="max-h-[65vh] overflow-auto p-4">
        <table className="w-full min-w-[45.75rem] table-fixed border-collapse text-sm">
          <colgroup><col className="w-24"/><col/><col className="w-20"/><col className="w-40"/><col className="w-28"/></colgroup>
          <thead><tr className="border-b bg-gray-50 text-xs font-semibold text-gray-600"><th className="whitespace-nowrap px-3 py-2 text-center">종류</th><th className="px-3 py-2 text-center">영역</th><th className="whitespace-nowrap px-3 py-2 text-center">인원 수</th><th className="whitespace-nowrap px-3 py-2 text-center">요청 시각</th><th className="whitespace-nowrap px-3 py-2 text-center">결과</th></tr></thead>
          <tbody>{jobs.map(job => {
            const requestPending = !job.providerBatchIds?.length;
            return <tr key={job.id} className="border-b last:border-b-0"><td className="whitespace-nowrap px-3 py-2 text-center text-gray-800">{kindLabel(job)}</td><td className="break-words px-3 py-2 text-center text-gray-600">{domainLabel(job)}</td><td className="whitespace-nowrap px-3 py-2 text-center tabular-nums text-gray-600">{job.studentIds.length || job.total}</td><td className="whitespace-nowrap px-3 py-2 text-center text-gray-600">{startedAtLabel(job.startedAt)}</td><td className="whitespace-nowrap px-3 py-2 text-center"><button type="button" className="btn-secondary h-8 whitespace-nowrap px-3 text-xs" onClick={() => void check(job)} disabled={requestPending || busy}>{requestPending ? '요청 중' : receivingId === job.id ? '확인 중...' : '확인'}</button></td></tr>;
          })}</tbody>
        </table>
      </div>
    </div>
  </div>;
}
