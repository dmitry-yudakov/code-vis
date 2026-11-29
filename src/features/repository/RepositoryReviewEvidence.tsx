'use client';

import { useState } from 'react';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import ListItemButton from '@mui/material/ListItemButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { GitImportEdge } from '@/shared/gitChangeGraph';
import type { GitChangedFile } from '@/shared/types';
import { ShellIcon } from '@/features/shell/ShellIcon';
import { areaLabel, insideReviewFocus, reviewAreaLinks, type ReviewFocus } from './repositoryReviewModel';

export interface ReviewEvidenceProps {
  edges: GitImportEdge[];
  files: ReadonlyMap<string, GitChangedFile>;
  onFocus(focus: ReviewFocus): void;
  onSource?(path: string, line?: number): void;
}

function EvidenceRows({ edges, files, onFocus, onSource }: ReviewEvidenceProps) {
  const endpoint = (path: string, line?: number) => {
    const label = line ? `${path}:${line}` : path;
    const changed = files.has(path);
    const action = changed ? () => onFocus({ kind: 'file', path }) : onSource ? () => onSource(path, line) : undefined;
    return action ? <Link component="button" type="button" underline="hover" onClick={action}
      aria-label={`${changed ? 'Trace' : 'Open source for'} ${label}`} sx={{ font: 'inherit', textAlign: 'left', overflowWrap: 'anywhere' }}>{label}</Link>
      : <span>{label}</span>;
  };
  return <Stack component="ul" spacing={0.75} sx={{ listStyle: 'none', m: 0, pl: 1, borderLeft: 1, borderColor: 'divider' }}>
    {edges.map(edge => <Box component="li" key={JSON.stringify([edge.from, edge.to])}
      sx={{ typography: 'caption', overflowWrap: 'anywhere' }}>
      <div>{endpoint(edge.from, edge.line)} → {endpoint(edge.to)}</div>
      <Typography component="div" variant="caption" color="text.secondary"><code>{edge.specifier}</code>
        {!files.has(edge.from) || !files.has(edge.to) ? ' · unchanged context' : ''}</Typography>
    </Box>)}
  </Stack>;
}

export function ReviewAreaEvidence({ visible, ...props }: ReviewEvidenceProps & { visible: boolean }) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const groups = reviewAreaLinks(props.edges, props.files);
  return <Box component="section" aria-label="Imports between changed areas" hidden={!visible}>
    <Typography component="h3" variant="subtitle2" sx={{ mb: 0.75 }}>Imports between changed areas</Typography>
    {groups.length ? groups.map(group => {
      const open = expanded.has(group.id);
      return <Box key={group.id} sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <ListItemButton component="button" type="button" aria-expanded={open}
          aria-label={`${areaLabel(group.from)} imports ${areaLabel(group.to)}, ${group.edges.length} confirmed ${group.edges.length === 1 ? 'link' : 'links'}`}
          onClick={() => setExpanded(current => {
            const next = new Set(current);
            if (next.has(group.id)) next.delete(group.id);
            else next.add(group.id);
            return next;
          })} sx={{ width: '100%', gap: 0.75, textAlign: 'left', py: 0.65, px: 0.5 }}>
          <ShellIcon name={open ? 'chevronDown' : 'chevronRight'} />
          <Typography component="span" variant="body2" sx={{ flex: 1, overflowWrap: 'anywhere' }}>{areaLabel(group.from)} → {areaLabel(group.to)}</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>{group.edges.length} {group.edges.length === 1 ? 'link' : 'links'}</Typography>
        </ListItemButton>
        {open && <Box sx={{ mx: 1, my: 0.75 }}><EvidenceRows {...props} edges={group.edges} /></Box>}
      </Box>;
    }) : <Typography variant="body2" color="text.secondary">No supported imports confirmed between changed areas.</Typography>}
  </Box>;
}

export function ReviewFocusEvidence({ focus, showContext, ...props }: ReviewEvidenceProps & { focus: ReviewFocus; showContext: boolean }) {
  const inbound: GitImportEdge[] = [];
  const outbound: GitImportEdge[] = [];
  const within: GitImportEdge[] = [];
  for (const edge of props.edges) {
    if (!showContext && (!props.files.has(edge.from) || !props.files.has(edge.to))) continue;
    const from = insideReviewFocus(focus, edge.from);
    const to = insideReviewFocus(focus, edge.to);
    if (from && to) within.push(edge);
    else if (from) outbound.push(edge);
    else if (to) inbound.push(edge);
  }
  return <Stack spacing={0.75} component="section" aria-label="Direct imports">
    {[
      { label: 'Incoming imports', edges: inbound },
      { label: 'Outgoing imports', edges: outbound },
      { label: 'Imports within this area', edges: within },
    ].filter(group => group.edges.length).map(group => <Box key={group.label}>
      <Typography component="h4" variant="subtitle2" sx={{ mb: 0.5 }}>{group.label}</Typography>
      <EvidenceRows {...props} edges={group.edges} />
    </Box>)}
    {!inbound.length && !outbound.length && !within.length &&
      <Typography variant="body2" color="text.secondary">No supported imports confirmed in this view.</Typography>}
  </Stack>;
}
