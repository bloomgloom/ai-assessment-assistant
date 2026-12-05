import { useRef, useState } from 'react';

interface Props {
  grade: number;
  override?: number;
  onSave?: (grade: number | null) => Promise<void>;
}

export function RankGradeValue({ grade, override, onSave }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const displayed = override ?? grade;
  const begin = () => {
    setError('');
    setDraft(String(displayed));
  };
  const save = async () => {
    if (saving.current || draft === null || !onSave) return;
    const value = draft.trim();
    if (value && !/^[1-5]$/.test(value)) {
      setError('1부터 5까지 입력하세요.');
      return;
    }
    if (value === String(displayed) || (!value && override === undefined)) {
      setDraft(null);
      return;
    }
    saving.current = true;
    setError('');
    try {
      await onSave(value ? Number(value) : null);
      setDraft(null);
    } catch (failure: any) {
      setError(failure?.response?.data?.error || '석차 등급을 저장할 수 없습니다.');
    } finally {
      saving.current = false;
    }
  };

  if (!onSave) return <>{displayed}</>;
  if (draft === null) return <button type="button" className="w-full cursor-text tabular-nums" aria-label={`석차 등급 ${displayed}, 동점자 등급 수정`}
    onDoubleClick={begin} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); begin(); } }}>
    {displayed}
  </button>;
  return <>
    <input className="input w-full min-w-0 px-0.5 text-center tabular-nums" type="text" inputMode="numeric"
      aria-label="동점자 석차 등급 입력" placeholder="자동" autoFocus value={draft}
      onFocus={event => event.currentTarget.select()}
      onChange={event => setDraft(event.target.value)} onBlur={() => void save()}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); setDraft(null); setError(''); }
        if (event.key === 'Enter') { event.preventDefault(); void save(); }
      }}/>
    {error && <span role="alert" className="absolute left-0 top-full z-20 w-max max-w-48 rounded border border-red-200 bg-white p-1 text-xs text-red-700">{error}</span>}
  </>;
}
