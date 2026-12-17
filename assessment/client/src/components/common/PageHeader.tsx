import { Children, type ReactNode } from 'react';
import { renderPageHeaderActions, type PageHeaderAction } from './PageHeaderActions';
import { ToolbarOverflow } from './ToolbarOverflow';
import { AppSidebarToggle } from './AppSidebarToggle';

export interface PageHeaderProps {
  eyebrow?: ReactNode;
  leading?: ReactNode[];
  title?: ReactNode;
  actions?: PageHeaderAction[];
  hideTitle?: boolean;
  showAppMenuToggle?: boolean;
}

export function PageHeader({ eyebrow, leading, title, actions = [], hideTitle, showAppMenuToggle }: PageHeaderProps) {
  const heading = hideTitle ? undefined : title;
  const leadingItems = Children.toArray(leading);
  const { controls, trailingControl } = renderPageHeaderActions(actions);
  return (
    <ToolbarOverflow
      className="workspace-top-row workspace-page-header border-b border-gray-200 bg-white px-4"
      controls={[...leadingItems, ...controls]}
      trailingControl={trailingControl}
      actionsStart={leadingItems.length}
      heading={(eyebrow || heading || showAppMenuToggle) ? (
        <div className="flex min-w-0 flex-1 items-center gap-1">
          {showAppMenuToggle && <AppSidebarToggle />}
          <div className="min-w-0">
            {eyebrow && <div className="truncate text-[11px] leading-4 text-gray-500">{eyebrow}</div>}
            {heading && <h2 className="truncate text-base font-bold leading-5 text-gray-900">{heading}</h2>}
          </div>
        </div>
      ) : undefined}
    />
  );
}
