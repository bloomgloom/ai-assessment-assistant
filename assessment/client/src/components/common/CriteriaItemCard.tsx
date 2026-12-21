import { DragEvent, ReactNode } from 'react';
import { GripVertical, Trash2 } from 'lucide-react';
import { StableTextarea } from './StableTextarea';
import { Tooltip } from './Tooltip';

interface CriteriaItemCardProps {
  checked: boolean;
  title: string;
  instruction: string;
  result: string;
  titlePlaceholder: string;
  instructionPlaceholder: string;
  resultPlaceholder: string;
  resultLabel: string;
  score?: string;
  scoreLabel?: string;
  draggable?: boolean;
  onCheckedChange: (checked: boolean) => void;
  onTitleChange: (value: string) => void;
  onInstructionChange: (value: string) => void;
  onResultChange: (value: string) => void;
  onScoreChange?: (value: string) => void;
  onRemove: () => void;
  extraHeader?: ReactNode;
  instructionDisabled?: boolean;
  showCheckbox?: boolean;
  showInstruction?: boolean;
  dragActive?: boolean;
  dragOver?: boolean;
  onDragStart?: (event: DragEvent<HTMLDivElement>) => void;
  onDragEnd?: () => void;
  onDragOver?: (event: DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: DragEvent<HTMLDivElement>) => void;
}

export function CriteriaItemCard({
  checked,
  title,
  instruction,
  result,
  titlePlaceholder,
  instructionPlaceholder,
  resultPlaceholder,
  resultLabel,
  score,
  scoreLabel = '배점',
  draggable,
  onCheckedChange,
  onTitleChange,
  onInstructionChange,
  onResultChange,
  onScoreChange,
  onRemove,
  extraHeader,
  instructionDisabled,
  showCheckbox = true,
  showInstruction = true,
  dragActive,
  dragOver,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: CriteriaItemCardProps) {
  return (
    <div
      className={`rounded-lg border bg-white p-4 transition-colors ${
        dragActive
          ? 'border-blue-300 opacity-50'
          : dragOver
            ? 'border-blue-500 ring-2 ring-blue-200'
            : checked
              ? 'border-blue-400 ring-1 ring-blue-200'
              : 'border-gray-200'
      }`}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <div className="mb-3 flex items-end gap-2.5">
        {showCheckbox && (
          <input
            type="checkbox"
            aria-label={`${title || '평가 항목'} 선택`}
            className="mb-2.5 h-4 w-4 shrink-0 accent-blue-500"
            checked={checked}
            onChange={e => onCheckedChange(e.target.checked)}
          />
        )}
        {draggable && (
          <div
            className="mb-1 shrink-0 cursor-grab rounded p-1.5 text-gray-500 hover:bg-gray-100 active:cursor-grabbing"
            draggable
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            title="드래그하여 순서 변경"
          >
            <GripVertical size={16} />
          </div>
        )}
        <label className="min-w-0 flex-1 space-y-1.5 text-xs font-medium text-gray-600">
          항목명
          <input className="input h-9 px-2 py-0 text-sm font-medium" placeholder={titlePlaceholder}
            value={title} onChange={e => onTitleChange(e.target.value)} />
        </label>
        {score !== undefined && onScoreChange && (
          <label className="w-16 shrink-0 space-y-1.5 text-center text-xs font-medium text-gray-600">
            {scoreLabel}
            <input
              className="input h-9 px-2 py-0 text-center text-sm"
              type="number"
              placeholder="2"
              value={score}
              onChange={e => onScoreChange(e.target.value)}
            />
          </label>
        )}
        {extraHeader}
        <Tooltip content="항목 삭제" align="end" className="mb-1 shrink-0">
          <button type="button" aria-label={`${title || '항목'} 삭제`}
            className="rounded p-1.5 text-red-600 transition-colors hover:bg-red-50" onClick={onRemove}>
            <Trash2 size={15} aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      <div className="flex gap-3 items-start">
        {showInstruction && (
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-xs text-gray-500 font-medium">지시 사항</span>
            <StableTextarea
              className="textarea w-full text-sm leading-relaxed resize-y"
              style={{ minHeight: '90px' }}
              placeholder={instructionPlaceholder}
              value={instruction}
              onChange={e => onInstructionChange(e.target.value)}
              disabled={instructionDisabled}
            />
          </label>
        )}
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-xs text-gray-500 font-medium">{resultLabel}</span>
          <StableTextarea
            className="textarea w-full text-sm leading-relaxed resize-y"
            style={{ minHeight: '90px' }}
            placeholder={resultPlaceholder}
            value={result}
            onChange={e => onResultChange(e.target.value)}
          />
        </label>
      </div>
    </div>
  );
}
