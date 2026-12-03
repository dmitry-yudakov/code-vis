'use client';

import { useEffect, useState } from 'react';

const PREFIX = 'code-ai:device:arena-closed-worktree:';
const tileKey = (machineId: string, projectId: string, treeId: string) => `${PREFIX}${machineId}:${projectId}:${treeId}`;

export function useClosedWorktreeTiles() {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  useEffect(() => {
    const load = () => {
      try { setClosed(new Set(Object.keys(localStorage).filter(key => key.startsWith(PREFIX)))); }
      catch { /* Storage is optional for the current view. */ }
    };
    const changed = (event: StorageEvent) => { if (!event.key || event.key.startsWith(PREFIX)) load(); };
    load();
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);

  function setTileClosed(machineId: string, projectId: string, treeId: string, hide: boolean) {
    const key = tileKey(machineId, projectId, treeId);
    try {
      if (hide) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch { /* Keep the choice in memory when device storage is unavailable. */ }
    setClosed(previous => {
      const next = new Set(previous);
      if (hide) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  return { isTileClosed: (machineId: string, projectId: string, treeId: string) => closed.has(tileKey(machineId, projectId, treeId)), setTileClosed };
}
