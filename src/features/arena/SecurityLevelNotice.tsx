'use client';

import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';

import { useEffect, useState } from 'react';
import type { SecurityLevel } from '@/shared/types';

export function SecurityLevelDetails({ level }: { level: SecurityLevel }) {
  return <>
    <p>{level === 'native' ? 'Native — Local Claude and Codex write with your own setup' : 'Guarded — CodeAI sets the rules for Local turns'}</p>
    <p>Set <code>CODEAI_SECURITY_LEVEL</code> on this computer and restart CodeAI to change it.</p>
  </>;
}

/** Optional device state, scoped to the home machine and its current policy. */
export function SecurityLevelNotice({ machineId, level }: { machineId: string; level: SecurityLevel }) {
  const storageKey = `code-ai:device:v1:security-notice:${machineId}`;
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let dismissed = false;
    try { dismissed = localStorage.getItem(storageKey) === level; } catch { /* optional device storage */ }
    setVisible(!dismissed);
  }, [level, storageKey]);
  if (!visible) return null;
  return <Paper component="section" sx={{ p: 2 }} className="arena-docker-settings arena-security-notice" aria-label="Security level">
    <div className="arena-docker-setting">
      <strong>Security level</strong>
      <Button type="button" aria-label="Dismiss security notice" onClick={() => {
        setVisible(false);
        try { localStorage.setItem(storageKey, level); } catch { /* dismissal still holds in memory */ }
      }}>Dismiss</Button>
    </div>
    <SecurityLevelDetails level={level} />
  </Paper>;
}
