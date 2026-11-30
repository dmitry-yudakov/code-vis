'use client';

import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import IconButton from '@mui/material/IconButton';
import TextField from '@mui/material/TextField';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { z } from 'zod';
import {
  atlasLimits, atlasObjectId, atlasPinSchema, type AtlasComparison, type AtlasExcerpt, type AtlasPin,
} from '@/shared/architectureAtlas';
import { Patch } from '../RepositoryDiffInspector';
import { AtlasOverview, pinLabel } from './AtlasOverview';
import styles from './atlas.module.css';

const pairSchema = z.strictObject({ base: atlasObjectId, head: atlasObjectId });
const positionSchema = z.number().finite().nonnegative();
const viewportSchema = z.strictObject({
  pair: pairSchema.optional(),
  focus: z.string().max(48).optional(),
  expanded: z.record(z.string(), z.boolean()),
  pins: z.array(atlasPinSchema).max(atlasLimits.pins),
  scroll: z.record(z.string(), positionSchema),
});
type Viewport = z.infer<typeof viewportSchema>;
type Pair = z.infer<typeof pairSchema>;
type Scroll = { top: number; onScroll(top: number): void };

const emptyView = (): Viewport => ({ expanded: {}, pins: [], scroll: {} });
const initialRefs = { base: 'HEAD^', head: 'HEAD' };
const pinKey = (pin: AtlasPin) => pin.kind === 'patch'
  ? [pin.file, pin.anchor].join('/') : [pin.revision, pin.edge, pin.point].join('/');

function readViewport(key: string): Viewport {
  try {
    const stored = viewportSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? '{}'));
    if (stored.success) return stored.data;
  } catch { /* Storage may be disabled. */ }
  return emptyView();
}

function save(key: string, value: string) {
  try { localStorage.setItem(key, value); }
  catch { /* The current view still works with storage disabled. */ }
}

async function atlasRead<T>(endpoint: string, checkoutId: string, pair: Pair, options: Record<string, string>, signal: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + '?' + new URLSearchParams({ checkoutId, ...pair, ...options }), { cache: 'no-store', signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Atlas read failed.');
  return data;
}

export function ArchitectureAtlas({ checkoutId, repositoryName, apiBase }: {
  checkoutId: string; repositoryName: string; apiBase: string;
}) {
  const storageKey = 'code-ai:atlas:1:' + apiBase + ':' + checkoutId;
  const [open, setOpen] = useState(false);
  const title = useId();
  useEffect(() => {
    try { setOpen(localStorage.getItem(storageKey + ':open') === '1'); }
    catch { /* Storage may be disabled. */ }
  }, [storageKey]);
  const changeOpen = (value: boolean) => {
    setOpen(value);
    save(storageKey + ':open', value ? '1' : '0');
  };
  return <>
    <Button type="button" aria-label="Open architecture change atlas" onClick={() => changeOpen(true)}>Atlas</Button>
    <Dialog fullScreen open={open} onClose={() => changeOpen(false)} aria-labelledby={title}>
      {open && <AtlasDialog checkoutId={checkoutId} repositoryName={repositoryName} endpoint={apiBase + '/repository/atlas'}
        storageKey={storageKey} title={title} close={() => changeOpen(false)} />}
    </Dialog>
  </>;
}

function AtlasDialog({ checkoutId, repositoryName, endpoint, storageKey, title, close }: {
  checkoutId: string; repositoryName: string; endpoint: string; storageKey: string; title: string; close(): void;
}) {
  const [view, setView] = useState(() => readViewport(storageKey));
  const current = useRef(view);
  const [refs, setRefs] = useState(view.pair ?? initialRefs);
  const [query, setQuery] = useState(refs);
  const [comparison, setComparison] = useState<AtlasComparison>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const shelf = useRef<HTMLDivElement>(null);
  const [shelfBounds, setShelfBounds] = useState({ left: 0, limit: 0, visible: 0 });
  const setViewport = (next: Viewport) => {
    current.current = next;
    setView(next);
    save(storageKey, JSON.stringify(next));
  };
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void atlasRead<AtlasComparison>(endpoint, checkoutId, query, { op: 'compare' }, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      const pair = { base: data.base, head: data.head };
      if (current.current.pair?.base !== pair.base || current.current.pair?.head !== pair.head) {
        setViewport({ ...emptyView(), pair });
      }
      setComparison(data);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Atlas read failed.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [checkoutId, endpoint, query, storageKey]);

  const rememberDigest = (pair: Pair, key: string, expected: string) => {
    const previous = current.current;
    if (previous.pair?.base !== pair.base || previous.pair?.head !== pair.head) return;
    current.current = { ...previous, pins: previous.pins.map(item =>
      item.kind === 'patch' && item.anchor === 'file' && pinKey(item) === key ? { ...item, expected } : item) };
    save(storageKey, JSON.stringify(current.current));
  };
  const record = (name: string, position: number) => {
    current.current.scroll[name] = position;
    save(storageKey, JSON.stringify(current.current));
  };
  useLayoutEffect(() => {
    if (shelf.current) shelf.current.scrollLeft = current.current.scroll.shelf ?? 0;
  }, [comparison]);
  useLayoutEffect(() => {
    const element = shelf.current;
    if (!element) return;
    const measured = () => {
      const panels = [...element.children] as HTMLElement[];
      const left = element.scrollLeft;
      const right = left + element.clientWidth;
      const visible = panels.filter(panel => panel.offsetLeft >= left - 1 && panel.offsetLeft + panel.offsetWidth <= right + 1).length;
      setShelfBounds({ left, visible, limit: element.scrollWidth - element.clientWidth });
    };
    measured();
    element.addEventListener('scroll', measured);
    const observer = new ResizeObserver(measured);
    observer.observe(element);
    return () => { observer.disconnect(); element.removeEventListener('scroll', measured); };
  }, [comparison, view.pins.length]);

  const pin = (item: AtlasPin) => {
    if (view.pins.some(existing => pinKey(existing) === pinKey(item)) || view.pins.length === atlasLimits.pins) return;
    const previous = current.current;
    setViewport({ ...previous, pins: [...previous.pins, item] });
  };
  const unpin = (key: string) => {
    const previous = current.current;
    const scroll = { ...previous.scroll };
    delete scroll[key];
    setViewport({ ...previous, scroll, pins: previous.pins.filter(item => pinKey(item) !== key) });
  };
  const remaining = view.pins.length - shelfBounds.visible;
  const stepShelf = (direction: number) => {
    const element = shelf.current;
    const width = element?.firstElementChild?.getBoundingClientRect().width ?? 0;
    element?.scrollBy({ left: direction * (width + 12), behavior: 'instant' });
  };

  return <div className={styles.atlas}>
    <header className={styles.header}>
      <div><h1 id={title}>Architecture change atlas</h1><span>{repositoryName} · committed Git comparison</span></div>
      <form onSubmit={event => { event.preventDefault(); setQuery({ ...refs }); }}>
        <TextField label="Base ref" value={refs.base} required onChange={event => setRefs({ ...refs, base: event.target.value })}
          slotProps={{ htmlInput: { maxLength: 200, spellCheck: false } }} />
        <span aria-hidden="true">→</span>
        <TextField label="Head ref" value={refs.head} required onChange={event => setRefs({ ...refs, head: event.target.value })}
          slotProps={{ htmlInput: { maxLength: 200, spellCheck: false } }} />
        <Button type="submit" variant="contained" disabled={loading}>Compare</Button>
      </form>
      <IconButton onClick={close} aria-label="Close architecture change atlas">×</IconButton>
    </header>
    {error && <Alert severity="error" className={styles.error}>{error}</Alert>}
    {loading && <p className={styles.loading} role="status">Reading committed changes…</p>}
    {comparison && <>
      <AtlasOverview key={comparison.base + comparison.head} comparison={comparison}
        focus={view.focus} setFocus={focus => setViewport({ ...current.current, focus })}
        expanded={view.expanded} setExpanded={(id, expanded) => {
          const previous = current.current;
          if (previous.expanded[id] !== expanded) setViewport({ ...previous, expanded: { ...previous.expanded, [id]: expanded } });
        }}
        pin={pin} pinned={new Set(view.pins.map(pinKey))} pinKey={pinKey} full={view.pins.length === atlasLimits.pins}
        positions={view.scroll} onScroll={record} />
      <section className={styles.reading} aria-label="Pinned excerpts">
        <header className={styles.shelfHeader}>
          <h2>Pinned excerpts</h2>
          <span role="status">{view.pins.length} pinned{remaining > 0 ? ' · ' + remaining + ' outside view' : ''}
            {view.pins.length === atlasLimits.pins ? ' · Close a panel to pin another' : ''}</span>
          {remaining > 0 && <div>
            <Button onClick={() => stepShelf(-1)} disabled={shelfBounds.left <= 1} aria-label="Show previous pins">←</Button>
            <Button onClick={() => stepShelf(1)}
              disabled={shelfBounds.left >= shelfBounds.limit - 1}
              aria-label="Show next pins">→</Button>
          </div>}
        </header>
        {view.pins.length === 0 && <p className={styles.empty}>Pin a patch from the change overlay to read it here.</p>}
        <div className={styles.shelf} ref={shelf} onScroll={event => record('shelf', event.currentTarget.scrollLeft)}>
          {view.pins.map(item => {
            const key = pinKey(item);
            return <ExcerptPanel key={comparison.base + comparison.head + key} pin={item} comparison={comparison}
              endpoint={endpoint} checkoutId={checkoutId} onClose={() => unpin(key)}
              onDigest={expected => rememberDigest(comparison, key, expected)}
              scroll={{ top: current.current.scroll[key] ?? 0, onScroll: top => record(key, top) }} />;
          })}
        </div>
      </section>
    </>}
  </div>;
}

function ExcerptPanel({ pin, comparison, endpoint, checkoutId, onClose, onDigest, scroll }: {
  pin: AtlasPin; comparison: AtlasComparison; endpoint: string; checkoutId: string; onClose(): void; onDigest(digest: string): void; scroll: Scroll;
}) {
  const [excerpt, setExcerpt] = useState<AtlasExcerpt>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const initialTop = useRef(scroll.top);
  const { base, head } = comparison;
  const label = pinLabel(pin, comparison);
  const handleExcerpt = useEffectEvent((data: AtlasExcerpt) => {
    if (data.digest) onDigest(data.digest);
    setExcerpt(data);
  });
  // A deferred whole-file pin acquires its digest on first read. Keep the same panel and scroll key.
  const originalPin = useRef(pin).current;
  useEffect(() => {
    const controller = new AbortController();
    const { kind } = originalPin;
    const args: Record<string, string> = kind === 'patch'
      ? { file: originalPin.file, anchor: originalPin.expected ?? originalPin.anchor }
      : { revision: originalPin.revision, edge: originalPin.edge, point: originalPin.point };
    void atlasRead<AtlasExcerpt>(endpoint, checkoutId, { base, head }, { op: kind, ...args }, controller.signal)
      .then(data => { if (!controller.signal.aborted) handleExcerpt(data); }).catch(failure => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Excerpt unavailable.');
      });
    return () => controller.abort();
  }, [attempt, base, head, checkoutId, endpoint, originalPin]);
  useLayoutEffect(() => {
    if (excerpt && ref.current) ref.current.scrollTop = initialTop.current;
  }, [excerpt]);

  return <section className={styles.excerpt} aria-label={label.title + ' · ' + label.anchor}>
    <header>
      <div><strong title={label.title}>{label.title}</strong><small>{label.anchor}</small></div>
      <IconButton aria-label={'Close pin ' + label.title} onClick={onClose}>×</IconButton>
    </header>
    <div ref={ref} tabIndex={0} className={styles.excerptScroll} onScroll={event => scroll.onScroll(event.currentTarget.scrollTop)}>
      {error ? <Alert severity="warning" action={<Button onClick={() => { setError(''); setAttempt(attempt + 1); }}>Retry</Button>}>{error}</Alert>
        : !excerpt ? <p className={styles.empty} role="status">Reading excerpt…</p>
        : excerpt.start !== undefined ? <pre className={styles.source}>{excerpt.text.split('\n').map((line, index) =>
          <span key={index}><i aria-hidden="true">{excerpt.start! + index}</i>{line || ' '}</span>)}</pre>
        : <div className={'wrap-lines ' + styles.patch}><Patch source={excerpt.text} /></div>}
    </div>
  </section>;
}
