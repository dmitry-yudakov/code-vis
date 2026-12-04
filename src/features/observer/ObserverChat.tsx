'use client';

import { useEffect, useId, useRef } from 'react';
import Link from 'next/link';
import Alert from '@mui/material/Alert';
import Avatar from '@mui/material/Avatar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { ProviderLogo } from '@/features/agents/ProviderLogo';
import { ShellIcon } from '@/features/shell/ShellIcon';
import { workspaceHref } from '@/features/shell/workspaceLocation';
import { PROVIDER_LABELS } from '@/shared/participants';
import type { AgentProvider, ArenaMachineSnapshot, ModelSelection, ProviderHealth } from '@/shared/types';
import { observerActionLabel } from './observerActions';
import type { useObserver } from './useObserver';

const messageTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export function ObserverChat({ observer, machines, localMachineId, visible, compact, docked, voiceActive, provider, health, selection,
  onProvider, onClose, stopVoice }: {
  observer: ReturnType<typeof useObserver>; machines: ArenaMachineSnapshot[]; localMachineId?: string;
  visible: boolean; compact: boolean; docked: boolean; voiceActive: boolean;
  provider: AgentProvider; health?: ProviderHealth; selection: ModelSelection; onProvider(provider: AgentProvider): void;
  onClose(): void; stopVoice(): void;
}) {
  const transcript = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const providerId = useId();
  const providerInfoId = useId();
  const { delivery, actionPreview } = observer;
  const ready = Boolean(health?.available);
  const canSend = ready && !observer.busy && !voiceActive;
  const ask = () => { if (canSend) void observer.ask(observer.draft, provider, selection); };
  useEffect(() => {
    if (visible && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [visible, observer.messages]);

  return <Box id="deputy-chat" component={docked ? 'section' : 'aside'} aria-label={docked ? 'Chat' : undefined}
    aria-labelledby={docked ? undefined : titleId} hidden={!visible}
    sx={{ gridArea: 'chat', minWidth: 0, minHeight: 0, display: visible ? 'flex' : 'none', flexDirection: 'column',
      borderLeft: compact ? 0 : 1, borderColor: 'divider', bgcolor: 'background.paper' }}>
    {!docked && <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, py: 1.25, borderBottom: 1, borderColor: 'divider' }}>
      <ShellIcon name="conversation" />
      <Typography id={titleId} component="h2" variant="subtitle2">Chat</Typography>
    </Stack>}
    <Box ref={transcript} aria-label="Deputy conversation" role="log" tabIndex={0} sx={{ flex: 1, overflowY: 'auto', minHeight: 40, p: 2 }}>
      {!observer.messages.length && <Typography variant="body2" color="text.secondary">
        Ask for a briefing or send a follow-up to a session.
      </Typography>}
      {observer.messages.map((message, index) => {
        const isUser = message.role === 'user';
        return <Stack key={`${message.at}:${index}`} direction="row" spacing={1.25} sx={{ mb: 2 }}>
          <Avatar aria-hidden sx={{ width: 32, height: 32, fontSize: 12, bgcolor: isUser ? 'action.selected' : 'primary.main',
            color: isUser ? 'text.primary' : 'primary.contrastText' }}>
            {isUser ? 'You' : <ShellIcon name="radio" />}
          </Avatar>
          <Box sx={{ minWidth: 0 }}>
            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <Typography component="span" variant="subtitle2">{isUser ? 'You' : 'Deputy'}</Typography>
              {message.source === 'live' && <Chip size="small" variant="outlined" label="Live" sx={{ height: 19 }} />}
              {isUser && message.source && message.source !== 'text' && <Box component="span" role="img" aria-label="Spoken message"
                sx={{ display: 'flex', color: 'text.secondary', '& .shell-icon': { width: 14, height: 14 } }}><ShellIcon name="microphone" /></Box>}
              <Typography component="time" dateTime={new Date(message.at).toISOString()} variant="caption" color="text.secondary">
                {messageTime.format(message.at)}
              </Typography>
            </Stack>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{message.text}</Typography>
            {message.result && <>
              <Typography variant="caption" color="text.secondary">
                {message.result.included}/{message.result.total} sessions in this briefing
              </Typography>
              <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.5 }}>
                {message.result.mentions.map(target => {
                  const machine = machines.find(entry => entry.machine.id === target.machineId);
                  const session = machine?.sessions.find(entry => entry.id === target.sessionId);
                  return <Chip key={`${target.machineId}:${target.sessionId}`} component={Link} prefetch={false} onClick={onClose}
                    href={workspaceHref(target, localMachineId)} clickable size="small" color="primary" variant="outlined"
                    label={session ? `# ${session.title}` : 'Open session'} sx={{ maxWidth: '100%' }} />;
                })}
              </Stack>
            </>}
          </Box>
        </Stack>;
      })}
    </Box>
    <Stack spacing={1} sx={{ flexShrink: docked ? 1 : 0, overflowY: docked ? 'auto' : undefined,
      p: 1.5, borderTop: 1, borderColor: 'divider' }}>
      {delivery && <Alert severity="info" icon={false} sx={{ flexShrink: 0, maxHeight: '35dvh', overflowY: 'auto' }}>
        <Typography variant="subtitle2">{delivery.title}</Typography>
        <Typography variant="caption">{delivery.mode} · {delivery.modelSelection.model ?? 'Default model'}{delivery.modelSelection.effort ? ` · ${delivery.modelSelection.effort}` : ''}</Typography>
        {delivery.attempted
          ? <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', my: 1 }}>{delivery.text}</Typography>
          : <TextField label="Message to session" multiline fullWidth size="small" maxRows={5} sx={{ my: 1 }}
            value={delivery.text} disabled={observer.busy || voiceActive}
            slotProps={{ htmlInput: { maxLength: 8000 } }} onChange={event => observer.editDelivery(event.target.value)} />}
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
          <Button disabled={observer.busy || !delivery.text.trim()} variant="contained" onClick={() => { stopVoice(); void observer.confirm(delivery); }}>{delivery.attempted ? 'Retry send' : 'Send follow-up'}</Button>
          {delivery.attempted
            ? <Button disabled={observer.busy || voiceActive} onClick={() => void observer.check()}>Check delivery</Button>
            : <Button disabled={observer.busy || voiceActive} onClick={() => { observer.cancel(); }}>Cancel message</Button>}
          <Button component={Link} prefetch={false} href={workspaceHref(delivery, localMachineId)} onClick={onClose}>Open session</Button>
        </Stack>
      </Alert>}
      {actionPreview && <Alert severity="warning" icon={false} sx={{ flexShrink: 0, maxHeight: '40dvh', overflowY: 'auto' }}>
        <Typography variant="subtitle2">{actionPreview.title}</Typography>
        <Typography variant="subtitle2">{actionPreview.manualPermission ? 'Review approval' : observerActionLabel(actionPreview)}</Typography>
        {actionPreview.permission && <>
          <Typography>{actionPreview.permission.tool}</Typography>
          <Typography component="pre" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'monospace' }}>{actionPreview.permission.detail}</Typography>
        </>}
        {actionPreview.action.kind === 'edit-queued' && <>
          <Box component="details"><Box component="summary">Original message</Box><Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{actionPreview.original?.text}</Typography></Box>
          <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', my: 1 }}>{actionPreview.action.text}</Typography>
        </>}
        {actionPreview.action.kind === 'cancel-turn' && <Typography>Stop this running or queued turn. Changes already made are kept.</Typography>}
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
          <Button variant="contained" disabled={observer.busy} onClick={() => { stopVoice(); void observer.confirmAction({ expectedPreview: actionPreview }); }}>{observerActionLabel(actionPreview)}</Button>
          {actionPreview.manualPermission && <Button color="error" disabled={observer.busy}
            onClick={() => { stopVoice(); void observer.confirmAction({ expectedPreview: actionPreview, decision: 'deny' }); }}>Deny request</Button>}
          <Button disabled={observer.busy || (voiceActive && !actionPreview.manualPermission)} onClick={() => { observer.cancel(); }}>Discard preview</Button>
          <Button component={Link} prefetch={false} href={workspaceHref(actionPreview.action, localMachineId)} onClick={onClose}>Open session</Button>
        </Stack>
      </Alert>}
      {observer.error && <Alert severity="error">{observer.error}</Alert>}
      {!ready && <Alert severity="warning">{health?.message || 'Provider unavailable. Choose another provider or open Machine settings.'}</Alert>}
      <Box component="form" onSubmit={event => { event.preventDefault(); ask(); }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <TextField label="Message Deputy" size="small" multiline fullWidth maxRows={4} value={observer.draft}
            disabled={observer.busy || voiceActive} slotProps={{ htmlInput: { maxLength: 8000 } }}
            onChange={event => observer.edit(event.target.value)} onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); ask(); }
            }} />
          <Tooltip title="Send message"><span>
            <IconButton type="submit" color="primary" aria-label="Send message" disabled={!canSend || !observer.draft.trim()}>
              <ShellIcon name="arrowUp" />
            </IconButton>
          </span></Tooltip>
        </Stack>
        <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center', mt: 1 }}>
          <TextField id={providerId} select label="Provider" size="small" value={provider} disabled={observer.busy || voiceActive}
            slotProps={{ select: { 'aria-describedby': providerInfoId } }}
            onChange={event => onProvider(event.target.value as AgentProvider)}>
            {(['claude', 'codex'] as const).map(value => <MenuItem key={value} value={value}>
              <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <ProviderLogo provider={value} />{PROVIDER_LABELS[value]}
              </Box>
            </MenuItem>)}
          </TextField>
          <Button size="small" disabled={!canSend} onClick={() => void observer.ask('What needs me?', provider, selection)}>Briefing</Button>
          {observer.nextOffset !== undefined && <Button size="small" disabled={!canSend}
            onClick={() => void observer.ask('Show more', provider, selection)}>More sessions</Button>}
        </Stack>
        <Typography id={providerInfoId} component="div" variant="caption" color="text.secondary" sx={{ mt: 0.75 }}>
          {selection.model ?? 'Default model'}{selection.effort ? ` · ${selection.effort}` : ''} · Text and Local voice share session excerpts with {PROVIDER_LABELS[provider]}.
        </Typography>
      </Box>
    </Stack>
  </Box>;
}
