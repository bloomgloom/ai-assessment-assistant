import { createContext, useContext, useMemo, useState, type ContextType } from 'react';
import { createPortal } from 'react-dom';
import { AppSidebarContext } from './AppSidebarToggle';
import type { PageTreeSidebarConfig } from './PageTreeSidebar';
import { PageTreeSidebarNotices } from './PageTreeSidebarNotices';
import { PageTreeSidebarTree, isTreeConfig } from './PageTreeSidebarTree';
import { PageTreeSidebarUpload } from './PageTreeSidebarUpload';
import type { TreeNodeLike } from './TreeNodeView';
import { usePersistentTreeOpenStates } from '../../hooks/usePersistentTreeOpenStates';

export const AppSidebarTreeContext = createContext<{
  inlineHost: HTMLDivElement | null;
  popupHost: HTMLDivElement | null;
  activePath: string;
} | null>(null);

type VisibilityRules = Record<string, boolean>;
type Selection = 'none' | 'some' | 'all';

function keyOf<T extends TreeNodeLike<T>>(node: T) {
  return node.key ?? node.path ?? node.label;
}

function readRules(key: string): VisibilityRules {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem(key) || '{}'))
      .filter(([, value]) => typeof value === 'boolean')) as VisibilityRules;
  } catch {
    return {};
  }
}

function selectionForTree<T extends TreeNodeLike<T>>(nodes: T[], rules: VisibilityRules) {
  const states = new Map<string, Selection>();
  function visit(node: T, inherited: boolean): Selection {
    const key = keyOf(node);
    const visible = Object.prototype.hasOwnProperty.call(rules, key) ? rules[key] : inherited;
    const childSelections = node.children?.map(child => visit(child, visible)) ?? [];
    const state = childSelections.length === 0 ? (visible ? 'all' : 'none')
      : childSelections.every(value => value === 'all') ? 'all'
      : childSelections.every(value => value === 'none') ? 'none' : 'some';
    states.set(key, state);
    return state;
  }
  nodes.forEach(node => visit(node, false));
  return states;
}

function clearDescendantRules<T extends TreeNodeLike<T>>(node: T, rules: VisibilityRules) {
  for (const child of node.children ?? []) {
    delete rules[keyOf(child)];
    clearDescendantRules(child, rules);
  }
}

export function AppSidebarTree<T extends TreeNodeLike<T>>({ config, slots }: {
  config: PageTreeSidebarConfig<T>;
  slots: NonNullable<ContextType<typeof AppSidebarTreeContext>>;
}) {
  const storageKey = 'sidebarVisibleTree:' + slots.activePath;
  const compact = useContext(AppSidebarContext)?.collapsed ?? false;
  const [rules, setRules] = useState(() => readRules(storageKey));
  const tree = isTreeConfig(config.tree) ? config.tree : null;
  const inlineOpen = usePersistentTreeOpenStates(`sidebarInlineOpen:${slots.activePath}`);
  const states = useMemo(() => selectionForTree(tree?.nodes ?? [], rules), [tree?.nodes, rules]);

  const visibilityCheck = (node: T) => {
    const key = keyOf(node);
    const state = states.get(key);
    return <input
      type="checkbox"
      className="h-4 w-4 shrink-0 accent-blue-600"
      aria-label={`${node.label} 메뉴에 표시`}
      checked={state === 'all'}
      ref={element => { if (element) element.indeterminate = state === 'some'; }}
      onClick={event => event.stopPropagation()}
      onChange={event => {
        const next = { ...rules, [key]: event.target.checked };
        clearDescendantRules(node, next);
        setRules(next);
        localStorage.setItem(storageKey, JSON.stringify(next));
      }}
    />;
  };

  return (
    <>
      {slots.inlineHost && tree && createPortal(
        <div className="space-y-1 pb-1 pt-0.5 empty:hidden" data-visible-menu-tree>
          <PageTreeSidebarTree tree={{ ...tree, node: { ...tree.node, openStates: inlineOpen.openStates, onToggleOpen: inlineOpen.toggleNodeOpen } }}
            isVisible={node => states.get(keyOf(node)) !== 'none'} appearance={compact ? 'compact' : 'menu'} />
        </div>, slots.inlineHost
      )}
      {slots.popupHost && createPortal(
        <>
          {config.upload && <div className="shrink-0 px-3 pb-2"><PageTreeSidebarUpload upload={config.upload} /></div>}
          <div className="shrink-0 space-y-2 px-3 pb-2 empty:hidden"><PageTreeSidebarNotices notices={config.notices} /></div>
          <PageTreeSidebarTree tree={config.tree} visibilityCheck={visibilityCheck} />
        </>, slots.popupHost
      )}
    </>
  );
}
