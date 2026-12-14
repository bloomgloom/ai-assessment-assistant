import { ChangeEvent, ReactNode, RefObject, useRef, useState } from 'react';
import { Download, Loader2, RefreshCw, Save, Trash2, Upload } from 'lucide-react';
import { acceptToFilters, filesToInputChangeEvent, hasDesktopFileDialogs, openFiles } from '../../lib/desktopFiles';
import { evaluationBackupFolder } from '../../lib/evaluationBackupFolder';
import { Tooltip } from './Tooltip';

const actionStyles = {
  upload: { icon: Upload, className: 'btn-secondary border-blue-300 text-blue-700 hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700', title: '업로드' },
  refresh: { icon: RefreshCw, className: 'btn-secondary', title: '새로고침' },
  execute: { icon: null, className: 'btn-rainbow', title: undefined },
  result: { icon: null, className: 'btn-secondary', title: undefined },
  save: { icon: Save, className: 'btn-primary', title: '저장' },
  delete: { icon: Trash2, className: 'btn-secondary border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700 hover:border-red-300', title: '삭제' },
  download: { icon: Download, className: 'btn-success', title: '다운로드' },
  backup: { icon: Download, className: 'btn-secondary', title: '백업' },
  restore: { icon: Upload, className: 'btn-secondary', title: '복원' },
};

type PageHeaderActionKind = keyof typeof actionStyles;
// Keep the styles in the left-to-right order of the toolbar.
const actionOrder = Object.keys(actionStyles);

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

export function headerActionClassName(kind: PageHeaderActionKind, hasLabel: boolean) {
  return `${actionStyles[kind].className} h-9 ${hasLabel ? 'px-4 text-sm' : 'p-2'}`;
}

export function headerActionIcon(kind: PageHeaderActionKind) {
  const Icon = actionStyles[kind].icon;
  return Icon && <Icon size={14} />;
}

function actionContent(action: PageHeaderAction) {
  if (action.loading) {
    return (
      <>
        <Loader2 size={14} className="animate-spin" />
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

function BackupRestoreMenu({ action }: { action: PageHeaderFileAction }) {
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
    if (files?.length) action.onChange(filesToInputChangeEvent(files) as unknown as ChangeEvent<HTMLInputElement>);
  };
  const chooseFolder = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!files.length) return;
    setPacking(true);
    try {
      const zip = await evaluationBackupFolder(files);
      action.onChange(filesToInputChangeEvent([zip]) as unknown as ChangeEvent<HTMLInputElement>);
    } catch (error) {
      alert(error instanceof Error ? error.message : '백업 폴더를 읽지 못했습니다.');
    } finally {
      setPacking(false);
    }
  };
  return (
    <div className="relative" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={event => {
      if (event.key === 'Escape') setOpen(false);
    }}>
      <Tooltip content={title} align="end">
        <button type="button" className={headerActionClassName(action.kind, false)} disabled={disabled}
          aria-label={action.ariaLabel ?? title} aria-expanded={open} onClick={() => setOpen(value => !value)}>
          {actionContent({ ...action, loading: action.loading || packing })}
        </button>
      </Tooltip>
      {open && <div className="absolute right-0 top-full z-50 mt-1 flex min-w-max flex-col rounded-md border border-gray-200 bg-white py-1 shadow-lg">
        <button type="button" className="px-4 py-2 text-left text-xs hover:bg-gray-50" onClick={() => void chooseFile()}>
          {action.accept?.includes('.xlsx') ? 'XLSX 또는 ZIP 파일' : 'ZIP 파일'}
        </button>
        <button type="button" className="px-4 py-2 text-left text-xs hover:bg-gray-50" onClick={() => {
          setOpen(false);
          folderInput.current?.click();
        }}>백업 폴더</button>
      </div>}
      <input ref={fileInput} type="file" accept={action.accept} className="hidden" onChange={action.onChange} />
      <input ref={folderInput} type="file" {...{ webkitdirectory: '' }} multiple className="hidden" onChange={chooseFolder} />
    </div>
  );
}

export function PageHeaderActions({ actions }: { actions: PageHeaderAction[] }) {
  const useDesktopDialogs = hasDesktopFileDialogs();
  const sorted = [...actions].sort((a, b) => actionOrder.indexOf(a.kind) - actionOrder.indexOf(b.kind));

  return (
    <div className="flex gap-2">
      {sorted.map(action => {
        if (action.type === 'custom') {
          return <div key={action.key}>{action.render()}</div>;
        }
        const title = action.title ?? actionStyles[action.kind].title;
        const ariaLabel = action.ariaLabel ?? title;
        const className = headerActionClassName(action.kind, Boolean(action.label || action.loadingLabel));

        if (action.type === 'file') {
          if (action.allowBackupFolder) return <BackupRestoreMenu key={action.key} action={action} />;
          if (useDesktopDialogs) {
            return (
              <Tooltip key={action.key} content={title} align="end">
                <button
                  type="button"
                  className={className}
                  onClick={async () => {
                    const files = await openFiles({
                      multiple: action.multiple,
                      filters: acceptToFilters(action.accept),
                    });
                    if (!files?.length) return;
                    action.onChange(filesToInputChangeEvent(files) as unknown as ChangeEvent<HTMLInputElement>);
                  }}
                  disabled={action.disabled || action.loading}
                  aria-label={ariaLabel}
                >
                  {actionContent(action)}
                </button>
              </Tooltip>
            );
          }

          return (
            <Tooltip key={action.key} content={title} align="end">
              <label
                className={`${className} cursor-pointer ${action.disabled || action.loading ? 'opacity-60' : ''}`}
                aria-label={ariaLabel}
              >
                {actionContent(action)}
                <input
                  ref={action.inputRef}
                  type="file"
                  accept={action.accept}
                  multiple={action.multiple}
                  className="hidden"
                  onChange={action.onChange}
                  disabled={action.disabled || action.loading}
                />
              </label>
            </Tooltip>
          );
        }

        return (
          <Tooltip key={action.key} content={title} align="end">
            <button
              type="button"
              className={className}
              onClick={action.onClick}
              disabled={action.disabled || action.loading}
              aria-label={ariaLabel}
            >
              {actionContent(action)}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
