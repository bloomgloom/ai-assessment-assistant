import { ChangeEvent, ReactNode, RefObject, useRef, useState } from 'react';
import { ChevronRight, Download, Link2, ListChecks, Loader2, MoreHorizontal, RefreshCw, Save, Search, Trash2, Upload } from 'lucide-react';
import { acceptToFilters, filesToInputChangeEvent, hasDesktopFileDialogs, openFiles } from '../../lib/desktopFiles';
import { evaluationBackupFolder } from '../../lib/evaluationBackupFolder';
import { Tooltip } from './Tooltip';
import { HeaderActionMenu } from './HeaderViewControls';
import type { ToolbarItem } from './ToolbarOverflow';
import { pageShortcutKeys } from '../../hooks/usePageShortcuts';

const actionPresentation = {
  link: { icon: Link2, title: '연결' },
  refresh: { icon: RefreshCw, title: '새로고침' },
  find: { icon: Search, title: '찾기' },
  upload: { icon: Upload, title: '업로드' },
  execute: { icon: null, title: undefined },
  result: { icon: ListChecks, title: '결과' },
  save: { icon: Save, title: '저장' },
  delete: { icon: Trash2, title: '삭제' },
  download: { icon: Download, title: '다운로드' },
  backup: { icon: Download, title: '백업' },
  restore: { icon: Upload, title: '복원' },
};

type PageHeaderActionKind = keyof typeof actionPresentation;
const actionOrder = Object.keys(actionPresentation);

interface PageHeaderActionBase {
  kind: PageHeaderActionKind;
  key: string;
  label?: ReactNode;
  loading?: boolean;
  loadingLabel?: ReactNode;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
}

export interface PageHeaderButtonAction extends PageHeaderActionBase {
  type?: 'button';
  onClick: () => void;
}

export interface PageHeaderFileAction extends PageHeaderActionBase {
  type: 'file';
  inputRef?: RefObject<HTMLInputElement>;
  accept?: string;
  multiple?: boolean;
  allowBackupFolder?: boolean;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
}

export interface PageHeaderCustomAction extends PageHeaderActionBase {
  type: 'custom';
  render: () => ReactNode;
}

export type PageHeaderAction = PageHeaderButtonAction | PageHeaderFileAction | PageHeaderCustomAction;

function headerActionIcon(kind: PageHeaderActionKind) {
  const Icon = actionPresentation[kind].icon;
  return Icon && <Icon size={18} strokeWidth={1.75} aria-hidden="true" />;
}

function actionContent(action: PageHeaderAction) {
  if (action.loading) {
    return (
      <>
        <Loader2 size={18} strokeWidth={1.75} className="animate-spin" aria-hidden="true" />
        {action.loadingLabel || action.label}
      </>
    );
  }

  return (
    <>
      {headerActionIcon(action.kind)}
      {action.label}
    </>
  );
}

function LocalFileAction({ action, className, label, disabled, menu, content, closeParent }: {
  action: PageHeaderFileAction;
  className: string;
  label?: string;
  disabled?: boolean;
  menu: boolean;
  content: ReactNode;
  closeParent?: () => void;
}) {
  const localInputRef = useRef<HTMLInputElement>(null);
  const inputRef = action.inputRef ?? localInputRef;
  return <>
    <button type="button" className={className} aria-label={label} role={menu ? 'menuitem' : undefined} data-action-kind={action.kind}
      disabled={disabled} onClick={() => inputRef.current?.click()}>{content}</button>
    <input ref={inputRef} type="file" accept={action.accept} multiple={action.multiple}
      className="hidden" disabled={disabled} onChange={event => {
        action.onChange(event);
        closeParent?.();
      }} />
  </>;
}

function BackupRestoreMenu({ action, closeParent }: { action: PageHeaderFileAction; closeParent: () => void }) {
  const [open, setOpen] = useState(false);
  const [packing, setPacking] = useState(false);
  const localFileInput = useRef<HTMLInputElement>(null);
  const fileInput = action.inputRef ?? localFileInput;
  const folderInput = useRef<HTMLInputElement>(null);
  const disabled = action.disabled || action.loading || packing;
  const title = action.title ?? '복원';
  const chooseFile = async () => {
    setOpen(false);
    if (!hasDesktopFileDialogs()) {
      fileInput.current?.click();
      return;
    }
    const files = await openFiles({ filters: acceptToFilters(action.accept) });
    if (files?.length) {
      closeParent();
      action.onChange(filesToInputChangeEvent(files) as unknown as ChangeEvent<HTMLInputElement>);
    }
  };
  const chooseFolder = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!files.length) return;
    setPacking(true);
    try {
      const zip = await evaluationBackupFolder(files);
      closeParent();
      action.onChange(filesToInputChangeEvent([zip]) as unknown as ChangeEvent<HTMLInputElement>);
    } catch (error) {
      alert(error instanceof Error ? error.message : '백업 폴더를 읽지 못했습니다.');
    } finally {
      setPacking(false);
    }
  };
  return (
    <div className="header-overlay-anchor toolbar-submenu relative" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        event.stopPropagation();
        setOpen(false);
      }
    }}>
      <button type="button" className="toolbar-menu-item" disabled={disabled} data-action-kind={action.kind}
        aria-label={action.ariaLabel ?? title} aria-haspopup="menu" role="menuitem" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        {actionContent({ ...action, loading: action.loading || packing })}{title}
        <ChevronRight size={15} className="ml-auto shrink-0" aria-hidden="true" />
      </button>
      {open && <div role="menu" aria-label={title} className="header-overlay toolbar-submenu-panel absolute right-0 top-full z-50 mt-1 flex min-w-max flex-col rounded-md border border-gray-200 bg-white py-1 shadow-lg">
        <button type="button" className="px-4 py-2 text-left text-xs hover:bg-gray-50" onClick={() => void chooseFile()}>
          {action.accept?.includes('.xlsx') ? 'XLSX 또는 ZIP 파일' : 'ZIP 파일'}
        </button>
        <button type="button" className="px-4 py-2 text-left text-xs hover:bg-gray-50" onClick={() => {
          setOpen(false);
          folderInput.current?.click();
        }}>백업 폴더</button>
      </div>}
      <input ref={fileInput} type="file" accept={action.accept} className="hidden" onChange={event => {
        closeParent();
        action.onChange(event);
      }} />
      <input ref={folderInput} type="file" {...{ webkitdirectory: '' }} multiple className="hidden" onChange={chooseFolder} />
    </div>
  );
}

export function renderPageHeaderActions(actions: PageHeaderAction[]): ToolbarItem[] {
  const useDesktopDialogs = hasDesktopFileDialogs();
  const sorted = [...actions].sort((a, b) => actionOrder.indexOf(a.kind) - actionOrder.indexOf(b.kind));
  const inMoreMenu = (action: PageHeaderAction) =>
    action.kind === 'find' || action.kind === 'backup' || action.kind === 'restore';
  const moreActions = sorted.filter(inMoreMenu);
  const otherActions = sorted.filter(action => !inMoreMenu(action));

  const renderAction = (action: PageHeaderAction, inOverflow = false, closeMenu?: () => void) => {
    if (action.type === 'custom') {
      return <div key={action.key}>{action.render()}</div>;
    }

    const title = action.title ?? actionPresentation[action.kind].title;
    const ariaLabel = action.ariaLabel ?? title;
    const menu = inOverflow || Boolean(closeMenu);
    const className = menu ? 'toolbar-menu-item' : `toolbar-action ${action.label || action.loadingLabel ? 'toolbar-action-labelled' : ''}`;
    const content = menu
      ? <>{actionContent({ ...action, label: undefined, loadingLabel: undefined })}<span>{title ?? ariaLabel}</span></>
      : actionContent(action);
    const disabled = action.disabled || action.loading;
    const withTooltip = (control: ReactNode) => menu ? control
      : <Tooltip key={action.key} content={title} align="end">{control}</Tooltip>;

    if (action.type === 'file') {
      if (action.allowBackupFolder && closeMenu) {
        return <BackupRestoreMenu key={action.key} action={action} closeParent={closeMenu} />;
      }
      if (useDesktopDialogs) {
        return withTooltip(
          <button key={action.key} type="button" className={className} role={menu ? 'menuitem' : undefined}
            data-action-kind={action.kind} data-dismiss-toolbar-menu={inOverflow || undefined}
            onClick={async () => {
              closeMenu?.();
              const files = await openFiles({
                multiple: action.multiple,
                filters: acceptToFilters(action.accept),
              });
              if (files?.length) action.onChange(filesToInputChangeEvent(files) as unknown as ChangeEvent<HTMLInputElement>);
            }}
            disabled={disabled} aria-label={ariaLabel}>
            {content}
          </button>
        );
      }

      return withTooltip(<LocalFileAction key={action.key} action={action} className={className}
        label={ariaLabel} menu={menu} disabled={disabled} content={content} closeParent={closeMenu} />);
    }

    return withTooltip(
      <button key={action.key} type="button" className={className} data-action-kind={action.kind}
        role={menu ? 'menuitem' : undefined} disabled={disabled} aria-label={ariaLabel}
        aria-keyshortcuts={action.kind === 'find' || action.kind === 'save' || action.kind === 'refresh' ? pageShortcutKeys[action.kind] : undefined}
        data-dismiss-toolbar-menu={inOverflow || undefined}
        onClick={() => { closeMenu?.(); action.onClick(); }}>
        {content}
      </button>
    );
  };

  const items: ToolbarItem[] = otherActions.map(action => ({
    key: action.key,
    control: renderAction(action),
    menu: renderAction(action, true),
    measure: <span className={`toolbar-action ${action.label || action.loadingLabel ? 'toolbar-action-labelled' : ''}`}>
      {action.type === 'custom' ? null : actionContent(action)}
    </span>,
  }));
  if (moreActions.length > 0) {
    const label = moreActions.some(action => action.kind === 'find') ? '더 보기' : '백업 및 복원';
    const menu = <HeaderActionMenu label={label} hideTooltip icon={<MoreHorizontal size={19} aria-hidden="true" />}>
      {close => moreActions.map(action => renderAction(action, false, close))}
    </HeaderActionMenu>;
    items.push({ key: 'backup-menu', control: menu, menu, measure: <span className="toolbar-action" /> });
  }
  return items;
}
