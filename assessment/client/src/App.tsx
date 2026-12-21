import { BrowserRouter, Routes, Route, NavLink, Navigate, useLocation } from 'react-router-dom';
import {
  Settings, ClipboardList, ListChecks, Loader2, LogOut, CalendarDays
} from 'lucide-react';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import SettingsPage from './pages/SettingsPage';
import DomainPage from './pages/DomainPage';
import RecordsPage from './pages/RecordsPage';
import ActivityPage from './pages/ActivityPage';
import { AiGlobalOverlay } from './components/common/AiGlobalOverlay';
import { LessonJournalLinkDialogHost } from './components/common/LessonJournalLink';
import { useRecordsUnsavedStore } from './stores/recordsUnsavedStore';
import { Tooltip } from './components/common/Tooltip';
import { AppSidebarContext, AppSidebarToggle } from './components/common/AppSidebarToggle';
import { pageShortcutKind } from './hooks/usePageShortcuts';

const ArtifactStandalonePage = lazy(() =>
  import('./components/ArtifactViewer').then((module) => ({ default: module.ArtifactStandalonePage }))
);
const ArtifactPreviewStandalonePage = lazy(() =>
  import('./components/ArtifactPreviewModal').then((module) => ({ default: module.ArtifactPreviewStandalonePage }))
);

const SAVEABLE_PATHS = ['/domains', '/activity', '/records', '/settings'];

function LastLocationSaver() {
  const location = useLocation();
  useEffect(() => {
    if (SAVEABLE_PATHS.includes(location.pathname)) {
      localStorage.setItem('lastPath', location.pathname);
    }
  }, [location.pathname]);
  return null;
}

function Sidebar({ collapsed }: { collapsed: boolean }) {
  const hasUnsavedRecords = useRecordsUnsavedStore(state => state.hasUnsavedChanges);
  const location = useLocation();

  useEffect(() => {
    (window as any).__hasUnsavedChanges = hasUnsavedRecords;
  }, [hasUnsavedRecords]);
  const links = [
    { to: '/domains', label: '평가 영역 관리', icon: ListChecks },
    { to: '/activity', label: '활동 기록 관리', icon: CalendarDays },
    { to: '/records', label: '채점 기록 관리', icon: ClipboardList },
    { to: '/settings', label: '환경 설정', icon: Settings },
  ];

  return (
    <aside data-collapsed={collapsed} className="app-menu flex h-screen shrink-0 flex-col border-r border-[#dedad8] bg-[#eeebea] text-gray-700">
      <div className="workspace-top-row app-menu-titlebar flex shrink-0 items-center border-b border-transparent">
        <AppSidebarToggle inMenu />
      </div>
      <nav id="app-navigation" aria-label="주 메뉴" className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2 py-2">
        {links.map(({ to, label, icon: Icon }) => (
          <Tooltip key={to} content={collapsed ? label : undefined} className="app-menu-link-tooltip w-full">
            <NavLink
              to={to}
              aria-label={label}
              onClick={(event) => {
                if (hasUnsavedRecords && location.pathname !== to && !confirm('저장되지 않은 변경 사항이 있습니다. 이동하시겠습니까?')) {
                  event.preventDefault();
                }
              }}
              className={({ isActive }) =>
                `flex w-full items-center rounded-md ${collapsed ? 'justify-center px-2' : 'gap-2.5 px-3'} py-2.5 text-sm transition-colors ${isActive
                  ? 'bg-[#dcd8d9] font-medium text-gray-950'
                  : 'text-gray-700 hover:bg-black/5'
                }`
              }
            >
              <Icon className="shrink-0" size={16} />
              {!collapsed && <span className="truncate">{label}</span>}
            </NavLink>
          </Tooltip>
        ))}
      </nav>
      <div className="sidebar-footer border-[#dedad8]">
        <Tooltip content="종료" placement="above" className="app-menu-link-tooltip w-full">
          <button
            type="button"
            aria-label="종료"
            onClick={() => {
              if (hasUnsavedRecords && !confirm('저장되지 않은 변경 사항이 있습니다. 종료하시겠습니까?')) return;
              (window as any).__allowNextUnload = true;
              window.location.href = 'app://launcher';
            }}
            className={`sidebar-footer-button ${collapsed ? 'justify-center px-2' : 'gap-2.5 px-3'}`}
          >
            <LogOut size={16} />
            {!collapsed && '종료'}
          </button>
        </Tooltip>
      </div>
    </aside>
  );
}

export default function App() {
  useEffect(() => {
    const preventBrowserShortcut = (event: KeyboardEvent) => {
      if (!SAVEABLE_PATHS.includes(window.location.pathname)) return;
      const kind = pageShortcutKind(event);
      if (kind === 'save' || kind === 'refresh') event.preventDefault();
    };
    window.addEventListener('keydown', preventBrowserShortcut);
    return () => window.removeEventListener('keydown', preventBrowserShortcut);
  }, []);

  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sidebarCollapsed') === '1');
  const focusSidebarToggle = useRef(false);
  useLayoutEffect(() => {
    if (!focusSidebarToggle.current) return;
    focusSidebarToggle.current = false;
    document.querySelector<HTMLButtonElement>('.app-menu-toggle button')?.focus({ preventScroll: true });
  }, [collapsed]);

  const toggleSidebar = (restoreFocus: boolean) => {
    focusSidebarToggle.current = restoreFocus;
    setCollapsed(!collapsed);
    localStorage.setItem('sidebarCollapsed', collapsed ? '0' : '1');
  };

  return (
    <BrowserRouter>
      <div className="flex h-screen overflow-hidden">
        <Routes>
          <Route path="/artifacts/:id/view" element={
            <Suspense fallback={<div className="h-screen flex items-center justify-center"><Loader2 className="animate-spin text-gray-400" /></div>}>
              <ArtifactStandalonePage />
            </Suspense>
          } />
          <Route path="/file-preview/:source/:id" element={
            <Suspense fallback={<div className="h-screen flex items-center justify-center"><Loader2 className="animate-spin text-gray-400" /></div>}>
              <ArtifactPreviewStandalonePage />
            </Suspense>
          } />
          <Route path="*" element={
            <AppSidebarContext.Provider value={{ collapsed, toggle: toggleSidebar }}>
              <div className="window-layout flex min-w-0 flex-1" data-platform={window.assessmentDesktop?.platform}>
                <LastLocationSaver />
                <Sidebar collapsed={collapsed} />
                <main className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <AiGlobalOverlay />
                  <LessonJournalLinkDialogHost />
                  <div className="min-h-0 min-w-0 flex-1 overflow-auto">
                    <Routes>
                      <Route path="/" element={<Navigate to={localStorage.getItem('lastPath') || '/domains'} replace />} />
                      <Route path="/settings" element={<SettingsPage />} />
                      <Route path="/criteria" element={<Navigate to="/domains" replace />} />
                      <Route path="/domains" element={<DomainPage />} />
                      <Route path="/lesson-plans" element={<Navigate to="/domains" replace />} />
                      <Route path="/activity" element={<ActivityPage />} />
                      <Route path="/records" element={<RecordsPage />} />
                    </Routes>
                  </div>
                </main>
              </div>
            </AppSidebarContext.Provider>
          } />
        </Routes>
      </div>
    </BrowserRouter>
  );
}
