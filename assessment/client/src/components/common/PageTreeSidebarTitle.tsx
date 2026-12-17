import { ReactNode } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Tooltip } from './Tooltip';
import { AppSidebarToggle } from './AppSidebarToggle';

interface PageTreeSidebarTitleProps {
  title: ReactNode;
  collapsed?: boolean;
}

export function PageTreeSidebarTitle({ title, collapsed }: PageTreeSidebarTitleProps) {
  return (
    <div className={`workspace-top-row flex items-center gap-1 border-b border-transparent px-2 ${collapsed ? 'justify-center' : ''}`}>
      <AppSidebarToggle />
      {!collapsed && <h2 className="truncate text-sm font-semibold text-gray-700">{title}</h2>}
    </div>
  );
}

export function PageTreeToggle({ collapsed, onClick }: { collapsed: boolean; onClick: () => void }) {
  const label = collapsed ? '목록 펼치기' : '목록 접기';
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <Tooltip content={label} placement="above" className="w-full">
      <button type="button" className={`sidebar-footer-button ${collapsed ? 'justify-center px-2' : 'gap-2.5 px-3'}`} onClick={onClick} aria-label={label} aria-expanded={!collapsed}>
        <Icon size={16} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
        {!collapsed && <span className="truncate">{label}</span>}
      </button>
    </Tooltip>
  );
}
