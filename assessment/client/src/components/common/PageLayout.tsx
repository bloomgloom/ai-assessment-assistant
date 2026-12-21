import { isValidElement, ReactNode, useContext } from 'react';
import { PageHeader, type PageHeaderProps } from './PageHeader';
import { PageTabs, PageTabsConfig } from './PageTabs';
import { PageTreeSidebar, PageTreeSidebarConfig } from './PageTreeSidebar';
import { TreeNodeLike } from './TreeNodeView';
import { AppSidebarContext } from './AppSidebarToggle';
import { AppSidebarTree, AppSidebarTreeContext } from './AppSidebarTree';

type PageLayoutSidebar<T extends TreeNodeLike<T>> = ReactNode | PageTreeSidebarConfig<T>;

interface PageLayoutProps<T extends TreeNodeLike<T>> {
  sidebar: PageLayoutSidebar<T>;
  header?: PageHeaderProps | null;
  tabs?: ReactNode | PageTabsConfig<any> | null;
  children: ReactNode;
  className?: string;
  mainClassName?: string;
}

function isSidebarConfig<T extends TreeNodeLike<T>>(sidebar: PageLayoutSidebar<T>): sidebar is PageTreeSidebarConfig<T> {
  return !!sidebar && typeof sidebar === 'object' && !isValidElement(sidebar) && 'title' in sidebar && 'tree' in sidebar;
}

function isTabsConfig(tabs: ReactNode | PageTabsConfig<any> | null | undefined): tabs is PageTabsConfig<any> {
  return !!tabs && typeof tabs === 'object' && !isValidElement(tabs) && 'value' in tabs && 'tabs' in tabs && 'onChange' in tabs;
}

function renderTabs(tabs: ReactNode | PageTabsConfig<any> | null | undefined) {
  if (!tabs) return null;
  if (isTabsConfig(tabs)) return <PageTabs value={tabs.value} tabs={tabs.tabs} onChange={tabs.onChange} />;
  return tabs;
}

export function PageLayout<T extends TreeNodeLike<T>>({
  sidebar,
  header,
  tabs,
  children,
  className = '',
  mainClassName = '',
}: PageLayoutProps<T>) {
  const slots = useContext(AppSidebarTreeContext);
  const appSidebar = useContext(AppSidebarContext);
  const hasTree = isSidebarConfig(sidebar);
  const showAppMenuToggle = Boolean(appSidebar?.collapsed && (slots || !sidebar));
  return (
    <div className={`page-layout flex h-screen overflow-hidden bg-gray-50 ${className}`}>
      {hasTree ? (slots ? <AppSidebarTree key={slots.activePath} config={sidebar} slots={slots} /> : <PageTreeSidebar config={sidebar} />) : sidebar}
      <div className={`page-layout-main flex-1 min-w-0 flex flex-col overflow-hidden ${mainClassName}`}>
        {(header || showAppMenuToggle) && <PageHeader {...header} showAppMenuToggle={showAppMenuToggle} />}
        {renderTabs(tabs)}
        {children}
      </div>
    </div>
  );
}
