import { createContext, useContext } from 'react';
import { Tooltip } from './Tooltip';

export const AppSidebarContext = createContext<{ collapsed: boolean; toggle: (restoreFocus: boolean) => void } | null>(null);

export function AppSidebarToggle({ inMenu = false }: { inMenu?: boolean }) {
  const sidebar = useContext(AppSidebarContext);
  if (!sidebar || (inMenu ? sidebar.collapsed : !sidebar.collapsed)) return null;
  const label = sidebar.collapsed ? '메뉴 펼치기' : '메뉴 접기';

  return (
    <Tooltip content={label} placement="below" className="app-menu-toggle shrink-0">
      <button type="button" className="toolbar-action" aria-label={label} aria-expanded={!sidebar.collapsed}
        aria-controls="app-navigation" onClick={event => sidebar.toggle(event.detail === 0)}>
        <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <path d="M10.5 3v18" />
          <path d={sidebar.collapsed ? 'm5.5 9 2.5 3-2.5 3' : 'm8 9-2.5 3L8 15'} strokeWidth={1.5} />
        </svg>
      </button>
    </Tooltip>
  );
}
