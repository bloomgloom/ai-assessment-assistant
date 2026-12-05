import { useEffect, useId, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { RECORDS_CELL_HOVER_DELAY_MS } from './constants';
import type { ScoreHistoryItem } from './types';

const CLOSE_DELAY = 150;
const VIEWPORT_MARGIN = 8;
const POINTER_OFFSET = 16;

type PointerPosition = { x: number; y: number };

function formatHistoryTime(value: string) {
  if (!value) return '—';
  const normalized = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('ko-KR', { hour12: false });
}

function ScoreHistoryDialog({ history, onClose }: { history: ScoreHistoryItem[]; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [newestFirst, setNewestFirst] = useState(true);
  const rows = newestFirst ? history : [...history].reverse();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={event => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      className="m-auto max-h-[85vh] w-11/12 max-w-3xl overflow-hidden rounded-lg border border-gray-200 bg-white p-0 text-sm text-gray-900 shadow-xl backdrop:bg-gray-900/30"
    >
      <section className="flex max-h-[85vh] flex-col">
        <header className="flex items-center justify-between border-b px-4 py-3">
          <h2 id={titleId} className="font-semibold">점수 이력</h2>
          <button type="button" className="btn-secondary" onClick={() => dialogRef.current?.close()}>닫기</button>
        </header>
        <div className="min-h-0 overflow-auto overscroll-contain">
          {rows.length ? (
            <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 bg-gray-50 text-gray-700">
                <tr>
                  <th scope="col" aria-sort={newestFirst ? 'descending' : 'ascending'} className="whitespace-nowrap border-b px-3 py-2">
                    <button
                      type="button"
                      className="rounded underline decoration-gray-400 underline-offset-2 hover:text-blue-700"
                      title={newestFirst ? '오래된 순으로 정렬' : '최신순으로 정렬'}
                      onClick={() => setNewestFirst(value => !value)}
                    >
                      날짜 <span aria-hidden="true">{newestFirst ? '↓' : '↑'}</span>
                    </button>
                  </th>
                  {['점수', '작성자', '이유'].map(label => (
                    <th key={label} scope="col" className="whitespace-nowrap border-b px-3 py-2">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(item => (
                  <tr key={item.event_id} className="border-b align-top last:border-b-0">
                    <td className="whitespace-nowrap px-3 py-2">{formatHistoryTime(item.created_at)}</td>
                    <td className="whitespace-nowrap px-3 py-2">{item.new_score || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2">{item.source === 'llm' ? 'AI' : '사용자'}</td>
                    <td className="w-full min-w-36 whitespace-pre-wrap break-words px-3 py-2">{item.reason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="p-4 text-gray-500">저장된 점수 이력이 없습니다.</p>}
        </div>
      </section>
    </dialog>,
    document.body,
  );
}

export function ScoringReasonPopover({
  reason,
  history,
  canEditReason,
  isOpen,
  onShow,
  onHide,
  onManualReasonChange,
  children,
}: {
  reason: string;
  history: ScoreHistoryItem[];
  canEditReason: boolean;
  isOpen: boolean;
  onShow: () => void;
  onHide: () => void;
  onManualReasonChange: (value: string) => void;
  children: (showReasonEditor: () => void) => ReactNode;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number>();
  const pointerPosition = useRef<PointerPosition>();
  const focusEditor = useRef(false);
  const [placement, setPlacement] = useState<CSSProperties>();
  const [showHistory, setShowHistory] = useState(false);
  const hasPopoverContent = !!reason || history.length > 0 || canEditReason;
  const visible = isOpen && hasPopoverContent && !!placement && !showHistory;

  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    if (!visible) return;
    const popover = popoverRef.current;
    if (focusEditor.current) {
      focusEditor.current = false;
      popover?.querySelector<HTMLElement>('textarea, button')?.focus();
    }
    const outside = (target: EventTarget | null) => (
      target instanceof Node && !anchorRef.current?.contains(target) && !popover?.contains(target)
    );
    const dismiss = (event: Event) => {
      if (outside(event.target)) onHide();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (popover?.contains(document.activeElement)) anchorRef.current?.querySelector('input')?.focus();
        onHide();
      }
    };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('mouseup', dismiss, true);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', onHide);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('mouseup', dismiss, true);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', onHide);
      document.removeEventListener('keydown', escape);
    };
  }, [onHide, visible]);

  const openPopover = (pointer?: PointerPosition) => {
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(360, window.innerWidth - 2 * VIEWPORT_MARGIN);
    const preferredLeft = pointer ? pointer.x + POINTER_OFFSET : rect.left + (rect.width - width) / 2;
    const preferredTop = pointer ? pointer.y + POINTER_OFFSET : rect.bottom;
    const aboveAnchor = pointer ? pointer.y - POINTER_OFFSET : rect.top;
    const left = Math.max(VIEWPORT_MARGIN, Math.min(preferredLeft, window.innerWidth - width - VIEWPORT_MARGIN));
    const below = window.innerHeight - preferredTop - VIEWPORT_MARGIN;
    const above = aboveAnchor - VIEWPORT_MARGIN;
    const preferAbove = below < (pointer ? 96 : 220) && above > below;
    setPlacement({
      left,
      width,
      maxWidth: window.innerWidth - left - VIEWPORT_MARGIN,
      maxHeight: preferAbove ? above : below,
      ...(preferAbove ? { bottom: window.innerHeight - aboveAnchor } : { top: preferredTop }),
    });
    onShow();
  };

  const trackPointer = (event: MouseEvent<HTMLDivElement>) => {
    if (!isOpen) pointerPosition.current = { x: event.clientX, y: event.clientY };
  };

  const showReasonEditor = () => {
    window.clearTimeout(timer.current);
    if (!isOpen) {
      openPopover(anchorRef.current?.matches(':hover') ? pointerPosition.current : undefined);
    }
  };

  const hoverAnchor = (event: MouseEvent<HTMLDivElement>) => {
    window.clearTimeout(timer.current);
    if (!isOpen && !showHistory) {
      trackPointer(event);
      timer.current = window.setTimeout(() => {
        if (anchorRef.current?.matches(':hover')) openPopover(pointerPosition.current);
      }, RECORDS_CELL_HOVER_DELAY_MS);
    }
  };

  const scheduleClose = (relatedTarget: EventTarget | null) => {
    window.clearTimeout(timer.current);
    if (relatedTarget instanceof Node && (
      anchorRef.current?.contains(relatedTarget) || popoverRef.current?.contains(relatedTarget)
    )) return;
    if (isOpen) timer.current = window.setTimeout(onHide, CLOSE_DELAY);
  };

  const openHistory = () => {
    window.clearTimeout(timer.current);
    onHide();
    setShowHistory(true);
  };

  return (
    <div
      ref={anchorRef}
      onMouseEnter={hoverAnchor}
      onMouseMove={trackPointer}
      onMouseLeave={event => scheduleClose(event.relatedTarget)}
      onKeyDownCapture={event => {
        if (!hasPopoverContent || showHistory || event.key !== 'F2') return;
        event.preventDefault();
        window.clearTimeout(timer.current);
        if (event.shiftKey) {
          openHistory();
        } else if (visible) {
          popoverRef.current?.querySelector<HTMLElement>('textarea, button')?.focus();
        } else {
          focusEditor.current = true;
          openPopover();
        }
      }}
    >
      {children(showReasonEditor)}
      {visible && createPortal(
        <div
          ref={popoverRef}
          onMouseEnter={() => window.clearTimeout(timer.current)}
          onMouseLeave={event => {
            if (!event.buttons && !popoverRef.current?.contains(document.activeElement)) {
              scheduleClose(event.relatedTarget);
            }
          }}
          onBlur={event => {
            if (!event.currentTarget.matches(':hover') && !anchorRef.current?.matches(':hover')) {
              scheduleClose(event.relatedTarget);
            }
          }}
          className="fixed z-[100] flex min-h-20 min-w-32 resize flex-col overflow-hidden rounded-md border border-amber-200 bg-amber-50 text-left text-xs text-amber-950 shadow-lg"
          style={placement}
        >
          {canEditReason ? (
            <textarea
              aria-label="점수 수정 사유 (선택)"
              className="min-h-16 flex-1 resize-none overscroll-contain bg-white p-3 leading-relaxed text-gray-900 outline-blue-500"
              value={reason}
              onChange={event => onManualReasonChange(event.target.value)}
              placeholder="점수 수정 사유 (선택)"
            />
          ) : (
            <p className="min-h-0 flex-1 overflow-auto overscroll-contain whitespace-pre-wrap break-words p-3 leading-relaxed">
              {reason || '현재 사유 없음'}
            </p>
          )}
          <footer className="shrink-0 border-t border-amber-200 px-4 py-1.5 text-right">
            <button type="button" className="rounded text-amber-800 underline underline-offset-2 hover:text-amber-950" onClick={openHistory}>
              이력
            </button>
          </footer>
        </div>,
        document.body,
      )}
      {showHistory && <ScoreHistoryDialog history={history} onClose={() => setShowHistory(false)} />}
    </div>
  );
}
