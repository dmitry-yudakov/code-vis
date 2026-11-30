import Button from '@mui/material/Button';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { atlasPoints, type AtlasComparison, type AtlasEdge, type AtlasFile, type AtlasHunk, type AtlasPin } from '@/shared/architectureAtlas';
import styles from './atlas.module.css';

function anchorLabel(hunk: AtlasHunk) {
  const range = (start: number, count: number) => count > 1 ? start + '–' + (start + count - 1) : '' + start;
  return '−' + range(hunk.oldStart, hunk.oldCount) + ' / +' + range(hunk.newStart, hunk.newCount);
}

export function pinLabel(pin: AtlasPin, comparison: AtlasComparison) {
  if (pin.kind === 'evidence') {
    const edge = comparison.edges.find(item => item.id === pin.edge);
    const ref = edge?.evidence?.revision === pin.revision ? edge.evidence[pin.point] : undefined;
    return { title: ref?.path ?? 'Architecture evidence',
      anchor: ref ? pin.revision.slice(0, 12) + ' · L' + ref.start + '–' + ref.end : pin.revision.slice(0, 12) };
  }
  const file = comparison.files.find(item => item.id === pin.file);
  const hunk = file?.hunks.find(item => item.id === pin.anchor);
  return { title: file?.path ?? 'Git patch', anchor: hunk ? anchorLabel(hunk) : 'Whole file · ' + (file?.status ?? 'unavailable') };
}

type Props = {
  comparison: AtlasComparison;
  focus?: string;
  setFocus(id?: string): void;
  expanded: Record<string, boolean>;
  setExpanded(id: string, expanded: boolean): void;
  pin(item: AtlasPin): void;
  pinned: Set<string>;
  pinKey(item: AtlasPin): string;
  full: boolean;
  positions: Record<string, number>;
  onScroll(name: string, position: number): void;
};

function edgeStatus(edge: AtlasEdge, head: string) {
  if (!edge.evidence) return 'Unverified at these revisions';
  const revision = edge.evidence.revision === head ? 'head' : 'base';
  if (edge.kind === 'http') return 'Verified static local route at ' + revision +
    (edge.evidence.routing ? ' · attached machine routing is conditional' : '');
  return 'Source verified at ' + revision;
}

const lanes = ['Workspace', 'Request boundary', 'Domain', 'Execution & data'];

export function AtlasOverview({ comparison, focus, setFocus, expanded, setExpanded, pin, pinned, pinKey, full, positions, onScroll }: Props) {
  const { base, head, components, edges, files, deferred } = comparison;
  const overlay = useRef<HTMLDivElement>(null);
  const map = useRef<HTMLDivElement>(null);
  const relations = useRef<HTMLDivElement>(null);
  const initial = useRef(positions).current;
  const marker = useId();
  useLayoutEffect(() => {
    if (overlay.current) overlay.current.scrollTop = initial.overlay ?? 0;
    if (map.current) map.current.scrollLeft = initial.map ?? 0;
    if (relations.current) relations.current.scrollTop = initial.relations ?? 0;
  }, [initial]);
  const hunks = files.flatMap(file => file.hunks);
  const unassigned = hunks.filter(hunk => hunk.mapped.length === 0).length;
  const nonText = files.filter(file => file.hunks.length === 0).length;
  const selectedEdge = edges.find(edge => edge.id === focus);
  const selectedComponent = components.find(component => component.id === focus);
  const linked = new Map<string, number>();
  for (const hunk of hunks) for (const group of hunk.mapped) linked.set(group, (linked.get(group) ?? 0) + 1);
  const name = (id: string) => components.find(component => component.id === id)?.name ?? id;
  const link = (edge: AtlasEdge) => name(edge.from) + ' → ' + name(edge.to);
  const toggleFocus = (id?: string) => {
    setFocus(id === focus ? undefined : id);
    if (overlay.current) overlay.current.scrollTop = 0;
  };
  const componentPosition = (id: string) => {
    const i = components.findIndex(component => component.id === id);
    return { column: Math.floor(i / 3), y: 26 + (i % 3) * 64 };
  };
  const pinAction = (item: AtlasPin, label: string, children: ReactNode) => {
    const exists = pinned.has(pinKey(item));
    return <Button type="button" variant="text" disabled={exists || full} aria-label={label} onClick={() => pin(item)}>
      {children}<span className={styles.pinMark}>{exists ? 'Pinned' : 'Pin'}</span>
    </Button>;
  };
  const changeList = (group: string, matches: (hunk: AtlasHunk) => boolean, includeMetadata = false) =>
    files.map(file => {
      const visibleHunks = file.hunks.filter(matches);
      if (!visibleHunks.length && !(includeMetadata && file.hunks.length === 0)) return null;
      return <FileChanges key={file.id} file={file} hunks={visibleHunks} expanded={expanded[group + '-' + file.id] ?? false}
        toggle={value => setExpanded(group + '-' + file.id, value)} pinAction={pinAction} />;
    });

  return <div className={styles.overview}>
    <section className={styles.map} aria-label="System architecture">
      <header className={styles.mapHeader}>
        <div><h2>System architecture</h2><span>{components.length ? 'CodeAI · reviewed component map' : 'No architecture map for this repository'}</span></div>
        <div className={styles.revisions}>
          <span title={base}><small>Base</small> {base.slice(0, 12)}</span><span aria-hidden="true">→</span>
          <span title={head}><small>Head</small> {head.slice(0, 12)}</span>
        </div>
      </header>
      {components.length > 0 && <>
        <div className={styles.mapScroll} ref={map} onScroll={event => onScroll('map', event.currentTarget.scrollLeft)}>
          <div className={styles.diagram}>
            <div className={styles.lanes}>{lanes.map(lane => <span key={lane}>{lane}</span>)}</div>
            <div className={styles.graph}>
              <svg viewBox="0 0 1000 180" preserveAspectRatio="none" aria-hidden="true" className={styles.wires}>
                <defs><marker id={marker} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M0,0 L8,4 L0,8Z" fill="context-stroke" />
                </marker></defs>
                {edges.map(edge => {
                  const from = componentPosition(edge.from), to = componentPosition(edge.to);
                  if (from.column === to.column) {
                    const x = from.column * 250 + 208;
                    return <path key={edge.id} d={'M' + x + ',' + from.y + ' C' + (x + 48) + ',' + from.y + ' ' + (x + 48) + ',' + to.y + ' ' + x + ',' + to.y}
                      markerEnd={'url(#' + marker + ')'} data-changed={linked.has(edge.id)} data-focused={focus === edge.id} />;
                  }
                  const right = to.column > from.column;
                  const x1 = from.column * 250 + (right ? 208 : 0), x2 = to.column * 250 + (right ? 0 : 208);
                  const x = (x1 + x2) / 2;
                  return <path key={edge.id} d={'M' + x1 + ',' + from.y + ' C' + x + ',' + from.y + ' ' + x + ',' + to.y + ' ' + x2 + ',' + to.y}
                    markerEnd={'url(#' + marker + ')'} data-changed={linked.has(edge.id)} data-focused={focus === edge.id} />;
                })}
              </svg>
              {components.map(component => <button type="button" className={styles.node} key={component.id}
                aria-pressed={focus === component.id} data-changed={linked.has(component.id)}
                onClick={() => toggleFocus(component.id)}>
                <strong>{component.name}</strong><span>{component.role}</span>
                {linked.has(component.id) && <b title="Mapped hunks">{linked.get(component.id)}</b>}
              </button>)}
            </div>
          </div>
        </div>
        <div className={styles.relations} ref={relations} role="group" aria-label="Typed relations"
          onScroll={event => onScroll('relations', event.currentTarget.scrollTop)}>
          {edges.map(edge => <Button key={edge.id} type="button" aria-pressed={focus === edge.id}
            data-changed={linked.has(edge.id)} onClick={() => toggleFocus(edge.id)}
            title={link(edge) + ' · ' + edgeStatus(edge, head)}>
            <span>{edge.kind}</span> {edge.label}{linked.has(edge.id) && <b>{linked.get(edge.id)}</b>}
          </Button>)}
        </div>
      </>}
    </section>
    <section className={styles.overlay} aria-label="Change overlay">
      <header className={styles.mapHeader}><div><h2>Change overlay</h2>
        <span>{files.length} paths · {deferred ? 'hunks deferred' : hunks.length + ' hunks · ' + (hunks.length - unassigned) + ' mapped'}</span>
      </div>{focus && <Button onClick={() => toggleFocus()}>Clear focus</Button>}</header>
      <div className={styles.inventory} ref={overlay} tabIndex={0} onScroll={event => onScroll('overlay', event.currentTarget.scrollTop)}>
        {deferred && <p className={styles.notice}>Hunk index exceeded the read limit. All paths are listed.</p>}
        {selectedEdge && <div className={styles.selection}>
          <strong>{link(selectedEdge)}</strong>
          <span>{selectedEdge.label} · {edgeStatus(selectedEdge, head)}</span>
          {atlasPoints.flatMap(point => {
            const evidence = selectedEdge.evidence;
            if (!evidence?.[point]) return [];
            const item = { kind: 'evidence', revision: evidence.revision, edge: selectedEdge.id, point } as const;
            const label = pinLabel(item, comparison);
            return [<div key={point} className={styles.evidenceAction}>
              {pinAction(item, 'Pin ' + point + ' evidence', <span><strong>{point}</strong><small title={label.title}>{label.title} · {label.anchor}</small></span>)}
            </div>];
          })}
        </div>}
        {selectedComponent && <div className={styles.selection}><strong>{selectedComponent.name}</strong><span>{selectedComponent.role}</span></div>}
        {focus && <details className={styles.group} open={expanded['focus-' + focus] ?? true}
          onToggle={event => setExpanded('focus-' + focus, event.currentTarget.open)}>
          <summary>Mapped here <b>{linked.get(focus) ?? 0}</b></summary>
          {(expanded['focus-' + focus] ?? true) && changeList(focus, hunk => hunk.mapped.includes(focus))}
        </details>}
        <details className={styles.group} open={expanded.unassigned ?? false}
          onToggle={event => setExpanded('unassigned', event.currentTarget.open)}>
          <summary>{deferred ? 'Paths without hunk index' : 'Unassigned & metadata'} <b>{unassigned + nonText}</b></summary>
          {expanded.unassigned && changeList('unassigned', hunk => hunk.mapped.length === 0, true)}
        </details>
        <details className={styles.group} open={expanded.all ?? true}
          onToggle={event => setExpanded('all', event.currentTarget.open)}>
          <summary>All changed paths <b>{files.length}</b></summary>
          {(expanded.all ?? true) && (files.length ? changeList('all', () => true, true) : <p className={styles.notice}>No committed changes in this comparison.</p>)}
        </details>
      </div>
    </section>
  </div>;
}

function FileChanges({ file, hunks, expanded, toggle, pinAction }: {
  file: AtlasFile;
  hunks: AtlasHunk[];
  expanded: boolean;
  toggle(value: boolean): void;
  pinAction(item: AtlasPin, label: string, children: ReactNode): ReactNode;
}) {
  return <details className={styles.changedFile} open={expanded} onToggle={event => toggle(event.currentTarget.open)}>
    <summary title={file.previousPath ? file.previousPath + ' → ' + file.path : file.path}>
      <span className={styles.status}>{file.status}</span><span>{file.path}</span>
      <b>{file.additions === null ? 'Binary' : '+' + file.additions + ' −' + file.deletions}</b>
    </summary>
    {expanded && file.previousPath && <div className={styles.previousPath}>From {file.previousPath}</div>}
    {expanded && hunks.map(hunk => <div key={hunk.id} className={styles.hunkAction}>
      {pinAction({ kind: 'patch', file: file.id, anchor: hunk.id },
        'Pin ' + file.path + ' ' + anchorLabel(hunk), <code>{anchorLabel(hunk)}</code>)}
    </div>)}
    {expanded && !hunks.length && <div className={styles.hunkAction}>
      {pinAction({ kind: 'patch', file: file.id, anchor: file.patchId ?? 'file' }, 'Pin ' + file.path, <span>Git patch</span>)}
    </div>}
  </details>;
}
