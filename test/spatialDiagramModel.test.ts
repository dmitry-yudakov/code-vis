import { describe, expect, it } from 'vitest';
import DOMPurify from 'dompurify';
import {
  deriveSpatialDiagram, layoutSpatialNodes, MAX_VISIBLE_SPATIAL_EDGES, MAX_VISIBLE_SPATIAL_NODES,
  parseSpatialDiagram, spatialDiagramPages,
} from '@/features/diagram/spatial/spatialDiagramModel';
import { reportedSpatialFlowchart } from './fixtures/spatial-real-flowchart';

// Node has no DOM. Only text sanitation is stubbed for these controlled fixtures; the installed
// Mermaid grammar/database and CodeAI policy remain real. Browser coverage also uses real DOMPurify.
Object.assign(DOMPurify, { sanitize: (text: string) => text, addHook: () => undefined });

function parsedFlowchart(nodeCount = 3, edgeCount = 2, groups: Array<{ id: string; title: string; nodes: string[] }> = []) {
  const vertices = new Map(Array.from({ length: nodeCount }, (_, index) => {
    const id = `N${index}`;
    return [id, { id, text: `Node ${index}`, type: index % 3 === 0 ? 'diamond' : 'square', labelType: 'text', classes: [], styles: [] }];
  }));
  const edges = Array.from({ length: edgeCount }, (_, index) => ({
    id: `edge-${index}`, start: `N${index % nodeCount}`, end: `N${(index % nodeCount + 1 + Math.floor(index / nodeCount)) % nodeCount}`,
    text: `Route ${index}`, type: 'arrow_point', stroke: 'normal', labelType: 'text', classes: [],
  }));
  return {
    type: 'flowchart-v2',
    db: { getDirection: () => 'LR', getVertices: () => vertices, getEdges: () => edges, getSubGraphs: () => groups },
  };
}

describe('spatial Mermaid graph', () => {
  it('copies every parser-owned node, directed labelled edge and group with artifact-scoped keys', () => {
    const first = deriveSpatialDiagram('artifact-a', parsedFlowchart(3, 2, [{ id: 'G', title: 'Workers', nodes: ['N0', 'N1'] }]));
    expect(first).toMatchObject({ supported: true, graph: {
      direction: 'LR',
      nodes: [
        { id: 'N0', key: 'artifact-a:node:N0', label: 'Node 0', groupId: 'G' },
        { id: 'N1', key: 'artifact-a:node:N1', label: 'Node 1', groupId: 'G' },
        { id: 'N2', key: 'artifact-a:node:N2', label: 'Node 2' },
      ],
      edges: [{ id: 'edge-0', key: 'artifact-a:edge:edge-0', start: 'N0', end: 'N1', label: 'Route 0' },
        { id: 'edge-1', key: 'artifact-a:edge:edge-1', start: 'N1', end: 'N2', label: 'Route 1' }],
      groups: [{ id: 'G', key: 'artifact-a:group:G', label: 'Workers', nodeIds: ['N0', 'N1'] }],
    } });
    const revision = deriveSpatialDiagram('artifact-b', parsedFlowchart());
    expect(revision.supported && revision.graph.nodes[0].key).toBe('artifact-b:node:N0');
  });

  it.each([
    ['another diagram type', { type: 'sequence', db: {} }],
    ['missing endpoints', (() => { const value = parsedFlowchart(); value.db.getEdges()[0].end = 'missing'; return value; })()],
  ])('falls back completely for %s instead of returning a partial graph', (_label, diagram) => {
    const result = deriveSpatialDiagram('artifact', diagram);
    expect(result).toMatchObject({ supported: false });
    expect(result.supported || result.reason).toMatch(/^2D projection retained:/);
  });

  it('accepts the reported styled/dotted flowchart without losing a node or edge', async () => {
    const result = await parseSpatialDiagram('report', reportedSpatialFlowchart, 'dark');
    expect(result, result.supported ? '' : result.reason).toMatchObject({ supported: true });
    if (!result.supported) return;
    expect(result.graph.nodes).toHaveLength(14);
    expect(result.graph.edges).toHaveLength(12);
    expect(result.graph.groups).toHaveLength(2);
    expect(result.graph.nodes.find((node) => node.id === 'oldShared')).toMatchObject({
      appearance: { fill: '#fee2e2', stroke: '#dc2626', color: '#7f1d1d' },
    });
    expect(result.graph.nodes.find((node) => node.id === 'split')).toMatchObject({
      appearance: { fill: '#dcfce7', stroke: '#16a34a', color: '#14532d' },
    });
    expect(result.graph.edges.find((edge) => edge.start === 'settings')).toMatchObject({
      end: 'push', label: 'controls push only', stroke: 'dotted', arrowStart: 'none', arrowEnd: 'point',
    });
  });

  it('keeps classic shapes, parallel/loop/open/two-ended edges and style precedence', async () => {
    const result = await parseSpatialDiagram('common', `flowchart LR
      A(Rounded) --> B[(Database)]
      A -. alternate .-> B
      B <==> C([Stadium])
      C --- D[[Subroutine]]
      D --> D
      classDef default fill:#ffffff,stroke:#333333
      classDef changed fill:#dcfce7,color:#14532d
      class A changed
      style A fill:#ff0000,stroke-width:3px
      linkStyle default stroke:#0000ff
      linkStyle 1 stroke:#ff0000,stroke-width:4px
    `, 'light');
    expect(result, result.supported ? '' : result.reason).toMatchObject({ supported: true });
    if (!result.supported) return;
    expect(result.graph.nodes.map((node) => node.shape)).toEqual(['round', 'cylinder', 'stadium', 'subroutine']);
    expect(result.graph.nodes[0]).toMatchObject({ appearance: {
      fill: '#ff0000', stroke: '#333333', color: '#14532d', strokeWidth: 3,
    } });
    expect(result.graph.edges).toHaveLength(5);
    expect(new Set(result.graph.edges.map((edge) => edge.key)).size).toBe(5);
    expect(result.graph.edges[1]).toMatchObject({ stroke: 'dotted', appearance: { stroke: '#ff0000', strokeWidth: 4 } });
    expect(result.graph.edges[2]).toMatchObject({ stroke: 'thick', arrowStart: 'point', arrowEnd: 'point' });
    expect(result.graph.edges[3]).toMatchObject({ arrowStart: 'none', arrowEnd: 'none' });
    expect(result.graph.edges[4]).toMatchObject({ start: 'D', end: 'D', appearance: { stroke: '#0000ff' } });
  });

  it('expands nested membership for collapse without losing group identity', async () => {
    const result = await parseSpatialDiagram('nested', `flowchart TB
      subgraph outer[Outer]
        subgraph inner[Inner]
          A --> B
        end
        C
      end
      B --> C
      style outer fill:#dcfce7
    `, 'dark');
    expect(result, result.supported ? '' : result.reason).toMatchObject({ supported: true });
    if (!result.supported) return;
    expect(result.graph.nodes.map((node) => node.id)).toEqual(['A', 'B', 'C']);
    expect(result.graph.groups.find((group) => group.id === 'inner')).toMatchObject({ parentId: 'outer', nodeIds: expect.arrayContaining(['A', 'B']) });
    expect(result.graph.groups.find((group) => group.id === 'outer')).toMatchObject({
      nodeIds: expect.arrayContaining(['A', 'B', 'C']), appearance: { fill: '#dcfce7' },
    });
    expect(spatialDiagramPages(result.graph, new Set(['outer']))).toEqual([{ nodeIds: [], edgeIds: [] }]);
    expect(spatialDiagramPages(result.graph, new Set(['inner']))).toEqual([{ nodeIds: ['C'], edgeIds: [] }]);
  });

  it('preserves links to groups, including after collapsing their contents', async () => {
    const result = await parseSpatialDiagram('group-link', `flowchart LR
      subgraph G[Workers]
        A --> B
      end
      C --> G
      G --> D
    `, 'dark');
    expect(result, result.supported ? '' : result.reason).toMatchObject({ supported: true });
    if (!result.supported) return;
    expect(result.graph.nodes.map((node) => node.id)).toEqual(['A', 'B', 'C', 'D']);
    expect(result.graph.edges).toHaveLength(3);
    const pages = spatialDiagramPages(result.graph, new Set(['G']));
    expect(pages).toEqual([{ nodeIds: ['C', 'G', 'D'], edgeIds: ['L_C_G_0', 'L_G_D_0'] }]);
    expect(layoutSpatialNodes(result.graph, pages[0]).map((placement) => placement.id)).toContain('G');
  });

  it('simplifies decorative CSS explicitly and bounds style values', async () => {
    const result = await parseSpatialDiagram('decorative', `flowchart TB
      A --> B
      style A fill:unsupported-color,stroke-width:100000px,font-size:90px
    `, 'light');
    expect(result, result.supported ? '' : result.reason).toMatchObject({ supported: true });
    if (!result.supported) return;
    expect(result.graph.nodes[0].appearance).toMatchObject({ strokeWidth: 6 });
    expect(result.graph.nodes[0].appearance?.fill).toBeUndefined();
    expect(result.graph.simplifications.length).toBeGreaterThan(0);
  });

  it('retains policy rejection and fails closed for group cycles or missing members', async () => {
    expect(await parseSpatialDiagram('unsafe', 'flowchart TB\n A --> B\n click A "https://example.com"', 'dark'))
      .toMatchObject({ supported: false });
    for (const groups of [
      [{ id: 'outer', title: 'Outer', nodes: ['inner'] }, { id: 'inner', title: 'Inner', nodes: ['outer'] }],
      [{ id: 'outer', title: 'Outer', nodes: ['missing'] }],
    ]) expect(deriveSpatialDiagram('invalid', parsedFlowchart(3, 2, groups))).toMatchObject({ supported: false });
  });

  it('counts actual nodes separately from styled-group shadow vertices', async () => {
    const source = `flowchart TB\n subgraph G[Workers]\n ${Array.from({ length: 100 }, (_, i) => `N${i}`).join('\n')}\n end\n style G fill:#dcfce7`;
    const result = await parseSpatialDiagram('capacity', source, 'dark');
    expect(result, result.supported ? '' : result.reason).toMatchObject({ supported: true });
    if (result.supported) expect(result.graph.nodes).toHaveLength(100);
    expect(await parseSpatialDiagram('over-capacity', source.replace('N99', 'N99\n N100'), 'dark')).toMatchObject({ supported: false });
  });

  it('pages dense parallel edges without losing their identities', () => {
    const parsed = parsedFlowchart(2, 150);
    for (const edge of parsed.db.getEdges()) { edge.start = 'N0'; edge.end = 'N1'; }
    const result = deriveSpatialDiagram('parallel', parsed);
    expect(result).toMatchObject({ supported: true });
    if (!result.supported) return;
    const pages = spatialDiagramPages(result.graph, new Set());
    expect(pages.every((page) => page.edgeIds.length <= 12)).toBe(true);
    expect(new Set(pages.flatMap((page) => page.edgeIds)).size).toBe(150);
  });

  it('keeps specialized shapes and Markdown content with explicit presentation notes', () => {
    const parsed = parsedFlowchart();
    const node = parsed.db.getVertices().get('N0')!;
    node.type = 'cloud'; node.labelType = 'markdown'; node.text = '**Worker**';
    const result = deriveSpatialDiagram('decorative', parsed);
    expect(result).toMatchObject({ supported: true, graph: {
      nodes: [expect.objectContaining({ id: 'N0', label: '**Worker**', shape: 'rect' }), expect.anything(), expect.anything()],
      simplifications: expect.arrayContaining(['Specialized shapes are shown as labelled rectangles.', 'Markdown labels are shown as text.']),
    } });
  });

  it('pages the 100-node/150-edge fixture within visible caps without losing an element', () => {
    const result = deriveSpatialDiagram('large', parsedFlowchart(100, 150));
    expect(result.supported).toBe(true);
    if (!result.supported) return;
    const pages = spatialDiagramPages(result.graph, new Set());
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every((page) => page.nodeIds.length <= MAX_VISIBLE_SPATIAL_NODES
      && page.edgeIds.length <= MAX_VISIBLE_SPATIAL_EDGES)).toBe(true);
    expect(new Set(pages.flatMap((page) => page.nodeIds)).size).toBe(100);
    expect(new Set(pages.flatMap((page) => page.edgeIds)).size).toBe(150);
    expect(layoutSpatialNodes(result.graph, pages[0])).toEqual(layoutSpatialNodes(result.graph, pages[0]));
  });

  it('counts collapsed group members by removing them and their incident edges until expanded', () => {
    const result = deriveSpatialDiagram('grouped', parsedFlowchart(30, 45, [{ id: 'G', title: 'Group', nodes: ['N0', 'N1', 'N2'] }]));
    if (!result.supported) throw new Error(result.reason);
    const expanded = spatialDiagramPages(result.graph, new Set());
    const collapsed = spatialDiagramPages(result.graph, new Set(['G']));
    expect(new Set(expanded.flatMap((page) => page.nodeIds)).size).toBe(30);
    expect(new Set(collapsed.flatMap((page) => page.nodeIds)).size).toBe(27);
    expect(new Set(collapsed.flatMap((page) => page.edgeIds)).size).toBeLessThan(45);
  });
});
