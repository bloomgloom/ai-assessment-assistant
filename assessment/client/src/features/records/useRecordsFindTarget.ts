import { useLayoutEffect, useState, type RefObject } from 'react';
import type { RecordsFindTarget } from './recordsFind';

export const findTargetClass = 'focus:outline focus:outline-2 focus:-outline-offset-2 focus:outline-blue-600';

export function useRecordsFindTarget(
  tableRef: RefObject<HTMLTableElement>,
  tableScrollRef: RefObject<HTMLDivElement>,
  frozenWidth: number,
) {
  const [findTarget, setFindTarget] = useState<RecordsFindTarget | null>(null);

  useLayoutEffect(() => {
    const table = tableRef.current;
    const scroll = tableScrollRef.current;
    if (!findTarget) return;
    setFindTarget(null);
    if (!table || !scroll) return;

    const row = table.querySelector<HTMLTableRowElement>(`[data-find-student="${findTarget.studentId}"]`);
    const field = findTarget.field;
    const cell = field && Array.from(row?.cells ?? []).find(item => item.dataset.findField === field.key);
    const target = cell || row;
    if (!target) return;

    const viewport = scroll.getBoundingClientRect();
    const bounds = target.getBoundingClientRect();
    const headerHeight = table.tHead?.offsetHeight ?? 0;
    const visibleHeight = Math.max(0, scroll.clientHeight - headerHeight);
    const verticalOffset = bounds.top - viewport.top - headerHeight - Math.max(0, (visibleHeight - bounds.height) / 2);
    const visibleWidth = Math.max(0, scroll.clientWidth - frozenWidth);
    const horizontalOffset = cell
      ? bounds.left - viewport.left - frozenWidth - Math.max(0, (visibleWidth - bounds.width) / 2)
      : 0;

    scroll.scrollBy({ top: verticalOffset, left: horizontalOffset });
    target.focus({ preventScroll: true });
  }, [findTarget, frozenWidth, tableRef, tableScrollRef]);

  return setFindTarget;
}
