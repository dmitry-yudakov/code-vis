'use client';

import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { PublicSession } from '@/shared/types';

export function SessionArchiveSettings({ session, onAllowedChange }: {
  session: PublicSession;
  onAllowedChange(allowed: boolean): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [pendingAllowed, setPendingAllowed] = useState<boolean>();
  const perform = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save. Try again.'); }
    finally { setBusy(false); }
  };
  const check = session.agentArchiveCheck;
  return <>
    <Tooltip describeChild title="After a successful reply, a separate check may archive this session and release queued work. You can restore it later. Turning this off prevents pending decisions.">
      <FormControlLabel label="Allow agent to archive" sx={{ m: 0, flexShrink: 0 }}
        control={<Checkbox checked={pendingAllowed ?? Boolean(session.allowAgentArchive)} disabled={busy}
          onChange={(_, allowed) => {
            setPendingAllowed(allowed);
            void perform(() => onAllowedChange(allowed)).finally(() => setPendingAllowed(undefined));
          }} />} />
    </Tooltip>
    {session.allowAgentArchive && check && <Typography role="status" variant="caption" color="text.secondary">
      {check.status === 'checking' ? 'Completion check pending.'
        : check.status === 'kept-open' ? 'Agent kept this session open.'
        : check.status === 'failed' ? 'Completion check unavailable. Session kept open.'
        : 'Checks completion after the next successful reply.'}
    </Typography>}
    {error && <Alert severity="error">{error}</Alert>}
  </>;
}
