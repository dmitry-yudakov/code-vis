'use client';

import { useId, useRef, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { createUuid } from '@/shared/uuid';
import { worktreeName } from '@/shared/worktreeDisplay';
import type { CheckoutSummary, PublicSession } from '@/shared/types';
import { MAX_WORKTREE_NAME_LENGTH, type SessionWorktreeTarget } from '@/shared/worktreeHandoff';

export interface SessionWorktreeControls {
  session: PublicSession;
  checkouts: CheckoutSummary[];
  busyReason?: string;
  apiPath(path: string): string;
  refresh(): Promise<void>;
}

export function SessionWorktreeDialog({ controls, onClose }: { controls: SessionWorktreeControls; onClose(): void }) {
  const { session, checkouts, apiPath, busyReason } = controls;
  const titleId = useId();
  const sourceCheckoutId = session.repositories[0].checkoutId;
  const originId = session.worktree?.originCheckoutId ?? sourceCheckoutId;
  const choices = checkouts.filter(checkout => checkout.worktree?.originCheckoutId === originId
    && checkout.id !== sourceCheckoutId && checkout.worktreeProjectId === session.projectId && !checkout.unavailableReason);
  const [selection, setSelection] = useState(choices[0]?.worktree?.id ?? 'create');
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const receipt = useRef<{ target: string; id: string } | undefined>(undefined);
  const saved = session.worktreeSwitch;
  const pending = saved && saved.state !== 'complete';
  const target: SessionWorktreeTarget = selection === 'create' ? { kind: 'create', name: value.trim() }
    : selection === 'directory' ? { kind: 'directory', path: value.trim() } : { kind: 'existing', worktreeId: selection };
  const valid = target.kind === 'existing' ? choices.some(checkout => checkout.worktree?.id === target.worktreeId) : Boolean(value.trim());
  const submit = async (action?: 'retry' | 'cancel') => {
    if (submitting.current || busyReason || (action ? !saved : !valid)) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const signature = JSON.stringify([sourceCheckoutId, target]);
      if (!action && receipt.current?.target !== signature) receipt.current = { target: signature, id: createUuid() };
      const body = action ? { requestId: saved!.requestId, action } : { requestId: receipt.current!.id, sourceCheckoutId, target };
      const response = await fetch(apiPath(`/api/sessions/${encodeURIComponent(session.id)}/worktree`), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not switch worktrees.');
      onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not switch worktrees.');
    } finally {
      await controls.refresh().finally(() => { submitting.current = false; setBusy(false); });
    }
  };
  return <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs" aria-labelledby={titleId}>
    <DialogTitle id={titleId}>Use worktree</DialogTitle>
    <DialogContent><Stack spacing={2} sx={{ pt: 1 }}>
      {pending ? <Alert severity={saved.state === 'failed' ? 'error' : 'info'}>{saved.error
        || (saved.state === 'bound' ? 'Worktree selected. Starting the continuation.' : 'Worktree switch requested.')}</Alert> : <>
        <TextField select label="Destination" value={selection} disabled={busy} onChange={event => {
          setSelection(event.target.value); setValue(''); setError('');
        }}>
          {choices.map(checkout => <MenuItem key={checkout.id} value={checkout.worktree!.id}>{worktreeName(checkout.worktree!, checkout.branch)}</MenuItem>)}
          <MenuItem value="create">Create a worktree</MenuItem>
          <MenuItem value="directory">Use an existing directory</MenuItem>
        </TextField>
        {selection === 'create' || selection === 'directory' ? <TextField autoFocus fullWidth disabled={busy}
          label={selection === 'create' ? 'Worktree name' : 'Worktree directory'} value={value}
          slotProps={{ htmlInput: { maxLength: selection === 'create' ? MAX_WORKTREE_NAME_LENGTH : 4096 } }}
          onChange={event => { setValue(event.target.value); setError(''); }} /> : null}
        <Typography variant="body2" color="text.secondary">{selection === 'create' ? 'The new worktree starts at the current commit. ' : ''}Edits stay in their current directory.</Typography>
      </>}
      {busyReason && <Typography variant="body2">{busyReason}</Typography>}
      {error && error !== saved?.error && <Alert severity="error">{error}</Alert>}
    </Stack></DialogContent>
    <DialogActions>
      <Button onClick={onClose} disabled={busy}>Close</Button>
      {pending && saved.state !== 'bound' && <Button disabled={busy || Boolean(busyReason)} onClick={() => void submit('cancel')}>Cancel request</Button>}
      {pending ? saved.state === 'failed' && <Button disabled={busy || Boolean(busyReason)} onClick={() => void submit('retry')}>Retry switch</Button>
        : <Button variant="contained" disabled={busy || Boolean(busyReason) || !valid} onClick={() => void submit()}>Use worktree</Button>}
    </DialogActions>
  </Dialog>;
}
