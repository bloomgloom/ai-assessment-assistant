import { useEffect, useRef, useState } from 'react';

interface ResizableTableOptions {
  storageKey: string;
  defaultRowHeight: number;
  minRowHeight?: number;
  rowHeightOffset?: number;
  getMinColumnWidth?: (key: string) => number;
}

type TableSizes = Record<string, number>;

function readSizes(key: string): TableSizes {
  try {
    const sizes: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!sizes || typeof sizes !== 'object' || Array.isArray(sizes)) return {};
    return Object.fromEntries(Object.entries(sizes).filter(([, size]) => (
      typeof size === 'number' && Number.isFinite(size) && size > 0
    )));
  } catch {
    return {};
  }
}

function useStoredSizes(key: string) {
  const [sizes, setSizes] = useState(() => readSizes(key));
  const update = (item: string, size: number) => setSizes(current => ({ ...current, [item]: size }));
  const save = (item: string, size: number) => {
    try {
      localStorage.setItem(key, JSON.stringify({ ...readSizes(key), [item]: size }));
    } catch {
      // Sizing still works for the current session when storage is unavailable.
    }
  };
  return { sizes, update, save };
}

export function useResizableTable<RowKey extends string | number>({
  storageKey,
  defaultRowHeight,
  minRowHeight = defaultRowHeight,
  rowHeightOffset,
  getMinColumnWidth = key => key.startsWith('_') ? 24 : 30,
}: ResizableTableOptions) {
  const tableRef = useRef<HTMLTableElement>(null);
  const columns = useStoredSizes(`table-sizes:${storageKey}:columns`);
  const rows = useStoredSizes(`table-sizes:${storageKey}:rows`);
  const { sizes: columnWidths } = columns;
  const { sizes: rowHeights } = rows;
  const finishResize = useRef<(() => void) | null>(null);

  useEffect(() => () => finishResize.current?.(), []);

  const columnWidth = (key: string, defaultWidth: number) => columnWidths[key] ?? defaultWidth;
  const rowHeight = (key: RowKey) => rowHeights[String(key)] ?? defaultRowHeight;

  const startResize = (
    event: React.MouseEvent,
    axis: 'clientX' | 'clientY',
    key: string,
    initialSize: number,
    minimumSize: number,
    target: ReturnType<typeof useStoredSizes>,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    finishResize.current?.();
    const start = event[axis];
    let size: number | undefined;
    const onMove = (moveEvent: MouseEvent) => {
      size = Math.max(minimumSize, initialSize + moveEvent[axis] - start);
      target.update(key, size);
    };
    const finish = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', finish);
      window.removeEventListener('blur', finish);
      finishResize.current = null;
      if (size !== undefined && size !== (target.sizes[key] ?? initialSize)) target.save(key, size);
    };
    finishResize.current = finish;
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', finish);
    window.addEventListener('blur', finish);
  };

  const handleColumnResizeStart = (event: React.MouseEvent, key: string, defaultWidth: number) => {
    startResize(event, 'clientX', key, columnWidth(key, defaultWidth), getMinColumnWidth(key), columns);
  };

  const handleRowResizeStart = (event: React.MouseEvent, key: RowKey, initialHeight = defaultRowHeight, minimumHeight = minRowHeight) => {
    const rowKey = String(key);
    startResize(event, 'clientY', rowKey, rowHeights[rowKey] ?? initialHeight, minimumHeight, rows);
  };

  const handleRowAutoFit = (event: React.MouseEvent, key: RowKey) => {
    event.preventDefault();
    event.stopPropagation();
    const cell = event.currentTarget.closest('td');
    const field = cell?.querySelector<HTMLTextAreaElement>('textarea');
    if (!field) return;
    const previousHeight = field.style.height;
    field.style.height = 'auto';
    const borderHeight = field.offsetHeight - field.clientHeight;
    const fittedHeight = Math.max(minRowHeight, field.scrollHeight + borderHeight);
    field.style.height = previousHeight;
    rows.update(String(key), fittedHeight);
    rows.save(String(key), fittedHeight);
  };

  const renderColumnResizeHandle = (key: string, defaultWidth: number) => (
    <div
      className="records-table-column-resize-handle absolute bottom-0 right-0 top-0 z-10 cursor-col-resize bg-transparent"
      onMouseDown={event => handleColumnResizeStart(event, key, defaultWidth)}
      title="드래그하여 열 너비 조절"
    />
  );

  const renderRowResizeHandle = (key: RowKey) => (
    <div
      className="records-table-row-resize-handle absolute inset-x-0 bottom-0 z-10 cursor-row-resize bg-transparent"
      onMouseDown={event => {
        const row = event.currentTarget.closest('tr');
        if (rowHeightOffset === undefined || !row) {
          handleRowResizeStart(event, key);
          return;
        }
        const visibleHeight = row.getBoundingClientRect().height - rowHeightOffset;
        startResize(event, 'clientY', String(key), visibleHeight, minRowHeight, rows);
      }}
      onDoubleClick={event => handleRowAutoFit(event, key)}
    />
  );

  const renderCellResizeHandles = (rowKey: RowKey, columnKey: string, defaultWidth: number) => (
    <>
      {renderColumnResizeHandle(columnKey, defaultWidth)}
      {renderRowResizeHandle(rowKey)}
    </>
  );

  const handleKeyNavigation = (event: React.KeyboardEvent, rowIndex: number, columnIndex: number) => {
    if (event.key !== 'Tab' && event.key !== 'Enter') return;
    const cells = Array.from(
      tableRef.current?.querySelectorAll<HTMLElement>('[data-row][data-col]:not(:disabled, [tabindex="-1"])') ?? []
    ).sort((a, b) => {
      const rowDifference = Number(a.dataset.row ?? 0) - Number(b.dataset.row ?? 0);
      return rowDifference || Number(a.dataset.col ?? 0) - Number(b.dataset.col ?? 0);
    });
    if (!cells.length) return;
    let next: HTMLElement | undefined;
    if (event.key === 'Tab') {
      const currentIndex = cells.findIndex(cell => Number(cell.dataset.row) === rowIndex && Number(cell.dataset.col) === columnIndex);
      if (currentIndex < 0) return;
      next = cells[currentIndex + (event.shiftKey ? -1 : 1)];
    } else {
      const sameColumn = cells.filter(cell => Number(cell.dataset.col) === columnIndex);
      next = event.shiftKey
        ? sameColumn.reverse().find(cell => Number(cell.dataset.row) < rowIndex)
        : sameColumn.find(cell => Number(cell.dataset.row) > rowIndex);
    }
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  return {
    tableRef,
    columnWidths,
    rowHeights,
    columnWidth,
    rowHeight,
    handleColumnResizeStart,
    handleRowResizeStart,
    handleRowAutoFit,
    renderColumnResizeHandle,
    renderRowResizeHandle,
    renderCellResizeHandles,
    handleKeyNavigation,
  };
}
