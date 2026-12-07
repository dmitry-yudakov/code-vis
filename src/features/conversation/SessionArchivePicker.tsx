'use client';

import { useRef, useState, type ReactNode } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { ArenaSessionSummary } from '@/shared/types';
import { DesktopPopover, type DesktopPopoverHandle } from '@/features/shell/DesktopPopover';
import { ShellIcon } from '@/features/shell/ShellIcon';
import type { WorkspaceRunState } from './WorkspaceTabs';

const benchedAt = (session: ArenaSessionSummary) => session.benchedAt || session.updatedAt;
const archivedAt = (session: ArenaSessionSummary) => session.archivedAt || session.updatedAt;
const archiveDay = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const archiveTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function groupByArchiveDay(sessions: ArenaSessionSummary[]) {
  const groups = new Map<string, ArenaSessionSummary[]>();
  const sorted = [...sessions].sort((left, right) => Date.parse(archivedAt(right)) - Date.parse(archivedAt(left)));
  for (const session of sorted) {
    const day = archiveDay.format(new Date(archivedAt(session)));
    const group = groups.get(day) ?? [];
    group.push(session);
    groups.set(day, group);
  }
  return [...groups];
}

/** Sessions in the header picker belong to the selected project and machine. */
export function SessionArchivePicker({ archivedSessions, benchedSessions, active, online, refreshError, onRefresh, onRestore }: {
  archivedSessions: ArenaSessionSummary[];
  benchedSessions: ArenaSessionSummary[];
  active?: {
    sessions: Pick<ArenaSessionSummary, 'id' | 'title'>[];
    value?: string;
    runs: Record<string, WorkspaceRunState>;
    unread: Record<string, number>;
    onSelect(id: string): void;
  };
  online: boolean;
  refreshError?: string;
  onRefresh(): Promise<void>;
  onRestore(session: ArenaSessionSummary): Promise<boolean>;
}) {
  const [restoring, setRestoring] = useState<string>();
  const busy = useRef(false);
  const opened = useRef(false);
  const popover = useRef<DesktopPopoverHandle>(null);
  const benchLabel = benchedSessions.length ? `Benched (${benchedSessions.length})` : undefined;
  const current = active?.sessions.find(session => session.id === active.value);
  const status = current && active?.runs[current.id]?.status;
  const compactTitle = current?.title || benchLabel || 'Sessions';
  const triggerLabel = active ? (benchLabel && !current ? `${benchLabel} and archived sessions` : 'Session') : 'Benched and archived sessions';

  async function restore(session: ArenaSessionSummary) {
    if (busy.current || !online) return;
    busy.current = true;
    setRestoring(session.id);
    try {
      if (await onRestore(session) && opened.current) popover.current?.close();
    } finally {
      busy.current = false;
      setRestoring(undefined);
    }
  }

  function sessionRow(session: ArenaSessionSummary, secondary: ReactNode) {
    const action = session.benchedAt ? 'Resume' : 'Restore';
    return <ListItem key={session.id} disableGutters sx={{ gap: 1, alignItems: 'flex-start' }}>
      <ListItemText primary={session.title} secondary={secondary}
        slotProps={{ primary: { sx: { overflowWrap: 'anywhere' } } }} />
      <Button size="small" aria-label={`${action} ${session.title}`} disabled={!online || Boolean(restoring)}
        onClick={() => void restore(session)} sx={{ flexShrink: 0, mt: 0.5 }}>
        {restoring === session.id ? (session.benchedAt ? 'Resuming…' : 'Restoring…') : action}
      </Button>
    </ListItem>;
  }

  return <DesktopPopover key={active ? 'compact' : 'desktop'} control={popover}
    className="session-archive-menu" label={triggerLabel} icon={!active}
    description={current ? [current.title, status, benchLabel].filter(Boolean).join(' · ') : !active ? benchLabel : undefined}
    summary={<>{active && <span className="session-selector-title">{compactTitle}</span>}
      <ShellIcon name="chevronDown" /></>} placement="bottom-end" width={400}
    onOpenChange={open => { opened.current = open; if (open) void onRefresh(); }}>
    {close => <Box component="section" aria-label="Project sessions">
      {active && <>
        <Typography variant="subtitle2">Active sessions</Typography>
        {!active.sessions.length && <Typography variant="body2" color="text.secondary">No active sessions</Typography>}
        <List dense disablePadding component="div" role="listbox" aria-label="Active sessions">
          {active.sessions.map(session => {
            const detail = [active.runs[session.id]?.status, active.unread[session.id] ? `${active.unread[session.id]} unread` : undefined]
              .filter(Boolean).join(' · ');
            return <ListItemButton key={session.id} component="button" role="option" selected={session.id === active.value}
              aria-selected={session.id === active.value} aria-label={detail ? `${session.title} — ${detail}` : session.title}
              onClick={() => { close(); active.onSelect(session.id); }} sx={{ width: '100%', borderRadius: 1 }}>
              <ListItemText primary={session.title} secondary={detail || undefined}
                slotProps={{ primary: { sx: { overflowWrap: 'anywhere' } } }} />
            </ListItemButton>;
          })}
        </List>
      </>}
      {refreshError && <Alert severity="error" action={<Button onClick={() => void onRefresh()}>Retry</Button>}>{refreshError}</Alert>}
      {!online && <Typography role="status" variant="body2" color="text.secondary">This machine is offline.</Typography>}
      {benchLabel && <>
        <Typography variant="subtitle2">{benchLabel}</Typography>
        <List dense disablePadding>
          {[...benchedSessions].sort((left, right) => Date.parse(benchedAt(right)) - Date.parse(benchedAt(left)))
            .map(session => sessionRow(session, `Benched ${new Date(benchedAt(session)).toLocaleString()}`))}
        </List>
      </>}
      <Typography component="h2" variant="subtitle2" sx={{ mb: 1 }}>Project archive</Typography>
      {archivedSessions.length ? <Stack spacing={1}>
        {groupByArchiveDay(archivedSessions).map(([day, sessions]) => <Box key={day}>
          <Typography component="h3" variant="subtitle2" sx={{ px: 1, py: 0.5, borderRadius: 1, bgcolor: 'action.hover' }}>
            {day}
          </Typography>
          <List dense disablePadding aria-label={day}>
            {sessions.map(session => {
              const timestamp = archivedAt(session);
              return sessionRow(session, <time dateTime={timestamp}>{archiveTime.format(new Date(timestamp))}</time>);
            })}
          </List>
        </Box>)}
      </Stack> : <Typography variant="body2" color="text.secondary">No archived sessions</Typography>}
    </Box>}
  </DesktopPopover>;
}
