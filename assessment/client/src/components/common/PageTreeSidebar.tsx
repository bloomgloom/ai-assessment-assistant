import { ReactNode } from 'react';
import { PageTreeSidebarTitle } from './PageTreeSidebarTitle';
import { PageTreeSidebarNotices, PageTreeSidebarNoticeConfig } from './PageTreeSidebarNotices';
import { PageTreeSidebarTree, PageTreeSidebarTreeContent } from './PageTreeSidebarTree';
import { PageTreeSidebarUpload, PageTreeSidebarUploadConfig } from './PageTreeSidebarUpload';
import { TreeNodeLike } from './TreeNodeView';

export interface PageTreeSidebarConfig<T extends TreeNodeLike<T>> {
  title: ReactNode;
  footerAction?: ReactNode;
  upload?: ReactNode | PageTreeSidebarUploadConfig;
  notices?: PageTreeSidebarNoticeConfig[];
  tree: PageTreeSidebarTreeContent<T>;
  collapsed?: boolean;
}

interface PageTreeSidebarProps<T extends TreeNodeLike<T>> {
  config: PageTreeSidebarConfig<T>;
}

export function PageTreeSidebar<T extends TreeNodeLike<T>>({ config }: PageTreeSidebarProps<T>) {
  return (
    <aside data-collapsed={!!config.collapsed} className={`page-tree-sidebar ${config.collapsed ? 'w-14' : 'w-72'} max-w-[45vw] border-r border-gray-200 bg-white flex flex-col shrink-0 transition-[width] duration-200`}>
      <div className="shrink-0 border-b border-gray-200">
        <PageTreeSidebarTitle title={config.title} collapsed={config.collapsed} />
        <div className="space-y-2 px-3 pb-3 empty:hidden">
          <PageTreeSidebarNotices notices={config.notices} />
        </div>
      </div>
      <PageTreeSidebarTree tree={config.tree} collapsed={config.collapsed} />
      {(config.upload || config.footerAction) && (
        <div className="sidebar-footer space-y-2 border-gray-200">
          <PageTreeSidebarUpload upload={config.upload} />
          {config.footerAction}
        </div>
      )}
    </aside>
  );
}
