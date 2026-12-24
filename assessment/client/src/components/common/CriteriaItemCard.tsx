import { DragEvent, KeyboardEvent, ReactNode } from 'react';
import { GripVertical, Trash2 } from 'lucide-react';
import { StableTextarea } from './StableTextarea';
import { Tooltip } from './Tooltip';

interface CriteriaCardProps {
  children: ReactNode;
  nameLabel?: string;
  removeLabel?: string;
  onMoveKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  checked?: boolean;
  title: string;
  titlePlaceholder?: string;
  score?: string;
  scoreLabel?: string;
  draggable?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  onTitleChange?: (value: string) => void;
  onScoreChange?: (value: string) => void;
  onRemove?: () => void;
  extraHeader?: ReactNode;
  showCheckbox?: boolean;
  dragActive?: boolean;
  dragOver?: boolean;
  onDragStart?: (event: DragEvent<HTMLButtonElement>) => void;
  onDragEnd?: () => void;
  onDragOver?: (event: DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: DragEvent<HTMLDivElement>) => void;
}

export function CriteriaCard({
  children,
  nameLabel = '항목명',
  removeLabel = '항목 삭제',
  onMoveKeyDown,
  checked,
  title,
  titlePlaceholder,
  score,
  scoreLabel = '배점',
  draggable,
  onCheckedChange,
  onTitleChange,
  onScoreChange,
  onRemove,
  extraHeader,
  showCheckbox = !!onCheckedChange,
  dragActive,
  dragOver,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: CriteriaCardProps) {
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
            onChange={e => onCheckedChange?.(e.target.checked)}
          />
        )}
        {draggable !== undefined && (
          <button
            type="button"
            aria-label={`${title || nameLabel} 순서 변경`}
            disabled={!draggable}
            tabIndex={onMoveKeyDown ? 0 : -1}
            onKeyDown={draggable ? onMoveKeyDown : undefined}
            className={`mb-1 shrink-0 rounded p-1.5 text-gray-500 ${draggable
              ? 'cursor-grab hover:bg-gray-100 active:cursor-grabbing'
              : 'cursor-not-allowed opacity-40'}`}
            draggable={draggable}
            onDragStart={draggable ? onDragStart : undefined}
            onDragEnd={onDragEnd}
            title={!draggable ? undefined : onMoveKeyDown ? '드래그하거나 위·아래 방향키로 순서 변경' : '드래그하여 순서 변경'}
          >
            <GripVertical size={16} />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <input
            className="input h-9 px-2 py-0 text-sm font-medium read-only:bg-gray-50"
            aria-label={nameLabel}
            title={title || undefined}
            placeholder={titlePlaceholder}
            value={title}
            readOnly={!onTitleChange}
            onChange={e => onTitleChange?.(e.target.value)}
          />
        </div>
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
        <div className="mb-1 flex shrink-0">
          <Tooltip content={onRemove ? removeLabel : undefined} align="end">
            <button type="button" aria-label={`${title || nameLabel} 삭제`}
              className="rounded p-1.5 text-red-600 transition-colors enabled:hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40" disabled={!onRemove} onClick={onRemove}>
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      </div>
      {children}
    </div>
  );
}

interface CriteriaItemCardProps extends Omit<CriteriaCardProps, 'children'> {
  instruction?: string;
  result: string;
  instructionPlaceholder?: string;
  resultPlaceholder: string;
  onInstructionChange?: (value: string) => void;
  onResultChange: (value: string) => void;
  instructionDisabled?: boolean;
  showInstruction?: boolean;
}

export function CriteriaItemCard({
  instruction,
  result,
  instructionPlaceholder,
  resultPlaceholder,
  onInstructionChange,
  onResultChange,
  instructionDisabled,
  showInstruction = !!onInstructionChange,
  ...card
}: CriteriaItemCardProps) {
  return (
    <CriteriaCard {...card}>
      <div className="flex gap-3 items-start">
        {showInstruction && (
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-xs text-gray-500 font-medium">지시 사항</span>
            <StableTextarea
              className="textarea w-full text-sm leading-relaxed resize-y"
              style={{ minHeight: '90px' }}
              placeholder={instructionPlaceholder}
              value={instruction}
              onChange={e => onInstructionChange?.(e.target.value)}
              disabled={instructionDisabled}
            />
          </label>
        )}
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-xs text-gray-500 font-medium">내용</span>
          <StableTextarea
            className="textarea w-full text-sm leading-relaxed resize-y"
            style={{ minHeight: '90px' }}
            placeholder={resultPlaceholder}
            value={result}
            onChange={e => onResultChange(e.target.value)}
          />
        </label>
      </div>
    </CriteriaCard>
  );
}
