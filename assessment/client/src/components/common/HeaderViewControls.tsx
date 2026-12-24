import { ReactNode, SelectHTMLAttributes, useContext, useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronRight, Loader2, Pencil, RefreshCw, RotateCw, Sparkle, Upload } from 'lucide-react';
import { hasDesktopFileDialogs, openDirectory, openFiles } from '../../lib/desktopFiles';
import { Tooltip } from './Tooltip';
import { ToolbarMenuContext } from './ToolbarOverflow';

export interface HeaderViewOption<T extends string> {
  value: T;
  label: ReactNode;
  active: boolean;
  enabled?: boolean;
}

export function HeaderViewToggleGroup<T extends string>({ options, onToggle }: { options: HeaderViewOption<T>[]; onToggle: (value: T) => void }) {
  return <div className="flex h-8 shrink-0 items-center gap-1 rounded border border-gray-200 bg-gray-100 p-1">
    {options.map(option => <button key={option.value} type="button" aria-pressed={option.active} className={`whitespace-nowrap rounded px-3 py-0.5 text-xs font-medium transition-colors ${option.enabled === false ? 'cursor-not-allowed text-gray-400 opacity-40' : option.active ? 'bg-white text-blue-600 shadow' : 'text-gray-500 hover:text-gray-700'}`} disabled={option.enabled === false} onClick={() => onToggle(option.value)}>{option.label}</button>)}
  </div>;
}

export function HeaderFilterSelect(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`input h-8 w-[15rem] min-w-0 shrink bg-gray-50 px-2 py-0 text-xs font-medium text-gray-700 ${props.className || ''}`.trim()} />;
}

const ALL_COLUMN_GROUPS = 'all';

export function filterColumnGroups<T>(groups: T[], value: string, getKey: (group: T) => string): T[] {
  return value === ALL_COLUMN_GROUPS ? groups : groups.filter(group => getKey(group) === value);
}

type HeaderColumnFilterProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'> & {
  value: string;
  onChange: (value: string) => void;
  allLabel: string;
};

export function HeaderColumnFilter({ allLabel, onChange, children, ...props }: HeaderColumnFilterProps) {
  return <HeaderFilterSelect {...props} onChange={event => onChange(event.target.value)}>
    <option value={ALL_COLUMN_GROUPS}>{allLabel}</option>
    {children}
  </HeaderFilterSelect>;
}

export function HeaderActionMenu({ label, icon, disabled, submenu, hideTooltip, children }: {
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  submenu?: boolean;
  hideTooltip?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const menuRootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const dismissToolbar = useContext(ToolbarMenuContext);
  const nested = Boolean(submenu || dismissToolbar);

  useEffect(() => {
    if (!open) return;
    const dismissOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismissOnOutsideClick);
    return () => document.removeEventListener('pointerdown', dismissOnOutsideClick);
  }, [open]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  const select = () => {
    close();
    dismissToolbar?.();
  };

  return (
    <div ref={menuRootRef} className={`header-overlay-anchor relative ${nested ? 'toolbar-submenu' : 'h-9'}`}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (open && event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
      }}
    >
      <Tooltip content={nested || hideTooltip ? undefined : label} align="end"
        className={`${nested ? 'w-full' : ''} ${open ? '[&>[role=tooltip]]:hidden' : ''}`}>
        <button ref={triggerRef} type="button" className={nested ? 'toolbar-menu-item' : 'toolbar-action'} disabled={disabled}
          role={nested ? 'menuitem' : undefined}
          aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
          onClick={() => setOpen(value => !value)}
        >
          {icon}
          {nested && <><span className="min-w-0 flex-1">{label}</span><ChevronRight className="ml-auto shrink-0" size={15} aria-hidden="true" /></>}
        </button>
      </Tooltip>
      {open && (
        <div id={menuId} role="menu" aria-label={label}
          className="header-overlay absolute right-0 top-full z-50 mt-1.5 flex w-max flex-col gap-0.5 rounded-xl border border-gray-200 bg-white p-1.5 shadow-lg"
        >
          {children(select)}
        </div>
      )}
    </div>
  );
}

const menuItemClass = 'w-full min-w-24 whitespace-nowrap rounded-md px-3 py-2 text-left text-sm text-gray-800 enabled:hover:bg-gray-100 focus-visible:bg-gray-100 focus-visible:outline-none disabled:text-gray-400';

export function ExecutionModeMenu({ label, onImmediate, onBatch, disabled, batchDisabled = false, immediateTitle, batchTitle, proofreading }: {
  label: string;
  onImmediate: () => void;
  onBatch: () => void;
  disabled?: boolean;
  batchDisabled?: boolean;
  immediateTitle?: string;
  batchTitle?: string;
  proofreading?: boolean;
}) {
  const Icon = proofreading ? Check : Pencil;
  return (
    <HeaderActionMenu label={label} disabled={disabled} icon={(
      <span className="relative inline-flex h-5 w-5 items-end justify-start" aria-hidden="true">
        <Icon size={16} strokeWidth={1.75} />
        <Sparkle size={9} strokeWidth={1.25} fill="currentColor" className="absolute -right-0.5 -top-0.5" />
      </span>
    )}>
      {close => (
        <>
          <button type="button" className={`${menuItemClass} flex items-center gap-2`} disabled={disabled} role="menuitem" aria-description={immediateTitle} onClick={() => { close(); onImmediate(); }}><RefreshCw size={15} aria-hidden="true" />즉시</button>
          <Tooltip content={batchDisabled ? batchTitle : undefined} align="end">
            <button type="button" className={`${menuItemClass} flex items-center gap-2`} disabled={disabled || batchDisabled} role="menuitem" aria-description={batchTitle} onClick={() => { close(); onBatch(); }}><RotateCw size={15} aria-hidden="true" />배치</button>
          </Tooltip>
        </>
      )}
    </HeaderActionMenu>
  );
}

export function HeaderImportMenu({ onZip, onFolder, disabled, loading }: {
  onZip: (file: File) => void | Promise<void>;
  onFolder: (folderPath: string) => void | Promise<void>;
  disabled?: boolean;
  loading?: boolean;
}) {
  const zipInputRef = useRef<HTMLInputElement>(null);
  const chooseZip = async () => {
    if (hasDesktopFileDialogs()) {
      const files = await openFiles({ filters: [{ name: 'ZIP 파일', extensions: ['zip'] }] });
      if (files?.[0]) await onZip(files[0]);
      return;
    }
    zipInputRef.current?.click();
  };
  const chooseFolder = async () => {
    const folderPath = await openDirectory();
    if (folderPath === null) {
      alert('폴더 업로드는 데스크톱 앱에서 사용할 수 있습니다.');
      return;
    }
    if (folderPath) await onFolder(folderPath);
  };

  return (
    <>
      <HeaderActionMenu
        label="산출물 업로드"
        icon={loading ? <Loader2 size={18} strokeWidth={1.75} className="animate-spin" aria-hidden="true" />
          : <Upload size={18} strokeWidth={1.75} aria-hidden="true" />}
        disabled={disabled || loading}
      >
        {close => (
          <>
            <button type="button" className={menuItemClass} disabled={disabled || loading} role="menuitem" onClick={() => { close(); void chooseZip(); }}>.zip</button>
            <button type="button" className={menuItemClass} disabled={disabled || loading} role="menuitem" onClick={() => { close(); void chooseFolder(); }}>폴더</button>
          </>
        )}
      </HeaderActionMenu>
      <input ref={zipInputRef} type="file" accept=".zip" className="hidden" onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void onZip(file);
      }} />
    </>
  );
}
