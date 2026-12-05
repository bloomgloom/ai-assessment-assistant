import { useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Tooltip } from '../../components/common/Tooltip';

export type WrittenStandard = { code: string; content: string };
type StandardChip = { code: string; content: string; stored: string };

export function writtenStandardsByCode(standards: WrittenStandard[]) {
  const choices = new Map<string, WrittenStandard>();
  for (const standard of standards) {
    const code = standard.code?.trim().replace(/^\[(.+)\]$/, '$1');
    if (code && standard.content?.trim() && !choices.has(code)) choices.set(code, { code, content: standard.content.trim() });
  }
  return choices;
}

export function readWrittenStandardChips(value: string, standards: Map<string, WrittenStandard>): StandardChip[] {
  const raw = value.trim();
  if (!raw) return [];
  const references = [...raw.matchAll(/\[([^\[\]\r\n]+)\]/g)]
    .filter(match => standards.has(match[1]) || (/^[\p{L}\p{N}-]+$/u.test(match[1]) && /\d/.test(match[1])));

  const fromText = (text: string): StandardChip[] => {
    const trimmed = text.trim();
    if (!trimmed) return [];
    const codes = trimmed.split(/[,\n、]+/).map(code => code.trim());
    if (codes.every(code => standards.has(code))) {
      return codes.map(code => ({ code, content: standards.get(code)!.content, stored: `[${code}]` }));
    }
    const matching = [...standards.values()].filter(option => option.content === trimmed);
    if (matching.length === 1) {
      const { code, content } = matching[0];
      return [{ code, content, stored: `[${code}] ${trimmed}` }];
    }
    return [{ code: '', content: trimmed, stored: trimmed }];
  };

  if (!references.length) return fromText(raw);
  const chips = fromText(raw.slice(0, references[0].index).replace(/,\s*$/, ''));
  references.forEach((reference, i) => {
    const code = reference[1];
    const end = references[i + 1]?.index;
    const segment = raw.slice(reference.index, end).trim();
    const stored = end === undefined ? segment : segment.replace(/,\s*$/, '');
    chips.push({
      code,
      content: standards.get(code)?.content || stored.slice(reference[0].length).trim() || '성취 기준 관리에서 내용을 찾을 수 없습니다.',
      stored,
    });
  });
  return chips;
}

interface Props {
  row: number;
  value: string;
  standards: Map<string, WrittenStandard>;
  disabled: boolean;
  onChange: (value: string) => void;
}

export function WrittenStandardChips({ row, value, standards, disabled, onChange }: Props) {
  const [view, setView] = useState<'add' | StandardChip | null>(null);
  const [search, setSearch] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const chips = readWrittenStandardChips(value, standards);
  const selected = new Set(chips.map(chip => chip.code));
  const term = search.trim().toLocaleLowerCase();
  const unselected = [...standards.values()].filter(option => !selected.has(option.code));
  const options = unselected.filter(option => `${option.code} ${option.content}`.toLocaleLowerCase().includes(term));
  const labelId = `written-standard-dialog-${row}`;

  useEffect(() => {
    if (view && !dialog.current?.open) dialog.current?.showModal();
  }, [view]);

  const update = (next: StandardChip[]) => onChange(next.map(chip => chip.stored).join(', '));
  const close = () => dialog.current?.close();

  return <div className="flex min-h-8 flex-wrap items-center gap-1 px-1 py-0.5">
    {chips.map((chip, index) => (
      <span key={`${chip.code}-${index}`} className="inline-flex max-w-full items-center rounded border border-blue-200 bg-blue-50 text-blue-800">
        <Tooltip content={<span className="block whitespace-pre-wrap text-left">{chip.content}</span>}>
          <button type="button" className="max-w-full truncate px-1.5 py-0.5 text-xs font-medium hover:bg-blue-100"
            aria-label={`행 ${row} ${chip.code || '원본'} 성취 기준 내용`} onClick={() => setView(chip)}>
            {chip.code || '원본'}
          </button>
        </Tooltip>
        <button type="button" disabled={disabled}
          className="shrink-0 border-l border-blue-200 px-0.5 py-0.5 hover:bg-blue-100 disabled:opacity-40"
          aria-label={`행 ${row} ${chip.code || '원본'} 성취 기준 삭제`}
          onClick={() => update(chips.filter((_, i) => i !== index))}><X size={12}/></button>
      </span>
    ))}
    <button type="button" disabled={disabled}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-dashed border-blue-300 text-blue-600 hover:bg-blue-50 disabled:opacity-40"
      aria-label={`행 ${row} 성취 기준 추가`} aria-haspopup="dialog"
      onClick={() => { setSearch(''); setView('add'); }}><Plus size={14}/></button>

    <dialog ref={dialog} aria-labelledby={labelId}
      className="m-auto max-h-[80vh] w-[min(32rem,calc(100vw-2rem))] overflow-hidden rounded-lg border border-gray-200 bg-white p-0 shadow-xl backdrop:bg-black/25"
      onClose={() => setView(null)} onClick={event => { if (event.target === event.currentTarget) close(); }}>
      {view && <div className="flex max-h-[80vh] flex-col">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3">
          <h2 id={labelId} className="text-sm font-semibold text-gray-800">
            {view === 'add' ? '성취 기준 추가' : view.code || '원본 성취 기준'}
          </h2>
          <button type="button" aria-label="닫기" className="rounded p-1 text-gray-500 hover:bg-gray-100" onClick={close}><X size={17}/></button>
        </div>
        {view === 'add' ? <>
          <div className="shrink-0 border-b px-4 py-2">
            <input autoFocus type="search" aria-label="성취 기준 검색" placeholder="코드 또는 내용 검색"
              className="input w-full text-sm" value={search} onChange={event => setSearch(event.target.value)}/>
          </div>
          <div className="min-h-0 overflow-auto">
            {options.length ? options.map(option => <button key={option.code} type="button" disabled={disabled}
              className="flex w-full items-start gap-3 border-b px-4 py-2 text-left text-sm hover:bg-blue-50"
              onClick={() => update([...chips, { ...option, stored: `[${option.code}]` }])}>
              <span className="shrink-0 font-medium text-blue-700">{option.code}</span>
              <span className="min-w-0 whitespace-pre-wrap text-gray-700">{option.content}</span>
            </button>) : <p className="p-4 text-sm text-gray-500">
              {!standards.size ? '등록된 성취 기준이 없습니다.' : !unselected.length ? '선택 가능한 성취 기준을 모두 추가했습니다.' : '검색 결과가 없습니다.'}
            </p>}
          </div>
        </> : <p className="min-h-0 overflow-auto whitespace-pre-wrap break-words p-4 text-sm text-gray-700">{view.content}</p>}
      </div>}
    </dialog>
  </div>;
}
