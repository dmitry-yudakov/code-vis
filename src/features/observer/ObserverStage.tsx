'use client';

import { useMemo, type ReactNode } from 'react';
import Link from 'next/link';
import Avatar from '@mui/material/Avatar';
import Badge from '@mui/material/Badge';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { ProviderLogo } from '@/features/agents/ProviderLogo';
import { arenaSessionState, type ArenaSessionState } from '@/features/arena/arenaModel';
import { useArenaNow } from '@/features/arena/useArenaNow';
import { ShellIcon } from '@/features/shell/ShellIcon';
import { workspaceHref } from '@/features/shell/workspaceLocation';
import { PROVIDER_LABELS } from '@/shared/participants';
import type { ArenaMachineSnapshot, RunDescriptor } from '@/shared/types';
import type { ObserverPermissionTarget } from './observerActions';

const status: Record<ArenaSessionState, { label: string; color: 'default' | 'success' | 'info' | 'warning' | 'error' }> = {
  'needs-you': { label: 'Needs you', color: 'warning' },
  failed: { label: 'Failed', color: 'error' },
  ready: { label: 'Ready', color: 'success' },
  running: { label: 'Running', color: 'info' },
  queued: { label: 'Queued', color: 'warning' },
  idle: { label: 'Idle', color: 'default' },
  offline: { label: 'Offline', color: 'default' },
};

function stageSessions(machines: ArenaMachineSnapshot[], now: number) {
  return machines.flatMap(machine => {
    const online = machine.machine.state === 'online' && machine.snapshotFresh !== false;
    const runsBySession = new Map<string, RunDescriptor[]>();
    for (const run of machine.runs.active) {
      const sessionRuns = runsBySession.get(run.sessionId) ?? [];
      sessionRuns.push(run);
      runsBySession.set(run.sessionId, sessionRuns);
    }
    const projects = new Map(machine.projects.map(project => [project.id, project.name]));
    return machine.sessions.filter(session => !session.archivedAt && !session.benchedAt).map(session => {
      const runs = runsBySession.get(session.id) ?? [];
      const run = runs.find(run => run.state === 'needs-you') ?? runs[0];
      const provider = session.agents.find(agent => agent.id === (run?.participantId ?? session.primaryAgentId))?.provider
        ?? session.agents[0]?.provider;
      return {
        sessionId: session.id, machineId: machine.machine.id, title: session.title,
        project: projects.get(session.projectId ?? '') ?? 'No project', machine: machine.machine.label, provider,
        state: online ? arenaSessionState(session, run, now) : 'offline' as const,
        requests: online ? runs.flatMap(run => run.pendingPermissions.map(permission => ({
          runId: run.runId, requestId: permission.requestId, tool: permission.tool,
          provider: session.agents.find(agent => agent.id === permission.participantId)?.provider ?? provider,
        }))) : [],
      };
    });
  });
}

function raised(session: ReturnType<typeof stageSessions>[number]) {
  return session.requests.length > 0 || session.state === 'failed' || session.state === 'needs-you';
}

export function ObserverStage({ machines, localMachineId, compact, hidden, call, muted, speaking, caption, busy, onReview, onClose }: {
  machines: ArenaMachineSnapshot[]; localMachineId?: string; compact: boolean; hidden: boolean; call: boolean; muted: boolean;
  speaking: boolean; caption?: ReactNode; busy: boolean; onReview(target: ObserverPermissionTarget): void; onClose(): void;
}) {
  const now = useArenaNow();
  const sessions = useMemo(() => stageSessions(machines, now), [machines, now]);
  const needsAttention = sessions.filter(raised);
  const listening = sessions.filter(session => !raised(session));
  const raisedCount = needsAttention.reduce((count, session) => count + Math.max(1, session.requests.length), 0);
  return <Box component="section" aria-label="Call stage" hidden={hidden} sx={{ gridArea: 'stage', overflowY: 'auto', bgcolor: 'background.default' }}>
    <Stack spacing={compact ? 2 : 3} sx={{ maxWidth: 880, mx: 'auto', p: compact ? 2 : 3 }}>
      <Box sx={{ display: 'grid', gridTemplateColumns: call ? 'minmax(0, 3fr) minmax(0, 2fr)' : '1fr', gap: 1.5 }}>
        <Stack spacing={1.5} data-speaking={speaking || undefined}
          sx={{ alignItems: 'center', justifyContent: 'center', minHeight: compact ? 136 : 218, minWidth: 0, py: 2, px: 1, border: 1, borderColor: 'divider', borderRadius: 3,
            bgcolor: 'action.hover' }}>
          <Avatar sx={{ width: compact ? 56 : 88, height: compact ? 56 : 88, bgcolor: 'primary.main', color: 'primary.contrastText',
            outline: speaking ? '3px solid' : '0 solid', outlineColor: 'success.main', outlineOffset: 4, '& .shell-icon': { width: '48%', height: '48%' } }}>
            <ShellIcon name="radio" />
          </Avatar>
          <Typography variant="subtitle2">Deputy</Typography>
        </Stack>
        {call && <Stack spacing={1.5}
          sx={{ alignItems: 'center', justifyContent: 'center', minWidth: 0, py: 2, px: 1, border: 1, borderColor: 'divider', borderRadius: 3, bgcolor: 'action.hover' }}>
          <Avatar sx={{ width: compact ? 48 : 70, height: compact ? 48 : 70, bgcolor: 'action.selected', color: 'text.primary' }}>You</Avatar>
          <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', color: muted ? 'text.secondary' : 'text.primary' }}>
            <ShellIcon name="microphone" />
            <Typography variant="subtitle2">{muted ? 'Muted' : 'You'}</Typography>
          </Stack>
        </Stack>}
      </Box>
      {caption}
      <Box component="section" aria-labelledby="deputy-raised-hands">
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1, color: 'text.secondary' }}>
          <ShellIcon name="hand" />
          <Typography component="h2" variant="subtitle2" id="deputy-raised-hands">Raised hands · {raisedCount}</Typography>
        </Stack>
        {raisedCount === 0 && <Typography variant="body2" color="text.secondary">No sessions need you.</Typography>}
        <List disablePadding sx={{ display: 'grid', gap: 1 }}>
          {needsAttention.flatMap(session => {
            const { machineId, sessionId } = session;
            const key = `${machineId}:${sessionId}`;
            const href = workspaceHref({ machineId, sessionId }, localMachineId);
            const rows = session.requests.length ? session.requests : [undefined];
            return rows.map(request => {
              const provider = request?.provider ?? session.provider;
              const availability = request ? status['needs-you'] : status[session.state];
              return <ListItem key={request ? `${key}:${request.runId}:${request.requestId}` : key}
                sx={{ gap: 1, px: compact ? 1 : 1.5, py: 1, border: 1, borderColor: 'divider', borderRadius: 2,
                  bgcolor: 'background.paper' }}>
                {provider && <ProviderLogo provider={provider} />}
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{session.title}</Typography>
                  <Typography variant="caption" component="div" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                    {[session.project, machines.length > 1 && session.machine, provider && PROVIDER_LABELS[provider],
                      request ? `Approval: ${request.tool}` : availability.label].filter(Boolean).join(' · ')}
                  </Typography>
                </Box>
                {request ? <Button size="small" variant="outlined" color="warning" disabled={busy}
                  aria-label={`Review approval for ${session.title}: ${request.tool}`}
                  onClick={() => onReview({ machineId, sessionId, runId: request.runId, requestId: request.requestId })}>Review</Button>
                  : <Button component={Link} prefetch={false} href={href} size="small" color={availability.color === 'default' ? 'inherit' : availability.color}
                    onClick={onClose}>Open<span className="sr-only"> {session.title}</span></Button>}
              </ListItem>;
            });
          })}
        </List>
      </Box>
      <Box component="section" aria-labelledby="deputy-listening">
        <Typography component="h2" variant="subtitle2" color="text.secondary" id="deputy-listening" sx={{ mb: 1 }}>
          Listening · {listening.length}
        </Typography>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
          {listening.map(session => {
            const presence = status[session.state];
            const label = `${session.title} · ${presence.label}`;
            return <Chip key={`${session.machineId}:${session.sessionId}`} component={Link} prefetch={false}
              href={workspaceHref(session, localMachineId)} clickable onClick={onClose} size="small" variant="outlined"
              aria-label={label} title={label} label={session.title}
              icon={<Badge variant="dot" color={presence.color} overlap="circular" anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}>
                {session.provider ? <ProviderLogo provider={session.provider} /> : <ShellIcon name="conversation" />}
              </Badge>}
              sx={{ maxWidth: '100%', '& .MuiChip-icon': { ml: 1 }, '& .MuiBadge-dot': { border: '1px solid', borderColor: 'background.paper' } }} />;
          })}
        </Stack>
      </Box>
    </Stack>
  </Box>;
}
