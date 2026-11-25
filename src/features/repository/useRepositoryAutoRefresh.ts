'use client';

import { useEffect } from 'react';

/** Revalidate visible repository content when the browser becomes active. */
export function useRepositoryAutoRefresh(active: boolean, refresh: () => void, { refreshOnOpen = true } = {}) {
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const activate = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      timer = setTimeout(refresh, 150);
    };
    if (refreshOnOpen && document.visibilityState !== 'hidden') refresh();
    window.addEventListener('focus', activate);
    document.addEventListener('visibilitychange', activate);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', activate);
      document.removeEventListener('visibilitychange', activate);
    };
  }, [active, refresh, refreshOnOpen]);
}
