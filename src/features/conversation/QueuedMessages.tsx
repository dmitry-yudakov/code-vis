'use client';

import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import { MAX_MESSAGE_TEXT_CHARS } from '@/shared/limits';
import { ShellIcon } from '@/features/shell/ShellIcon';

/** Edits a queued message's text; the edit is kept until saved or cancelled. */
export function QueuedMessageEditor({ text: initial, queued, onSave, onClose }: {
  text: string;
  queued: boolean;
  onSave(text: string, expectedText: string): Promise<void>;
  onClose(): void;
}) {
  const [original] = useState(initial);
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  return <Box component="form" sx={{ display: 'grid', gap: 1, my: 1 }} onSubmit={async event => {
    event.preventDefault();
    if (saving || !text.trim()) return;
    setSaving(true); setError(undefined);
    try { await onSave(text.trim(), original); onClose(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save. Your edit is kept.'); }
    finally { setSaving(false); }
  }}>
    <TextField autoFocus fullWidth multiline minRows={3} maxRows={12} label="Queued message" value={text} disabled={saving}
      slotProps={{ htmlInput: { maxLength: MAX_MESSAGE_TEXT_CHARS } }}
      onChange={event => setText(event.target.value)} />
    <Box sx={{ display: 'flex', gap: 1 }}>
      <Button type="submit" variant="contained" disabled={saving || !text.trim() || !queued}>{saving ? 'Saving…' : 'Save message'}</Button>
      <Button type="button" disabled={saving} onClick={onClose}>Cancel edit</Button>
    </Box>
    {!queued && <Alert severity="warning">This turn has started. Your edit has not been sent.</Alert>}
    {error && <Alert severity="error">{error}</Alert>}
  </Box>;
}

export interface QueuedMessageItem {
  id: string;
  text: string;
  /** False once the turn has left the queue while its edit is still open. */
  queued: boolean;
  editing: boolean;
  onEditingChange?(editing: boolean): void;
  onSave?(text: string, expectedText: string): Promise<void>;
  onSteer?(): Promise<void>;
  onRemove?(): Promise<void>;
}

/** Same-session follow-ups waiting for the active turn, kept above the composer instead of in the transcript. */
export function QueuedMessages({ items }: { items: QueuedMessageItem[] }) {
  if (!items.length) return null;
  return <Paper component="ul" variant="outlined" className="queued-messages" aria-label="Queued messages">
    {items.map(item => <QueuedMessageRow key={item.id} item={item} />)}
  </Paper>;
}

function QueuedMessageRow({ item }: { item: QueuedMessageItem }) {
  const [action, setAction] = useState<'steer' | 'remove'>();
  const [error, setError] = useState<string>();
  const run = async (kind: 'steer' | 'remove', perform: () => Promise<void>) => {
    setError(undefined); setAction(kind);
    try { await perform(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'The queued message could not be updated.'); }
    finally { setAction(undefined); }
  };
  if (item.editing && item.onSave && item.onEditingChange) {
    const close = item.onEditingChange;
    return <li className="queued-message editing">
      <QueuedMessageEditor text={item.text} queued={item.queued} onSave={item.onSave} onClose={() => close(false)} />
    </li>;
  }
  const busy = Boolean(action) || !item.queued;
  return <li className="queued-message">
    <div className="queued-message-row">
      <span className="queued-message-label">Queued</span>
      <span className="queued-message-text" title={item.text}>{item.text}</span>
      {item.onSteer && <Tooltip title="Send to the active turn now">
        <span><Button type="button" size="small" disabled={busy} onClick={() => void run('steer', item.onSteer!)}>{action === 'steer' ? 'Steering…' : 'Steer'}</Button></span>
      </Tooltip>}
      {item.onSave && item.onEditingChange && <Tooltip title="Edit message">
        <span><IconButton type="button" size="small" aria-label="Edit message" disabled={busy} onClick={() => item.onEditingChange!(true)}><ShellIcon name="edit" /></IconButton></span>
      </Tooltip>}
      {item.onRemove && <Tooltip title="Remove from queue">
        <span><IconButton type="button" size="small" aria-label="Remove queued message" disabled={busy} onClick={() => void run('remove', item.onRemove!)}>×</IconButton></span>
      </Tooltip>}
    </div>
    {error && <Alert severity="error">{error}</Alert>}
  </li>;
}
