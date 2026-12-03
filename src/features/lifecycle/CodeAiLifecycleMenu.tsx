'use client';

import { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import LinearProgress from '@mui/material/LinearProgress';
import { useDialogFocus } from '@/features/shell/useDialogFocus';

import { elapsed, lifecycleConfirmation } from './lifecycleFlow';
import type { CodeAiLifecycleOwner } from './useCodeAiLifecycle';

/** The menu closes before its confirmation opens in the shell. */
export function CodeAiLifecycleMenu({ lifecycle, onRequest }: { lifecycle: CodeAiLifecycleOwner; onRequest(): void }) {
  return (
    <section className="lifecycle-menu" aria-label="Build and restart CodeAI">
      <Button type="button" disabled={!lifecycle.canRequest} onClick={onRequest}>Build &amp; restart CodeAI</Button>
      {lifecycle.status && <p role="status">{lifecycle.status}</p>}
    </section>
  );
}

/** Tick only the visible clock, independently of status requests and the workspace render. */
function ElapsedTime({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return <> · {elapsed(now - Date.parse(startedAt))}</>;
}

/** Owns confirmation, blocking progress, and recovery outside the More popover. */
export function CodeAiLifecycleDialog({ lifecycle }: { lifecycle: CodeAiLifecycleOwner }) {
  const open = lifecycle.confirming || (lifecycle.busy && !lifecycle.restoring) || Boolean(lifecycle.error);
  const restoreFocus = useDialogFocus(open, '.more-menu > button');
  return <Dialog open={open} maxWidth="xs" disableRestoreFocus sx={{ zIndex: theme => theme.zIndex.modal + 2 }}
    aria-labelledby="lifecycle-confirmation-title" aria-describedby="lifecycle-confirmation-description"
    onClose={lifecycle.busy ? undefined : lifecycle.dismiss} slotProps={{ transition: { onExited: restoreFocus } }}>
    <DialogTitle id="lifecycle-confirmation-title">{lifecycle.busy ? lifecycle.badge : lifecycle.error ? 'Build and restart stopped' : 'Build and restart CodeAI?'}
      {lifecycle.startedAt && <ElapsedTime key={lifecycle.startedAt} startedAt={lifecycle.startedAt} />}
    </DialogTitle>
    <DialogContent aria-busy={lifecycle.busy}>
      <DialogContentText id="lifecycle-confirmation-description" role={lifecycle.error ? 'alert' : 'status'} sx={{ overflowWrap: 'anywhere' }}>
        {lifecycle.busy ? lifecycle.status : lifecycle.error || lifecycleConfirmation()}
      </DialogContentText>
      {lifecycle.cancelError && <DialogContentText role="alert">{lifecycle.cancelError}</DialogContentText>}
      {lifecycle.busy && <LinearProgress aria-label="CodeAI build and restart progress" sx={{ mt: 2 }} />}
    </DialogContent>
    {lifecycle.cancelOperationId && <DialogActions>
      <Button type="button" disabled={lifecycle.cancelPending} onClick={lifecycle.cancel}>Cancel restart</Button>
    </DialogActions>}
    {!lifecycle.busy && <DialogActions>
      <Button type="button" autoFocus={Boolean(lifecycle.error)} onClick={lifecycle.dismiss}>{lifecycle.error ? 'Close' : 'Cancel'}</Button>
      {lifecycle.error
        ? <Button type="button" onClick={lifecycle.canRequest ? lifecycle.ask : () => void lifecycle.refresh()}>{lifecycle.canRequest ? 'Try again' : 'Check again'}</Button>
        : <Button key="confirm" type="button" autoFocus color="warning" variant="contained" disabled={!lifecycle.canRequest} onClick={lifecycle.confirm}>Build and restart</Button>}
    </DialogActions>}
  </Dialog>;
}
