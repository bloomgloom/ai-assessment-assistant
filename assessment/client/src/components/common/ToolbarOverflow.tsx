import { isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronsRight } from 'lucide-react';
import { Tooltip } from './Tooltip';

interface ToolbarOverflowProps {
  controls: ReactNode[];
  heading?: ReactNode;
  actionsStart?: number;
  trailingControl?: ReactNode;
  className: string;
}

export function ToolbarOverflow({ controls, heading, actionsStart, trailingControl, className }: ToolbarOverflowProps) {
  const hasHeading = Boolean(heading);
  const controlKeys = JSON.stringify(controls.map(control => isValidElement(control) ? control.key : control));
  const [visibleCount, setVisibleCount] = useState(0);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const headerRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const overflowButtonRef = useRef<HTMLButtonElement>(null);
  const overflowPanelRef = useRef<HTMLDivElement>(null);
  const trailingRef = useRef<HTMLDivElement>(null);
  const overflowId = useId();
  const hasOverflow = visibleCount < controls.length;
  const hasTrailing = Boolean(trailingControl);

  useLayoutEffect(() => {
    const header = headerRef.current!;
    const row = rowRef.current!;
    const overflowButton = overflowButtonRef.current!;
    const items = Array.from(header.querySelectorAll<HTMLElement>('[data-header-control]'));
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
      const reservedTail = trailingRef.current ? trailingRef.current.offsetWidth + gap : 0;
      const space = row.clientWidth - reservedTail - (hasHeading ? 96 + gap : 0);
      const widths = items.map(item => item.getBoundingClientRect().width);
      const fullWidth = widths.reduce((sum, width, index) => sum + width + (index ? gap : 0), 0);
      if (fullWidth <= space) {
        setVisibleCount(items.length);
        return;
      }
      let remaining = space - overflowButton.offsetWidth;
      const firstOverflow = widths.findIndex(width => {
        remaining -= width + gap;
        return remaining < 0;
      });
      setVisibleCount(firstOverflow === -1 ? items.length : firstOverflow);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    if (trailingRef.current) observer.observe(trailingRef.current);
    items.forEach(item => observer.observe(item));
    return () => observer.disconnect();
  }, [controlKeys, hasHeading, hasTrailing, visibleCount]);

  useLayoutEffect(() => {
    overflowPanelRef.current!.inert = !overflowOpen || !hasOverflow;
  }, [hasOverflow, overflowOpen]);

  useEffect(() => {
    if (!hasOverflow) setOverflowOpen(false);
    if (!overflowOpen || !hasOverflow) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !overflowButtonRef.current?.contains(event.target) && !overflowPanelRef.current?.contains(event.target)) {
        setOverflowOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [hasOverflow, overflowOpen]);

  const renderControl = (control: ReactNode, index: number, alignActions = false) => (
    <div
      key={isValidElement(control) ? control.key : index}
      data-header-control
      className={`w-max shrink-0 whitespace-nowrap ${alignActions ? 'ml-auto' : ''}`}
    >
      {control}
    </div>
  );

  return (
    <div ref={headerRef} className={`page-header min-w-0 shrink-0 ${className}`} onKeyDown={event => {
      if (event.key === 'Escape' && overflowOpen) {
        event.stopPropagation();
        setOverflowOpen(false);
        overflowButtonRef.current?.focus();
      }
    }}>
      <div ref={rowRef} className="toolbar-row relative flex min-h-9 min-w-0 items-center gap-2">
        {heading}
        {controls.slice(0, visibleCount).map((control, index) => renderControl(control, index, index === actionsStart))}
        <Tooltip content="숨겨진 도구" align="end" className={`shrink-0 ${actionsStart === undefined || visibleCount <= actionsStart ? 'ml-auto' : ''} ${hasOverflow ? '' : 'invisible !absolute right-0'}`}>
          <button
            ref={overflowButtonRef}
            type="button"
            className="page-header-overflow-trigger toolbar-action"
            aria-label="숨겨진 도구"
            aria-controls={overflowId}
            aria-expanded={overflowOpen && hasOverflow}
            onClick={() => setOverflowOpen(open => !open)}
          >
            <ChevronsRight size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </Tooltip>
        {trailingControl && <div ref={trailingRef} className={`shrink-0 ${!hasOverflow && visibleCount <= (actionsStart ?? 0) ? 'ml-auto' : ''}`}>{trailingControl}</div>}
      </div>
      <div
        ref={overflowPanelRef}
        id={overflowId}
        role="group"
        aria-label="숨겨진 도구 모음"
        className={`page-header-overflow-panel z-40 flex w-max max-w-[min(20rem,calc(100vw-2rem))] flex-wrap items-center gap-2 rounded-lg border border-gray-200 bg-white p-2 shadow-lg ${overflowOpen && hasOverflow ? '' : 'invisible pointer-events-none'}`}
      >
        {controls.slice(visibleCount).map((control, index) => renderControl(control, visibleCount + index))}
      </div>
    </div>
  );
}
