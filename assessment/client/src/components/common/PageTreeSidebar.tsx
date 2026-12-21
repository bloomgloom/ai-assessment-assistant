import { ReactNode } from 'react';
import { PageTreeSidebarNotices, PageTreeSidebarNoticeConfig } from './PageTreeSidebarNotices';
import { PageTreeSidebarTree, PageTreeSidebarTreeContent } from './PageTreeSidebarTree';
import { PageTreeSidebarUpload, PageTreeSidebarUploadConfig } from './PageTreeSidebarUpload';
import { TreeNodeLike } from './TreeNodeView';

export interface PageTreeSidebarConfig<T extends TreeNodeLike<T>> {
  title: ReactNode;
  upload?: ReactNode | PageTreeSidebarUploadConfig;
  notices?: PageTreeSidebarNoticeConfig[];
  tree: PageTreeSidebarTreeContent<T>;
}

interface PageTreeSidebarProps<T extends TreeNodeLike<T>> {
  config: PageTreeSidebarConfig<T>;
}

export function PageTreeSidebar<T extends TreeNodeLike<T>>({ config }: PageTreeSidebarProps<T>) {
  return (
    <aside className="page-tree-sidebar flex w-72 min-h-0 shrink-0 flex-col border-r border-gray-200 bg-white">
      <h2 className="px-3 py-2 text-sm font-semibold">{config.title}</h2>
      <div className="space-y-2 px-3 pb-3 empty:hidden">
        <PageTreeSidebarUpload upload={config.upload} />
        <PageTreeSidebarNotices notices={config.notices} />
      </div>
      <PageTreeSidebarTree tree={config.tree} />
    </aside>
  );
}
