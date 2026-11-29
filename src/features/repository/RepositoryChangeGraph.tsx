'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import LinearProgress from '@mui/material/LinearProgress';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import type { GitChangeGraph, GitReviewComparison } from '@/shared/gitChangeGraph';
import type { GitChangedFile } from '@/shared/types';
import { areaLabel, changedFileTree, directoryPaths, fileStatus, type ReviewFocus } from './repositoryReviewModel';
import { RepositoryReviewTree } from './RepositoryReviewTree';
import { ReviewAreaEvidence, ReviewFocusEvidence } from './RepositoryReviewEvidence';

interface ReviewResult {
  key: string;
  graph?: GitChangeGraph;
  loading?: boolean;
  scanning?: boolean;
  error?: string;
  evidenceError?: string;
}

interface ReviewProps {
  onPatch(file: GitChangedFile, comparison?: GitReviewComparison): void;
  onSource(path: string, line?: number): void;
}

function ChangeOverview({ graph, scanning, evidenceError, onRetry, onPatch, onSource }: ReviewProps & {
  graph: GitChangeGraph; scanning?: boolean; evidenceError?: string; onRetry(): void;
}) {
  const root = useMemo(() => changedFileTree(graph.files), [graph.files]);
  const files = useMemo(() => new Map(graph.files.map(file => [file.path, file])), [graph.files]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [trail, setTrail] = useState<ReviewFocus[]>([]);
  const focus = trail.at(-1);
  const [showAreaLinks, setShowAreaLinks] = useState(true);
  const [showContext, setShowContext] = useState(false);
  const focusedPanel = useRef<HTMLElement>(null);
  const overviewTitle = useRef<HTMLElement>(null);

  const file = focus?.kind === 'file' ? files.get(focus.path) : undefined;
  const selected = focus?.kind === 'file' && !file ? undefined : focus;
  const trace = (selection: ReviewFocus) => {
    if (selection.kind === 'file' && !files.has(selection.path)) return;
    const ancestors = directoryPaths(selection.path);
    if (selection.kind === 'file') ancestors.pop();
    setExpanded(current => new Set([...current, ...(ancestors.length ? ancestors : [''])]));
    setTrail(current => {
      const previous = current.at(-1);
      return previous?.kind === selection.kind && previous.path === selection.path ? current : [...current, selection];
    });
  };
  useEffect(() => {
    if (focus) focusedPanel.current?.scrollIntoView({ block: 'nearest' });
  }, [focus]);

  const evidence = { edges: graph.edges, files, onFocus: trace, onSource: graph.comparison ? undefined : onSource };
  return <>
    <Box ref={overviewTitle} component="header">
      <Typography component="h2" variant="h6">Change overview</Typography>
      <Typography variant="body2" color="text.secondary">{root.count} changed {root.count === 1 ? 'file' : 'files'}</Typography>
      {graph.comparison && <Typography component="p" variant="caption" color="text.secondary"
        aria-label="Pinned comparison" title={`Merge base ${graph.comparison.base} → HEAD ${graph.comparison.head}`} sx={{ overflowWrap: 'anywhere' }}>
        {graph.comparison.baseRef} · <code>{graph.comparison.base.slice(0, 8)} → {graph.comparison.head.slice(0, 8)}</code>
      </Typography>}
    </Box>
    {root.count ? <>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        <FormControlLabel label="Area links" sx={{ m: 0 }} control={<Checkbox size="small" checked={showAreaLinks} onChange={event => setShowAreaLinks(event.target.checked)} />} />
        <FormControlLabel label="Unchanged context" sx={{ m: 0 }} control={<Checkbox size="small" checked={showContext} onChange={event => setShowContext(event.target.checked)} />} />
      </Box>
      <Box sx={{ display: 'grid', gap: 1.5, alignItems: 'start', gridTemplateColumns: 'minmax(0, 1fr)',
        '@container (min-width: 670px)': { gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)' } }}>
        <Box component="section" aria-label="Repository hierarchy" sx={{ p: 1.25, border: 1, borderColor: 'divider', borderRadius: 1, minWidth: 0 }}>
          <Typography component="h3" variant="subtitle2" sx={{ mb: 0.75 }}>Repository hierarchy</Typography>
          <RepositoryReviewTree root={root} expanded={expanded} focus={selected} onFocus={trace}
            onExpand={path => setExpanded(current => {
              const next = new Set(current);
              if (next.has(path)) next.delete(path);
              else next.add(path);
              return next;
            })} />
        </Box>
        <Stack spacing={1.25} sx={{ minWidth: 0, p: 1.25, border: 1, borderColor: 'divider', borderRadius: 1 }}>
          {scanning && <LinearProgress aria-label="Reading import evidence" />}
          {evidenceError && <Alert severity="warning" action={<Button size="small" onClick={onRetry}>Retry</Button>}>{evidenceError}</Alert>}
          {selected && <Box component="section" ref={focusedPanel} aria-label="Review focus" sx={{ minWidth: 0 }}>
            <Box component="nav" aria-label="Review breadcrumb" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, typography: 'caption', overflowWrap: 'anywhere' }}>
              <Link component="button" type="button" onClick={() => {
                setTrail([]);
                overviewTitle.current?.scrollIntoView({ block: 'nearest' });
              }}>Overview</Link>
              {directoryPaths(selected.path).slice(0, -1).map(path => <span key={path}>/ <Link component="button" type="button"
                onClick={() => trace({ kind: 'area', path })}>{path.split('/').at(-1)}</Link></span>)}
              <span aria-current="location">/ {areaLabel(selected.path).split('/').at(-1)}</span>
            </Box>
            {trail.length > 1 && <Button size="small" onClick={() => setTrail(current => current.slice(0, -1))}>Back one step</Button>}
            <Typography component="h3" variant="subtitle2" sx={{ mt: 0.75, overflowWrap: 'anywhere' }}>{areaLabel(selected.path)}</Typography>
            {file && <Box sx={{ mt: 0.5, mb: 0.75 }}>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                {fileStatus(file)}{file.previousPath ? ` · From ${file.previousPath}` : ''}
              </Typography>
              <Button variant="contained" size="small" onClick={() => onPatch(file, graph.comparison)} sx={{ mt: 0.75 }}>Open diff</Button>
            </Box>}
            {!scanning && !evidenceError && <ReviewFocusEvidence {...evidence} focus={selected} showContext={showContext} />}
          </Box>}
          <ReviewAreaEvidence {...evidence} visible={showAreaLinks && !scanning && !evidenceError} />
          <Box component="details">
            <Typography component="summary" variant="caption" color={graph.notices.length ? 'warning.main' : 'text.secondary'}
              sx={{ cursor: 'pointer' }}>{graph.notices.length ? 'Partial import coverage' : 'Import coverage'}</Typography>
            <Stack spacing={0.5} sx={{ pl: 1.25, pt: 0.5 }}>
              {graph.notices.map(notice => <Typography key={notice} component="p" variant="caption">{notice}</Typography>)}
              <Typography component="p" variant="caption" color="text.secondary">
                Counts cover verified static JS/TS imports and re-exports. Area links use up to two directory levels.
                Calls, unsupported imports and links from removed code are unknown.
              </Typography>
            </Stack>
          </Box>
        </Stack>
      </Box>
    </> : <Typography variant="body2" color="text.secondary">
      {graph.comparison ? 'No committed changes in this comparison.' : 'No uncommitted changes.'}
    </Typography>}
  </>;
}

export function RepositoryChangeGraph({ checkoutId, apiBase, visible, revision, onPatch, onSource }: ReviewProps & {
  checkoutId: string; apiBase: string; visible: boolean; revision: number;
}) {
  const [mode, setMode] = useState<'working' | 'branch'>('working');
  const [baseDraft, setBaseDraft] = useState('');
  const [baseRef, setBaseRef] = useState('');
  const [result, setResult] = useState<ReviewResult>();
  const [retry, setRetry] = useState(0);
  const refresh = () => setRetry(value => value + 1);
  const key = JSON.stringify([mode, mode === 'branch' ? baseRef : '']);
  const current = result?.key === key ? result : undefined;
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ checkoutId });
    if (mode === 'branch') query.set('baseRef', baseRef);
    const load = async (summary = false, comparison?: GitReviewComparison) => {
      const params = new URLSearchParams(query);
      if (summary) params.set('summary', '1');
      if (comparison) {
        params.set('baseRef', comparison.baseRef);
        params.set('base', comparison.base);
        params.set('head', comparison.head);
      }
      const response = await fetch(`${apiBase}/repository/change-graph?${params}`, { cache: 'no-store', signal: controller.signal });
      const data = await response.json() as { graph?: GitChangeGraph; error?: string };
      if (!response.ok || !data.graph) throw new Error(data.error || 'Could not read this change set.');
      return data.graph;
    };
    const read = async () => {
      setResult(prior => ({ key, graph: prior?.key === key ? prior.graph : undefined, loading: true }));
      let overview: GitChangeGraph | undefined;
      try {
        overview = await load(true);
        if (controller.signal.aborted) return;
        setResult({ key, graph: overview, scanning: Boolean(overview.files.length) });
        if (!overview.files.length) return;
        const graph = await load(false, overview.comparison);
        if (!controller.signal.aborted) setResult({ key, graph });
      } catch (reason) {
        if (controller.signal.aborted) return;
        const error = reason instanceof Error ? reason.message : 'Could not read connected changes.';
        if (overview) setResult({ key, graph: overview, evidenceError: error });
        else setResult({ key, error });
      }
    };
    void read();
    return () => controller.abort();
  }, [apiBase, checkoutId, visible, revision, key, retry, mode, baseRef]);

  return <Stack component="section" aria-label="Connected change review" spacing={1.25}
    sx={{ p: 1.25, mx: 'auto', width: '100%', maxWidth: 1140, containerType: 'inline-size' }}>
    <ToggleButtonGroup exclusive size="small" value={mode} aria-label="Review source"
      onChange={(_, value: 'working' | 'branch' | null) => { if (value) setMode(value); }}>
      <ToggleButton value="working">Working tree</ToggleButton>
      <ToggleButton value="branch">Branch</ToggleButton>
    </ToggleButtonGroup>
    {mode === 'branch' && <Box component="form" sx={{ display: 'flex', gap: 1, alignItems: 'center', maxWidth: 460 }}
      onSubmit={event => { event.preventDefault(); setBaseRef(baseDraft.trim()); refresh(); }}>
      <TextField size="small" label="Base ref" placeholder="Auto-detect" value={baseDraft} onChange={event => setBaseDraft(event.target.value)}
        slotProps={{ htmlInput: { maxLength: 255 } }} sx={{ flex: 1, minWidth: 0 }} />
      <Button type="submit" size="small" variant="outlined">Compare</Button>
    </Box>}
    {(!current || current.loading) && <LinearProgress aria-label="Reading changed files" />}
    {current?.error && <Alert severity="error" action={<Button size="small" onClick={refresh}>Retry</Button>}>{current.error}</Alert>}
    {current?.graph && <ChangeOverview key={key} graph={current.graph} scanning={current.scanning} evidenceError={current.evidenceError}
      onRetry={refresh} onPatch={onPatch} onSource={onSource} />}
  </Stack>;
}
