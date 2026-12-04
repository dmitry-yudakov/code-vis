'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Popover from '@mui/material/Popover';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { ShellIcon, type ShellIconName } from '@/features/shell/ShellIcon';
import type { AgentProvider, ArenaMachineSnapshot, ModelSelection, ProviderHealth } from '@/shared/types';
import type { ObserverNewSessionAction } from '@/shared/observer';
import { ObserverChat } from './ObserverChat';
import { ObserverStage } from './ObserverStage';
import { useObserver } from './useObserver';
import { ObserverVoiceMute, runObserverVoice } from './observerVoice';
import { runObserverLiveVoice } from './observerLiveVoice';
import type { ReplyOptions } from './observerDelivery';

type VoiceMode = 'local' | 'live';
const LIVE_DISCLOSURE = 'Live voice uses the home machine’s Codex sign-in and shares audio and requested session details with OpenAI.';

function CallButton({ label, icon, active, onClick, color }: {
  label: string; icon: ShellIconName; active?: boolean; onClick(): void; color?: 'error';
}) {
  return <Tooltip title={label}>
    <IconButton aria-label={label} aria-pressed={active} onClick={onClick} color={color ?? (active ? 'primary' : 'default')}
      sx={{ width: 42, height: 42, bgcolor: color ? 'error.main' : active ? 'action.selected' : 'action.hover',
        ...(color && { color: 'error.contrastText', '&:hover': { bgcolor: 'error.dark' } }) }}>
      <ShellIcon name={icon} />
    </IconButton>
  </Tooltip>;
}

export function ObserverDialog(props: {
  open: boolean; docked: boolean; compact: boolean; location: string; machines: ArenaMachineSnapshot[]; localMachineId?: string;
  onToggleDocked?(): void;
  provider: AgentProvider; providers?: Record<AgentProvider, ProviderHealth>; selection: ModelSelection;
  onProvider(provider: AgentProvider): void; options: ReplyOptions; blockedReason?: string; onClose(): void;
  canBuildRestart: boolean; onBuildRestart(): void; onNewSession(action: ObserverNewSessionAction): void;
}) {
  const observer = useObserver({ open: props.open, machines: props.machines, localMachineId: props.localMachineId,
    options: props.options, blockedReason: props.blockedReason, onBuildRestart: () => { props.onBuildRestart(); stopVoice(); },
    onNewSession: action => { props.onNewSession(action); stopVoice(); } });
  const [voiceMode, setVoiceMode] = useState<VoiceMode>();
  const [voiceStatus, setVoiceStatus] = useState('');
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [outputMuted, setOutputMuted] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [caption, setCaption] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const [remoteSpeaking, setRemoteSpeaking] = useState(false);
  const [voiceName, setVoiceName] = useState('');
  const [connectedAt, setConnectedAt] = useState<number>();
  const [elapsed, setElapsed] = useState(0);
  const [chatChoice, setChatChoice] = useState<boolean>();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [info, setInfo] = useState<HTMLElement | null>(null);
  const voice = useRef<{ controller: AbortController; mute: ObserverVoiceMute; output: ObserverVoiceMute } | undefined>(undefined);
  const latest = useRef({ observer, props }); latest.current = { observer, props };
  const titleId = useId();
  const liveDisclosureId = useId();
  const viewButton = useRef<HTMLButtonElement>(null);
  const voiceActive = Boolean(voiceMode);
  const compact = props.compact || props.docked;
  const chatOpen = chatChoice ?? (props.docked || !props.compact);
  const health = props.providers?.[props.provider];
  const status = voiceActive && voiceMuted ? 'Microphone muted.' : voiceStatus;

  const stopVoice = () => {
    if (voice.current) setVoiceStatus('Voice stopped.');
    voice.current?.controller.abort();
    voice.current = undefined;
    setVoiceMode(undefined);
    setConnectedAt(undefined);
    setVoiceName('');
  };
  const startVoice = (mode: VoiceMode) => {
    if (voiceMode === mode || observer.busy || (mode === 'local' && !health?.available)) return;
    stopVoice();
    const current = voice.current = { controller: new AbortController(), mute: new ObserverVoiceMute(), output: new ObserverVoiceMute() };
    const { controller, mute, output } = current;
    setVoiceMode(mode);
    setVoiceMuted(false);
    setOutputMuted(false);
    setCaption('');
    setSpeaking(false);
    setRemoteSpeaking(false);
    setElapsed(0);
    const reportStatus = (text: string) => {
      if (controller.signal.aborted) return;
      setVoiceStatus(text);
      if (text === 'Listening…' || text === 'Live · Listening…') setConnectedAt(start => start ?? Date.now());
    };
    const speech = (text: string, active: boolean) => {
      if (controller.signal.aborted) return;
      setCaption(text);
      setSpeaking(active);
    };
    const connection = mode === 'live' ? runObserverLiveVoice({
      signal: controller.signal, mute, output, status: reportStatus, speech, speaking: setRemoteSpeaking,
      message: (role, text) => {
        latest.current.observer.append({ role, text, source: 'live' });
        if (role === 'assistant') setCaption(text);
      },
      preview: (value, signal) => latest.current.observer.stageLive(value, signal),
      confirm: (delivery, text, signal) => latest.current.observer.confirmLive(delivery, text, signal),
    }) : runObserverVoice({ signal: controller.signal, mute, output, status: reportStatus, voice: setVoiceName, speech,
      onText: (text, afterReadback) => latest.current.observer.ask(text, latest.current.props.provider, latest.current.props.selection, afterReadback) });
    void connection.then(result => { if (!controller.signal.aborted) setVoiceStatus(result ?? 'Voice stopped.'); }, error => {
      if (!controller.signal.aborted) setVoiceStatus(error instanceof Error ? error.message : 'Voice unavailable. Use text or retry.');
    }).finally(() => {
      if (voice.current === current) {
        voice.current = undefined; setVoiceMode(undefined); setConnectedAt(undefined); setVoiceName('');
      }
    });
  };
  useEffect(() => {
    if (!props.open) { setChatChoice(undefined); setInfo(null); setMenu(null); }
    stopVoice();
    const hidden = () => { if (document.hidden) stopVoice(); };
    document.addEventListener('visibilitychange', hidden);
    return () => { document.removeEventListener('visibilitychange', hidden); stopVoice(); };
  }, [props.open, props.location]);
  useEffect(() => {
    if (!connectedAt) return;
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - connectedAt) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [connectedAt]);
  useEffect(() => {
    if (props.open && (observer.delivery || observer.actionPreview)) setChatChoice(true);
  }, [props.open, observer.delivery, observer.actionPreview]);
  useEffect(() => {
    if (!props.open) return;
    const frame = requestAnimationFrame(() => viewButton.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [props.open, props.docked]);

  const close = () => { stopVoice(); props.onClose(); };
  const duration = [Math.floor(elapsed / 60), elapsed % 60].map(value => String(value).padStart(2, '0')).join(':');
  const viewLabel = props.docked ? 'Full screen' : 'Side panel';
  const captionInChat = props.docked && chatOpen;
  const callCaption = voiceActive && captions && caption && <Typography aria-label="Call captions" aria-live="polite" variant="body2" sx={{
    bgcolor: 'background.paper', textAlign: 'center', whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere', overflowY: 'auto',
    ...(captionInChat ? { px: 1.5, py: 0.75, maxHeight: '12dvh', borderBottom: 1 }
      : { p: 1.25, maxHeight: '23dvh', border: 1, borderRadius: 2 }),
    borderColor: 'divider',
  }}>{caption}</Typography>;
  const content = <>
    <Stack direction="row" spacing={props.docked ? 0.5 : 1} sx={{ alignItems: 'center', px: compact ? 1.5 : 2.5, py: 1, minHeight: 54,
      borderBottom: 1, borderColor: 'divider', bgcolor: 'background.paper' }}>
      <ShellIcon name="radio" />
      <Typography id={titleId} component={props.docked ? 'h2' : 'h1'} variant="h6">Deputy</Typography>
      {voiceMode && <Chip size="small" color={connectedAt ? 'success' : 'default'} variant="outlined"
        label={`${voiceMode === 'live' ? 'Live' : 'Local'}${connectedAt ? ` · ${duration}` : ''}`} />}
      <Box sx={{ flex: 1 }} />
      <Tooltip title="Voice information">
        <IconButton aria-label="Voice information" aria-expanded={Boolean(info)} onClick={event => setInfo(event.currentTarget)}>
          <ShellIcon name="info" />
        </IconButton>
      </Tooltip>
      <Popover anchorEl={info} open={Boolean(info)} onClose={() => setInfo(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}>
        <Stack spacing={1} sx={{ p: 2, maxWidth: 320 }}>
          <Typography variant="body2">{LIVE_DISCLOSURE}</Typography>
          <Typography variant="body2">Local voice transcribes on the home machine and shares session excerpts with the selected provider.</Typography>
          {voiceName && <Typography variant="body2">Local playback: {voiceName}</Typography>}
        </Stack>
      </Popover>
      {props.canBuildRestart && <>
        <Tooltip title="Deputy actions">
          <IconButton aria-label="Deputy actions" aria-haspopup="menu" aria-expanded={Boolean(menu)} onClick={event => setMenu(event.currentTarget)}>
            <ShellIcon name="ellipsis" />
          </IconButton>
        </Tooltip>
        <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}>
          <MenuItem disabled={observer.busy} onClick={() => { setMenu(null); stopVoice(); props.onBuildRestart(); }}>Build &amp; restart CodeAI</MenuItem>
        </Menu>
      </>}
      {props.onToggleDocked && <Tooltip title={viewLabel}>
        <IconButton ref={viewButton} aria-label={viewLabel} onClick={props.onToggleDocked}>
          <ShellIcon name={props.docked ? 'maximize' : 'restore'} />
        </IconButton>
      </Tooltip>}
      <Tooltip title="Close Deputy">
        <IconButton aria-label="Close Deputy" onClick={close}><ShellIcon name="close" /></IconButton>
      </Tooltip>
    </Stack>
    {(status || observer.busy) && <Typography role="status" variant="caption" sx={{ px: 2, py: 0.75, color: 'text.secondary',
      bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider', overflowWrap: 'anywhere' }}>
      {status}{status && observer.busy ? ' · ' : ''}{observer.busy && 'Working…'}
    </Typography>}
    {captionInChat && callCaption}
    <Box sx={{ flex: 1, minHeight: props.docked ? 'min-content' : 0, display: 'grid',
      gridTemplateColumns: !compact && chatOpen ? 'minmax(0, 1fr) clamp(340px, 38vw, 560px)' : 'minmax(0, 1fr)',
      gridTemplateRows: props.docked ? 'minmax(180px, 1fr) auto' : 'minmax(0, 1fr) auto',
      gridTemplateAreas: compact && chatOpen ? '"chat" "controls"' : chatOpen ? '"stage chat" "controls chat"' : '"stage" "controls"' }}>
      {props.open && <ObserverStage machines={props.machines} localMachineId={props.localMachineId} compact={compact}
        hidden={compact && chatOpen} call={voiceActive} muted={voiceMuted}
        speaking={voiceActive && !outputMuted && (speaking || remoteSpeaking)} caption={captionInChat ? undefined : callCaption}
        busy={observer.busy} onClose={close} onReview={target => { setChatChoice(true); void observer.reviewPermission(target); }} />}
      <ObserverChat observer={observer} machines={props.machines} localMachineId={props.localMachineId} visible={chatOpen}
        compact={compact} docked={props.docked} voiceActive={voiceActive} provider={props.provider} health={health} selection={props.selection}
        onProvider={props.onProvider} onClose={close} stopVoice={stopVoice} />
      <Stack direction="row" spacing={0.75} useFlexGap aria-label="Call controls" role="group"
        sx={{ gridArea: 'controls', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', px: 1, pt: 1.25, pb: 'max(10px, env(safe-area-inset-bottom))',
          bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider' }}>
        {voiceActive && <>
          <CallButton label={voiceMuted ? 'Unmute microphone' : 'Mute microphone'} icon="microphone" active={voiceMuted}
            onClick={() => { if (voice.current) setVoiceMuted(voice.current.mute.toggle()); }} />
          <CallButton label={outputMuted ? 'Unmute spoken replies' : 'Mute spoken replies'} icon="headphones" active={outputMuted}
            onClick={() => { if (voice.current) setOutputMuted(voice.current.output.toggle()); }} />
          <CallButton label="Captions" icon="captions" active={captions} onClick={() => setCaptions(value => !value)} />
        </>}
        {(['local', 'live'] as const).map(mode => <Button key={mode} size="small"
          variant={voiceMode === mode ? 'contained' : 'outlined'}
          aria-pressed={voiceMode === mode} aria-label={mode === 'local' ? 'Local voice' : 'Live voice'}
          aria-describedby={mode === 'live' ? liveDisclosureId : undefined}
          disabled={voiceMode !== mode && (observer.busy || (mode === 'local' && !health?.available))}
          onClick={() => startVoice(mode)} sx={{ minWidth: 0, px: 1.1 }}>
          {mode === 'local' ? 'Local' : 'Live'}
        </Button>)}
        <CallButton label={compact && chatOpen ? 'Show stage' : 'Chat'} icon="conversation" active={chatOpen}
          onClick={() => setChatChoice(!chatOpen)} />
        {voiceActive && <CallButton label="Leave call" icon="phoneOff" color="error" onClick={stopVoice} />}
        <Typography id={liveDisclosureId} variant="caption" color="text.secondary"
          sx={{ flexBasis: '100%', textAlign: 'center' }}>Live shares audio and requested session details with OpenAI.</Typography>
      </Stack>
    </Box>
  </>;

  if (props.docked) return <Paper component="aside" className="arena-deputy-panel" aria-labelledby={titleId} square variant="elevation" elevation={0}
    sx={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, overflowY: 'auto', overflowX: 'hidden',
      borderLeft: props.compact ? 0 : 1, borderTop: props.compact ? 1 : 0, borderColor: 'divider' }}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing
        && event.currentTarget.contains(event.target as Node)) {
        event.stopPropagation();
        close();
      }
    }}>
    {content}
  </Paper>;

  return <Dialog open={props.open} onClose={close} fullScreen aria-labelledby={titleId}
    slotProps={{ paper: { sx: { overflow: 'hidden', bgcolor: 'background.default' } } }}>
    {content}
  </Dialog>;
}
