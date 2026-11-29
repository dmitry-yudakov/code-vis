'use client';

import { useEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import ListItemButton from '@mui/material/ListItemButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { GitChangeGraph } from '@/shared/gitChangeGraph';
import type { GitChangedFile } from '@/shared/types';

function FileNode({ path, change, selected, onClick, reviewList }: {
  path: string;
  change?: GitChangedFile;
  selected: boolean;
  onClick(): void;
  reviewList?: boolean;
}) {
  const separator = path.lastIndexOf('/');
  return <ListItemButton component="button" type="button" title={path}
    aria-label={`${reviewList ? 'Review' : change ? 'Open diff for' : 'Open source for'} ${path}`}
    aria-description={change?.previousPath ? `${change.status}, from ${change.previousPath}` : change?.status || 'unchanged'}
    aria-pressed={reviewList ? selected : undefined} selected={selected} onClick={onClick}
    sx={{ width: '100%', minWidth: 0, alignItems: 'start', gap: 1, borderRadius: 1, border: 1,
      borderColor: change ? 'primary.main' : 'divider', textAlign: 'left', py: 0.65, px: 1 }}>
    <Box component="span" sx={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>
      <Typography component="span" variant="body2" sx={{ display: 'block', fontWeight: change ? 700 : 500 }}>{path.slice(separator + 1)}</Typography>
      {separator >= 0 && <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>{path.slice(0, separator)}</Typography>}
      {change?.previousPath && <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>From {change.previousPath}</Typography>}
    </Box>
    <Typography component="span" variant="caption" sx={{ color: change ? 'primary.main' : 'text.secondary' }}>
      {change?.status || 'unchanged'}
    </Typography>
  </ListItemButton>;
}

function Graph({ graph, selectedPath, onChange, onSource }: {
  graph: GitChangeGraph;
  selectedPath?: string;
  onChange(file: GitChangedFile): void;
  onSource(path: string, line?: number): void;
}) {
  const degree = new Map<string, number>();
  for (const { from, to } of graph.edges) {
    degree.set(from, (degree.get(from) || 0) + 1);
    degree.set(to, (degree.get(to) || 0) + 1);
  }
  const changes = new Map(graph.files.map(file => [file.path, file]));
  const current = (selectedPath && changes.get(selectedPath))
    || graph.files.reduce((focus, file) => (degree.get(file.path) || 0) > (degree.get(focus.path) || 0) ? file : focus);
  const incoming = graph.edges.filter(edge => edge.to === current.path);
  const outgoing = graph.edges.filter(edge => edge.from === current.path);

  return <>
    <Typography component="h3" variant="subtitle2">Changed files ({graph.files.length})</Typography>
    <Stack component="nav" aria-label="Changed files in graph" spacing={0.5} useFlexGap
      sx={{ maxHeight: 144, overflowY: 'auto', pr: 0.5, py: 0.25, '& > *': { flexShrink: 0 } }}>
      {graph.files.map(file => <FileNode key={file.path} path={file.path} change={file} selected={file.path === current.path}
        reviewList onClick={() => onChange(file)} />)}
    </Stack>
    <Stack component="section" aria-label="Direct imports" spacing={0.75}
      sx={{ p: 1.25, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }}>
      <FileNode path={current.path} change={current} selected={current.path === selectedPath} onClick={() => onChange(current)} />
      {current.status === 'deleted' ? <Typography variant="caption" color="text.secondary">Deleted file. Open its diff to see removed lines.</Typography>
        : !incoming.length && !outgoing.length && <Typography variant="caption" color="text.secondary">No supported direct imports found for this file.</Typography>}
      {[{ edges: incoming, inbound: true }, { edges: outgoing, inbound: false }].map(({ edges, inbound }) => edges.length > 0 &&
        <Stack key={String(inbound)} spacing={0.75}>
          <Typography component="h3" variant="caption" sx={{ pt: 0.5, fontWeight: 700 }}>
            {inbound ? '↑ Import this file' : '↓ This file imports'}
          </Typography>
          {edges.map(edge => {
            const path = inbound ? edge.from : edge.to;
            const change = changes.get(path);
            return <Box key={path} sx={{ borderLeft: 1, borderColor: 'divider', pl: 1, ml: 0.5 }}>
              <FileNode path={path} change={change} selected={false}
                onClick={() => change ? onChange(change) : onSource(path, inbound ? edge.line : undefined)} />
              <Typography component="p" variant="caption" color="text.secondary" title={`${edge.from}:${edge.line}`}
                sx={{ mt: 0.25, overflowWrap: 'anywhere' }}>
                <code>{edge.from.split('/').at(-1)}:{edge.line}</code> · <code>{edge.specifier}</code>
              </Typography>
            </Box>;
          })}
        </Stack>
      )}
    </Stack>
  </>;
}

export function RepositoryChangeGraph({ checkoutId, apiBase, visible, revision, selectedPath, onChange, onSource }: {
  checkoutId: string;
  apiBase: string;
  visible: boolean;
  revision: number;
  selectedPath?: string;
  onChange(file: GitChangedFile): void;
  onSource(path: string, line?: number): void;
}) {
  const [graph, setGraph] = useState<GitChangeGraph>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    const query = new URLSearchParams({ checkoutId });
    void fetch(`${apiBase}/repository/change-graph?${query}`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const data = await response.json() as { graph?: GitChangeGraph; error?: string };
        if (!response.ok || !data.graph) throw new Error(data.error || 'Could not read connected changes.');
        if (!controller.signal.aborted) setGraph(data.graph);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not read connected changes.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [apiBase, checkoutId, visible, revision, retry]);

  return <Stack component="section" aria-label="Connected change review" spacing={1} sx={{ p: 1.25 }}>
    <Box>
      <Typography component="h2" variant="subtitle2">Working tree import graph</Typography>
      <Typography component="p" variant="caption" color="text.secondary">
        Static relative imports and re-exports with unique JS/TS targets
      </Typography>
    </Box>
    {loading && <LinearProgress aria-label="Reading import graph" />}
    {error ? <Alert severity="error" action={<Button size="small" onClick={() => setRetry(value => value + 1)}>Try again</Button>}>{error}</Alert>
      : graph && <>
        {graph.files.length > 0 && <Box component="details">
          <Typography component="summary" variant="caption" color={graph.notices.length ? 'warning.main' : 'text.secondary'}
            sx={{ display: 'list-item', cursor: 'pointer' }}>
            {graph.notices.length ? 'Partial import coverage' : 'Import coverage'}
          </Typography>
          <Stack spacing={0.5} sx={{ pl: 1.25, pt: 0.5 }}>
            {graph.notices.map(notice => <Typography key={notice} component="p" variant="caption">{notice}</Typography>)}
            <Typography component="p" variant="caption" color="text.secondary">
              Calls, aliases, dynamic imports and relationships from removed code are outside this view.
            </Typography>
          </Stack>
        </Box>}
        {graph.files.length ? <Graph graph={graph} selectedPath={selectedPath} onChange={onChange} onSource={onSource} />
          : <Typography variant="body2" color="text.secondary">No uncommitted changes.</Typography>}
      </>}
  </Stack>;
}
