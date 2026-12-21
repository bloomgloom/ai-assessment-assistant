import { useLayoutEffect, useRef } from 'react';

const positions = new Map<string, { top: number; left: number }>();

export function useRememberedScroll<T extends HTMLElement>(key: string, ready = true) {
  const ref = useRef<T>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !ready) return;
    const pending = positions.get(key) ?? { top: 0, left: 0 };
    let restoring = true;

    const target = () => ({
      top: Math.min(pending.top, Math.max(0, element.scrollHeight - element.clientHeight)),
      left: Math.min(pending.left, Math.max(0, element.scrollWidth - element.clientWidth)),
    });
    const restore = () => {
      if (!restoring) return;
      const position = target();
      element.scrollTop = position.top;
      element.scrollLeft = position.left;
      restoring = position.top < pending.top || position.left < pending.left;
    };
    const remember = () => {
      const position = { top: element.scrollTop, left: element.scrollLeft };
      if (restoring) {
        const clamped = target();
        if (Math.abs(position.top - clamped.top) < 1 && Math.abs(position.left - clamped.left) < 1) return;
        restoring = false;
      }
      positions.set(key, position);
    };

    restore();
    element.addEventListener('scroll', remember, { passive: true });
    const observer = new ResizeObserver(restore);
    observer.observe(element);
    Array.from(element.children).forEach(child => observer.observe(child));
    return () => {
      element.removeEventListener('scroll', remember);
      observer.disconnect();
    };
  }, [key, ready]);

  return ref;
}
