import { type ReactNode } from 'react';
import { renderPageHeaderActions, type PageHeaderAction, type PageHeaderButtonAction } from './PageHeaderActions';
import { ToolbarOverflow } from './ToolbarOverflow';
import { AppSidebarToggle } from './AppSidebarToggle';
import { useRecordsUnsavedStore } from '../../stores/recordsUnsavedStore';
import { usePageShortcuts } from '../../hooks/usePageShortcuts';

export interface PageHeaderProps {
  eyebrow?: ReactNode;
  leading?: ReactNode[];
  title?: ReactNode;
  actions?: PageHeaderAction[];
  hideTitle?: boolean;
  showAppMenuToggle?: boolean;
  checkboxColumnWidth?: number;
}

export function PageHeader({ eyebrow, leading, title, actions = [], hideTitle, showAppMenuToggle, checkboxColumnWidth }: PageHeaderProps) {
  const heading = hideTitle ? undefined : title;
  const alignWithCheckbox = showAppMenuToggle && checkboxColumnWidth !== undefined;
  const dirty = useRecordsUnsavedStore(state => state.hasUnsavedChanges);
  const availableActions = actions.map(action => {
    if (action.kind === 'save') return { ...action, disabled: action.disabled || !dirty };
    if (action.kind === 'download') return { ...action, disabled: action.disabled || dirty };
    return action;
  });
  const buttonActions = availableActions.filter((action): action is PageHeaderButtonAction =>
    action.type === undefined || action.type === 'button');
  usePageShortcuts({
    find: buttonActions.find(action => action.kind === 'find'),
    save: buttonActions.find(action => action.kind === 'save'),
    refresh: buttonActions.find(action => action.kind === 'refresh'),
  });
  const items = renderPageHeaderActions(availableActions);
  return (
    <ToolbarOverflow
      className={`workspace-top-row workspace-page-header border-b border-gray-200 bg-white ${alignWithCheckbox ? 'workspace-page-header-aligned pr-4' : 'px-4'}`}
      items={items}
      pinned={leading}
      alignEnd
      leadingControl={alignWithCheckbox ? (
        <div className="workspace-checkbox-aligned-toggle shrink-0 border-r border-transparent" style={{ width: checkboxColumnWidth }}>
          <AppSidebarToggle />
        </div>
      ) : showAppMenuToggle ? <AppSidebarToggle /> : undefined}
      heading={eyebrow || heading ? (
        <div className="min-w-0 flex-1">
          {eyebrow && <div className="truncate text-[11px] leading-4 text-gray-500">{eyebrow}</div>}
          {heading && <h2 className="truncate text-base font-bold leading-5 text-gray-900">{heading}</h2>}
        </div>
      ) : undefined}
    />
  );
}
