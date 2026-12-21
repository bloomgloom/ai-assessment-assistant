import { BrowserRouter, Routes, Route, NavLink, Navigate, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import {
  Settings, ClipboardList, ListChecks, Loader2, LogOut, CalendarDays, ChevronLeft, ChevronRight, MoreHorizontal
} from 'lucide-react';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import SettingsPage from './pages/SettingsPage';
import DomainPage from './pages/DomainPage';
import RecordsPage from './pages/RecordsPage';
import ActivityPage from './pages/ActivityPage';
import { AiGlobalOverlay } from './components/common/AiGlobalOverlay';
import { LessonJournalLinkDialogHost } from './components/common/LessonJournalLink';
import { useRecordsUnsavedStore } from './stores/recordsUnsavedStore';
import { Tooltip } from './components/common/Tooltip';
import { AppSidebarContext, AppSidebarToggle } from './components/common/AppSidebarToggle';
import { AppSidebarTreeContext } from './components/common/AppSidebarTree';
import { HeaderFilterSelect, HeaderViewToggleGroup } from './components/common/HeaderViewControls';
import { RECORDS_PAGE_TEXT } from './features/records/constants';
import { useRememberedScroll } from './hooks/useRememberedScroll';
import { pageShortcutKind } from './hooks/usePageShortcuts';

const ArtifactStandalonePage = lazy(() =>
  import('./components/ArtifactViewer').then((module) => ({ default: module.ArtifactStandalonePage }))
);
const ArtifactPreviewStandalonePage = lazy(() =>
  import('./components/ArtifactPreviewModal').then((module) => ({ default: module.ArtifactPreviewStandalonePage }))
);

const SAVEABLE_PATHS = ['/domains', '/activity', '/records', '/settings'];
const SIDEBAR_WIDTH_KEY = 'sidebarWidth';
const MIN_SIDEBAR_WIDTH = 116;
const DEFAULT_SIDEBAR_WIDTH = 208;
const HEADER_SAMPLE_VIEWS = ['활동', '관찰', '성찰', '종합'].map(label => ({ value: label, label, active: false }));

function WorkspaceWindowMinimum({ sidebar, collapsed }: { sidebar: RefObject<HTMLElement>; collapsed: boolean }) {
  const reference = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const setMinimum = window.assessmentDesktop?.setWorkspaceMinimumWidth;
    const menu = sidebar.current;
    const sample = reference.current;
    if (!setMinimum || !menu || !sample) return;
    let lastWidth = 0;
    const update = () => {
      const width = Math.ceil(menu.getBoundingClientRect().width + sample.getBoundingClientRect().width);
      if (width !== lastWidth) {
        setMinimum(width);
        lastWidth = width;
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(menu);
    observer.observe(sample);
    return () => observer.disconnect();
  }, [sidebar]);

  if (!window.assessmentDesktop?.setWorkspaceMinimumWidth) return null;
  return <div ref={reference} aria-hidden="true"
    className="workspace-window-minimum pointer-events-none invisible fixed right-full top-0 flex w-max items-center gap-2 px-4">
    {collapsed && <span className="toolbar-action" />}
    <HeaderViewToggleGroup options={HEADER_SAMPLE_VIEWS} onToggle={() => undefined} />
    <HeaderFilterSelect disabled><option>전체 영역 보기</option></HeaderFilterSelect>
    <span className="toolbar-action" />
  </div>;
}

function LastLocationSaver() {
  const location = useLocation();
  useEffect(() => {
    if (SAVEABLE_PATHS.includes(location.pathname)) {
      localStorage.setItem('lastPath', location.pathname);
    }
  }, [location.pathname]);
  return null;
}

function Sidebar({ sidebarRef, collapsed, popupPath, setPopupPath, setInlineHost, setPopupHost }: {
  sidebarRef: RefObject<HTMLElement>;
  collapsed: boolean;
  popupPath: string | null;
  setPopupPath: (path: string | null) => void;
  setInlineHost: (element: HTMLDivElement | null) => void;
  setPopupHost: (element: HTMLDivElement | null) => void;
}) {
  const hasUnsavedRecords = useRecordsUnsavedStore(state => state.hasUnsavedChanges);
  const location = useLocation();
  const navigate = useNavigate();
  const menuScrollRef = useRememberedScroll<HTMLElement>(`sidebar:${location.pathname}:${collapsed}`);
  const navigationType = useNavigationType();
  const index = Number(window.history.state?.idx) || 0;
  const [furthestIndex, setFurthestIndex] = useState(index);
  const popupRef = useRef<HTMLDivElement>(null);
  const resizeStart = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const [resizing, setResizing] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [preferredWidth, setPreferredWidth] = useState(() => {
    const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0 ? saved : null;
  });
  const minWidth = window.assessmentDesktop?.platform === 'darwin' ? 184 : MIN_SIDEBAR_WIDTH;
  const maxWidth = Math.max(minWidth, Math.floor(viewportWidth / 2));
  const clampWidth = (width: number) => Math.min(maxWidth, Math.max(minWidth, Math.round(width)));
  const width = clampWidth(preferredWidth ?? Math.min(DEFAULT_SIDEBAR_WIDTH, viewportWidth * 0.4));
  const popupOpen = !collapsed && popupPath !== null && popupPath === location.pathname;
  const confirmNavigation = () => !hasUnsavedRecords || confirm('저장되지 않은 변경 사항이 있습니다. 이동하시겠습니까?');
  const canNavigate = (to: string) => location.pathname === to || confirmNavigation();

  useLayoutEffect(() => {
    setFurthestIndex(previous => navigationType === 'PUSH' ? index : Math.max(previous, index));
  }, [location.key, navigationType, index]);

  useEffect(() => {
    const updateViewportWidth = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', updateViewportWidth);
    return () => window.removeEventListener('resize', updateViewportWidth);
  }, []);

  useEffect(() => {
    if (!resizing && preferredWidth !== null) localStorage.setItem(SIDEBAR_WIDTH_KEY, String(preferredWidth));
  }, [preferredWidth, resizing]);

  useEffect(() => {
    if (!popupOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && !popupRef.current?.contains(event.target)
        && !event.target.closest('.app-menu-more')) setPopupPath(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      document.querySelector<HTMLButtonElement>('.app-menu-more[aria-expanded="true"]')?.focus();
      setPopupPath(null);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [popupOpen, setPopupPath]);


  useEffect(() => {
    (window as any).__hasUnsavedChanges = hasUnsavedRecords;
  }, [hasUnsavedRecords]);
  const links = [
    { to: '/domains', label: '평가 영역 관리', icon: ListChecks },
    { to: '/activity', label: '활동 기록 관리', icon: CalendarDays },
    { to: '/records', label: RECORDS_PAGE_TEXT.sidebarTitle, icon: ClipboardList },
    { to: '/settings', label: '환경 설정', icon: Settings },
  ];

  return (
    <aside ref={sidebarRef} data-collapsed={collapsed} style={collapsed ? undefined : { width }}
      className={`app-menu relative flex h-screen shrink-0 flex-col border-r border-[#dedad8] bg-[#eeebea] text-gray-700 ${resizing ? 'select-none' : ''}`}>
      <div className="workspace-top-row app-menu-titlebar flex shrink-0 items-center border-b border-transparent pr-2">
        <AppSidebarToggle inMenu />
        {!collapsed && <div className="ml-auto flex shrink-0 gap-0.5">
          {([
            { label: '뒤로', delta: -1, disabled: index <= 0, Icon: ChevronLeft },
            { label: '앞으로', delta: 1, disabled: navigationType === 'PUSH' || index >= furthestIndex, Icon: ChevronRight },
          ] as const).map(({ label, delta, disabled, Icon }) => <Tooltip key={label} content={label} placement="below" className="app-menu-toggle">
            <button type="button" aria-label={label} disabled={disabled} className="toolbar-action app-menu-history-button"
              onClick={() => { if (confirmNavigation()) navigate(delta); }}>
              <Icon size={17} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </Tooltip>)}
        </div>}
      </div>
      <nav ref={menuScrollRef} id="app-navigation" aria-label="주 메뉴" className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2 py-2">
        {links.map(({ to, label, icon: Icon }) => {
          const active = location.pathname === to;
          const hasTreeSettings = to !== '/settings';
          return <div key={to}>
            <div className="group/nav relative">
              <Tooltip content={collapsed ? label : undefined} className="app-menu-link-tooltip w-full">
                <NavLink
                  to={to}
                  aria-label={label}
                  onClick={event => {
                    if (!canNavigate(to)) event.preventDefault();
                    else setPopupPath(null);
                  }}
                  className={({ isActive }) =>
                    `flex w-full items-center rounded-md ${collapsed ? 'justify-center px-2' : `gap-2.5 pl-3 ${hasTreeSettings ? 'pr-9' : 'pr-3'}`} py-2.5 text-sm transition-colors ${isActive
                      ? 'bg-[#dcd8d9] font-medium text-gray-950'
                      : 'text-gray-700 hover:bg-black/5'
                    }`
                  }
                >
                  <Icon className="shrink-0" size={16} />
                  {!collapsed && <span className="truncate">{label}</span>}
                </NavLink>
              </Tooltip>
              {hasTreeSettings && !collapsed && <button type="button"
                className={`app-menu-more absolute right-0.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md bg-[#eeebea] text-gray-700 hover:bg-[#dcd8d9] ${popupOpen && active ? '' : 'pointer-events-none opacity-0 group-hover/nav:pointer-events-auto group-hover/nav:opacity-100 group-focus-within/nav:pointer-events-auto group-focus-within/nav:opacity-100'}`}
                aria-label={`${label} 목록 설정`} aria-controls="app-tree-popup"
                aria-expanded={popupOpen && active}
                onClick={() => {
                  if (popupOpen && active) setPopupPath(null);
                  else if (canNavigate(to)) {
                    setPopupPath(to);
                    if (!active) navigate(to);
                  }
                }}
              >
                <MoreHorizontal size={16} aria-hidden="true" />
              </button>}
            </div>
            {active && hasTreeSettings && <div ref={setInlineHost} />}
          </div>;
        })}
      </nav>
      <div id="app-tree-popup" ref={popupRef} hidden={!popupOpen} role="dialog"
        aria-label={`${links.find(link => link.to === popupPath)?.label ?? ''} 목록 설정`.trim()}
        className="app-tree-popup z-[60] rounded-xl border border-gray-200 bg-white py-3 shadow-xl">
        {popupOpen && <div className="flex min-h-0 max-h-[min(32rem,70dvh)] flex-col" ref={setPopupHost} />}
      </div>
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
      {!collapsed && <div
        role="separator"
        aria-label="메뉴 너비 조절"
        aria-controls="app-navigation"
        aria-orientation="vertical"
        aria-valuemin={minWidth}
        aria-valuemax={maxWidth}
        aria-valuenow={width}
        aria-valuetext={`${width}px`}
        tabIndex={0}
        className="app-menu-resize"
        data-resizing={resizing}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          resizeStart.current = { pointerId: event.pointerId, x: event.clientX, width };
          event.currentTarget.setPointerCapture(event.pointerId);
          setResizing(true);
        }}
        onPointerMove={event => {
          const start = resizeStart.current;
          if (start?.pointerId !== event.pointerId || start.x === event.clientX && start.width === width) return;
          setPreferredWidth(clampWidth(start.width + event.clientX - start.x));
        }}
        onLostPointerCapture={() => {
          resizeStart.current = null;
          setResizing(false);
        }}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          setPreferredWidth(clampWidth(width + (event.key === 'ArrowLeft' ? -8 : 8)));
        }}
      />}
    </aside>
  );
}

function Workspace() {
  useEffect(() => {
    const preventBrowserShortcut = (event: KeyboardEvent) => {
      const kind = pageShortcutKind(event);
      if (kind === 'save' || kind === 'refresh') event.preventDefault();
    };
    window.addEventListener('keydown', preventBrowserShortcut);
    return () => window.removeEventListener('keydown', preventBrowserShortcut);
  }, []);

  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sidebarCollapsed') === '1');
  const focusSidebarToggle = useRef(false);
  const sidebarRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!focusSidebarToggle.current) return;
    focusSidebarToggle.current = false;
    document.querySelector<HTMLButtonElement>('.app-menu-toggle button')?.focus({ preventScroll: true });
  }, [collapsed]);

  const toggleSidebar = (restoreFocus: boolean) => {
    focusSidebarToggle.current = restoreFocus;
    if (!collapsed) setPopupPath(null);
    setCollapsed(!collapsed);
    localStorage.setItem('sidebarCollapsed', collapsed ? '0' : '1');
  };

  const { pathname } = useLocation();
  const [inlineHost, setInlineHost] = useState<HTMLDivElement | null>(null);
  const [popupHost, setPopupHost] = useState<HTMLDivElement | null>(null);
  const [popupPath, setPopupPath] = useState<string | null>(null);

  useEffect(() => {
    setPopupPath(current => current === pathname ? current : null);
  }, [pathname]);

  return (
    <AppSidebarContext.Provider value={{ collapsed, toggle: toggleSidebar }}>
      <AppSidebarTreeContext.Provider value={{ inlineHost, popupHost, activePath: pathname }}>
        <div className="window-layout flex min-w-0 flex-1" data-platform={window.assessmentDesktop?.platform}>
          <LastLocationSaver />
          <Sidebar sidebarRef={sidebarRef} collapsed={collapsed} popupPath={popupPath} setPopupPath={setPopupPath} setInlineHost={setInlineHost} setPopupHost={setPopupHost} />
          <WorkspaceWindowMinimum sidebar={sidebarRef} collapsed={collapsed} />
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
      </AppSidebarTreeContext.Provider>
    </AppSidebarContext.Provider>
  );
}

export default function App() {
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
          <Route path="*" element={<Workspace />} />
        </Routes>
      </div>
    </BrowserRouter>
  );
}
