import { useEffect } from 'react';

type ShortcutAction = {
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
};

export const pageShortcutKeys = {
  find: 'Meta+F Control+F',
  save: 'Meta+S Control+S',
  refresh: 'Meta+R Control+R',
};

type PageShortcutKind = keyof typeof pageShortcutKeys;

export function pageShortcutKind(event: KeyboardEvent) {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
  const key = event.key.toLowerCase();
  if (key === 'f') return 'find';
  if (key === 's') return 'save';
  if (key === 'r') return 'refresh';
}

export function usePageShortcuts(actions: Partial<Record<PageShortcutKind, ShortcutAction>>) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const kind = pageShortcutKind(event);
      const action = kind && actions[kind];
      if (!action || event.defaultPrevented) return;
      event.preventDefault();
      if (event.repeat || event.isComposing || action.disabled || action.loading) return;
      if (document.querySelector('dialog:modal, [role="dialog"][aria-modal="true"]')) return;
      action.onClick();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [actions]);
}
