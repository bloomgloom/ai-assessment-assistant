import { Children, createContext, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronsRight } from 'lucide-react';
import { Tooltip } from './Tooltip';

export interface ToolbarItem {
  key: string;
  control: ReactNode;
  menu: ReactNode;
  measure: ReactNode;
}

interface ToolbarOverflowProps {
  items?: ToolbarItem[];
  controls?: ReactNode[];
  pinned?: ReactNode[];
  heading?: ReactNode;
  leadingControl?: ReactNode;
  alignEnd?: boolean;
  className: string;
}

export const ToolbarMenuContext = createContext<(() => void) | null>(null);

export function ToolbarOverflow({ items, controls, pinned, heading, leadingControl, alignEnd, className }: ToolbarOverflowProps) {
  const entries = items ?? Children.toArray(controls).map((control, index) => ({
    key: isValidElement(control) ? String(control.key ?? index) : String(index),
    control, menu: control, measure: control,
  }));
  const [visibleCount, setVisibleCount] = useState(0);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const overflowButtonRef = useRef<HTMLButtonElement>(null);
  const overflowPanelRef = useRef<HTMLDivElement>(null);
  const overflowId = useId();
  const hasOverflow = visibleCount < entries.length;
  const hasPinned = Boolean(leadingControl || pinned?.length);
  const hasHeading = Boolean(heading);
  const keys = JSON.stringify(entries.map(item => item.key));

  useLayoutEffect(() => {
    const row = rowRef.current!;
    const measurement = measureRef.current!;
    const overflowButton = overflowButtonRef.current!;
    const controls = Array.from(measurement.children);
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
      const fixedWidth = pinnedRef.current?.getBoundingClientRect().width ?? 0;
      const available = row.clientWidth - fixedWidth - (fixedWidth ? gap : 0);
      const widths = controls.map(item => item.getBoundingClientRect().width);
      const listWidth = widths.reduce((total, width, index) => total + width + (index ? gap : 0), 0);
      const headingWidth = hasHeading ? 96 + gap : 0;
      if (listWidth + headingWidth <= available || (widths.length === 1 && listWidth + gap <= available)) {
        setVisibleCount(widths.length);
        return;
      }
      let remaining = available - overflowButton.offsetWidth - headingWidth;
      const firstHidden = widths.findIndex(width => {
        remaining -= width + gap;
        return remaining < 0;
      });
      setVisibleCount(firstHidden === -1 ? widths.length : firstHidden);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(measurement);
    if (pinnedRef.current) observer.observe(pinnedRef.current);
    controls.forEach(item => observer.observe(item));
    return () => observer.disconnect();
  }, [keys, hasPinned, hasHeading]);

  useLayoutEffect(() => {
    overflowPanelRef.current!.inert = !overflowOpen || !hasOverflow;
  }, [overflowOpen, hasOverflow]);

  const dismiss = () => {
    if (overflowPanelRef.current?.contains(document.activeElement)) overflowButtonRef.current?.focus();
    setOverflowOpen(false);
  };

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

  return (
    <div className={`page-header min-w-0 shrink-0 ${className}`} onKeyDown={event => {
      if (event.key === 'Escape' && overflowOpen) {
        event.stopPropagation();
        dismiss();
      }
    }}>
      <div ref={rowRef} className="toolbar-row relative flex min-h-9 min-w-0 items-center gap-2">
        {hasPinned && <div ref={pinnedRef} className="toolbar-pinned-controls flex shrink-0 items-center gap-2">
          {leadingControl}
          <div className="flex items-center gap-2 empty:hidden">
            {Children.map(pinned, control => <div data-header-control className="shrink-0">{control}</div>)}
          </div>
        </div>}
        {heading}
        {entries.slice(0, visibleCount).map((item, index) => (
          <div key={item.key} data-header-control className={`w-max shrink-0 whitespace-nowrap ${alignEnd && index === 0 ? 'ml-auto' : ''}`}>{item.control}</div>
        ))}
        <Tooltip content="숨겨진 도구" align="end"
          className={`shrink-0 ${(!alignEnd || visibleCount === 0) ? 'ml-auto' : ''} ${hasOverflow ? '' : 'invisible !absolute right-0'}`}>
          <button ref={overflowButtonRef} type="button" className="page-header-overflow-trigger toolbar-action"
            aria-label="숨겨진 도구" aria-controls={overflowId} aria-haspopup={items ? 'menu' : undefined} aria-expanded={overflowOpen && hasOverflow}
            onClick={() => setOverflowOpen(open => !open)}>
            <ChevronsRight size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </Tooltip>
        <div ref={measureRef} aria-hidden="true" className="toolbar-measurement invisible absolute flex w-max gap-2">
          {entries.map(item => <div key={item.key} className="w-max shrink-0 whitespace-nowrap">{item.measure}</div>)}
        </div>
      </div>
      <div ref={overflowPanelRef} id={overflowId} role={items ? 'menu' : 'group'} aria-label="숨겨진 도구 모음"
        className={`page-header-overflow-panel z-40 flex w-max max-w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-gray-200 bg-white p-1.5 shadow-lg ${items ? 'min-w-40 flex-col' : 'flex-wrap gap-2'} ${overflowOpen && hasOverflow ? '' : 'invisible pointer-events-none'}`}
        onClick={event => {
          if (event.target instanceof Element && event.target.closest('[data-dismiss-toolbar-menu]')) dismiss();
        }}
        onChange={event => {
          if (event.target instanceof HTMLInputElement && event.target.type === 'file') dismiss();
        }}>
        <ToolbarMenuContext.Provider value={items ? dismiss : null}>
          {entries.slice(visibleCount).map(item => <div key={item.key} role={items ? 'none' : undefined}>{item.menu}</div>)}
        </ToolbarMenuContext.Provider>
      </div>
    </div>
  );
}
