import { useState, type ComponentProps } from 'react';
import { AlertCircle, GripVertical, Trash2 } from 'lucide-react';
import { CriteriaEditorPanel } from '../../components/common/CriteriaEditorPanel';
import { Tooltip } from '../../components/common/Tooltip';
import type { SubjectDomainRow } from './types';

interface SubjectDomainsPanelProps {
  prompt: ComponentProps<typeof CriteriaEditorPanel>['prompt'];
  status: 'loading' | 'ready' | 'error';
  rows: SubjectDomainRow[];
  uploaded: boolean;
  ratioError: string | null;
  invalidRatio: boolean;
  isLocked: (row: SubjectDomainRow) => boolean;
  onUpdate: (index: number, patch: Partial<SubjectDomainRow>) => void;
  onRemove: (index: number) => void;
  onMove: (from: number, to: number) => void;
  onAdd: () => void;
}

const fieldClass = 'block min-w-0 space-y-1.5 text-xs font-medium text-gray-600';
const readOnlyClass = 'flex h-9 items-center justify-center rounded-md border border-gray-200 bg-gray-50 text-sm tabular-nums text-gray-700';

export function SubjectDomainsPanel({
  prompt, status, rows, uploaded, ratioError, invalidRatio, isLocked, onUpdate, onRemove, onMove, onAdd,
}: SubjectDomainsPanelProps) {
  const [drag, setDrag] = useState<{ row: SubjectDomainRow; target: number | null } | null>(null);
  const editableIndices = rows.flatMap((row, index) => isLocked(row) ? [] : [index]);
  const draggedIndex = drag ? rows.indexOf(drag.row) : -1;

  if (status === 'loading') {
    return <p role="status" className="py-6 text-center text-sm text-gray-500">평가 영역을 불러오는 중…</p>;
  }
  if (status === 'error') {
    return <p role="alert" className="py-6 text-center text-sm text-red-700">평가 영역을 불러오지 못했습니다. 과목을 다시 선택해 주세요.</p>;
  }

  return <CriteriaEditorPanel
    prompt={prompt}
    items={{
      title: '평가 영역',
      addLabel: '영역 추가',
      onAdd,
      empty: rows.length === 0 && <p className="py-4 text-center text-sm text-gray-500">등록된 평가 영역이 없습니다.</p>,
      children: <>
        {ratioError && <div role="alert" className="flex items-center gap-1.5 rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          <AlertCircle size={14} className="shrink-0" />{ratioError}
        </div>}
        {rows.map((row, index) => {
          const locked = isLocked(row);
          const type = row.eval_type || (uploaded ? '기록' : '수행');
          const record = type === '기록';
          const ratioInvalid = invalidRatio && (type === '지필' || type === '수행');
          const inputClass = 'input h-9 min-w-0 px-2 py-0 text-sm disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-50 disabled:text-gray-700';
          const types = locked ? [type] : uploaded ? ['기록'] : ['지필', '수행', '기록'];
          const itemName = row.name || '평가 영역';
          const editablePosition = editableIndices.indexOf(index);
          const dragTarget = drag?.target === index && draggedIndex !== index && draggedIndex >= 0;

          return <article key={row.id ?? index}
            className={`space-y-3 rounded-lg border bg-white p-3 ${dragTarget ? 'border-blue-400 ring-1 ring-blue-200' : 'border-gray-200'} ${draggedIndex === index ? 'opacity-60' : ''}`}
            onDragOver={event => {
              if (!drag || draggedIndex < 0) return;
              if (locked) {
                if (drag.target !== null) setDrag({ row: drag.row, target: null });
                return;
              }
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              if (drag.target !== index) setDrag({ row: drag.row, target: index });
            }}
            onDrop={event => {
              if (!drag || locked || draggedIndex < 0) return;
              event.preventDefault();
              onMove(draggedIndex, index);
              setDrag(null);
            }}>
            <div className="grid grid-cols-4 gap-2.5">
              <label className={`${fieldClass} text-center`}>
                평가종류
                <select value={type} className={`${inputClass} text-center`} disabled={locked}
                  onChange={event => onUpdate(index, { eval_type: event.target.value, reflected: event.target.value === '기록' ? 'X' : 'O' })}>
                  {types.map(option => <option key={option} value={option}>{option}</option>)}
                </select>
              </label>
              <div className={`${fieldClass} text-center`}>
                학기말 반영
                <div className={readOnlyClass}>{record || row.reflected === 'X' ? 'X' : 'O'}</div>
              </div>
              <label className={`${fieldClass} text-center`}>
                반영비율
                {record ? <span className={readOnlyClass}>-</span> : <input
                  type="number" min="0" value={row.ratio ?? 0} disabled={locked} aria-invalid={ratioInvalid || undefined}
                  className={`${inputClass} subject-domain-number ${ratioInvalid ? 'border-red-300 bg-red-50 text-red-700 focus:ring-red-200' : ''}`}
                  onChange={event => onUpdate(index, { ratio: event.target.value })} />}
              </label>
              <label className={`${fieldClass} text-center`}>
                만점
                {record ? <span className={readOnlyClass}>-</span> : <input
                  type="number" min="0" value={row.max_score ?? 0} disabled={locked} className={`${inputClass} subject-domain-number`}
                  onChange={event => onUpdate(index, { max_score: event.target.value })} />}
              </label>
            </div>
            <div className="flex items-end gap-2.5 border-t border-gray-100 pt-3">
              <label className={`${fieldClass} flex-1`}>
                영역명
                <input type="text" value={row.name || ''} title={row.name || undefined} disabled={locked} className={inputClass}
                  onChange={event => onUpdate(index, { name: event.target.value })} />
              </label>
              <div className="flex h-9 shrink-0 items-center gap-0.5">
                {!locked && <Tooltip content="드래그하거나 위·아래 방향키로 순서 변경" align="end">
                  <button type="button" aria-label={`${itemName} 순서 변경`} disabled={editableIndices.length < 2}
                    className="cursor-grab rounded p-1.5 text-gray-600 enabled:hover:bg-gray-100 active:cursor-grabbing disabled:cursor-default disabled:text-gray-300"
                    draggable={editableIndices.length > 1}
                    onDragStart={event => {
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('application/x-assessment-domain', String(index));
                      setDrag({ row, target: null });
                    }}
                    onDragEnd={() => setDrag(null)}
                    onKeyDown={event => {
                      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                      event.preventDefault();
                      const target = editableIndices[editablePosition + (event.key === 'ArrowUp' ? -1 : 1)];
                      if (target !== undefined) onMove(index, target);
                    }}>
                    <GripVertical size={15} aria-hidden="true" />
                  </button>
                </Tooltip>}
                <Tooltip content={locked ? '엑셀에서 불러온 영역은 삭제할 수 없습니다' : '영역 삭제'} align="end">
                  <button type="button" aria-label={`${itemName} 삭제`} disabled={locked}
                    className="rounded p-1.5 text-red-600 enabled:hover:bg-red-50 disabled:text-gray-300" onClick={() => onRemove(index)}>
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </Tooltip>
              </div>
            </div>
          </article>;
        })}
      </>,
    }}
  />;
}
