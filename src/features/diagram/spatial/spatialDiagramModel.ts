import type { ThemeName } from '@/shared/design/tokens';
import { Color } from 'three';
import { validateMermaidSource } from '@/features/diagram/mermaid/mermaidPolicy';
import { readMermaidDiagram } from '@/features/diagram/mermaid/mermaidRenderer';

export const MAX_SPATIAL_NODES = 100;
export const MAX_SPATIAL_EDGES = 150;
export const MAX_SPATIAL_GROUPS = 20;
export const MAX_VISIBLE_SPATIAL_NODES = 30;
export const MAX_VISIBLE_SPATIAL_EDGES = 45;
export const MAX_VISIBLE_PARALLEL_EDGES = 12;

const DIRECTIONS = new Set(['TB', 'TD', 'BT', 'LR', 'RL']);
const NODE_SHAPES = new Set(['', 'square', 'rect', 'circle', 'ellipse', 'diamond', 'round', 'stadium',
  'subroutine', 'cylinder', 'doublecircle', 'hexagon', 'odd', 'trapezoid', 'inv_trapezoid', 'lean_right', 'lean_left']);
const SHAPE_ALIASES: Record<string, string> = { rounded: 'round', pill: 'stadium', database: 'cylinder',
  db: 'cylinder', decision: 'diamond', diam: 'diamond', hex: 'hexagon', subproc: 'subroutine',
  'dbl-circ': 'doublecircle', 'lean-r': 'lean_right', 'lean-l': 'lean_left', 'trap-b': 'trapezoid', 'trap-t': 'inv_trapezoid' };

interface ParsedVertex {
  id?: unknown;
  text?: unknown;
  type?: unknown;
  labelType?: unknown;
  classes?: unknown;
  styles?: unknown;
  link?: unknown;
  icon?: unknown;
  img?: unknown;
  props?: unknown;
  haveCallback?: unknown;
}

interface ParsedEdge {
  id?: unknown;
  start?: unknown;
  end?: unknown;
  text?: unknown;
  type?: unknown;
  stroke?: unknown;
  labelType?: unknown;
  classes?: unknown;
  style?: unknown;
  animate?: unknown;
  animation?: unknown;
  interpolate?: unknown;
}

interface ParsedGroup {
  id?: unknown;
  title?: unknown;
  nodes?: unknown;
  labelType?: unknown;
  classes?: unknown;
  dir?: unknown;
  metadata?: unknown;
}

interface FlowchartDatabase {
  getDirection?(): unknown;
  getVertices?(): unknown;
  getEdges?(): unknown;
  getSubGraphs?(): unknown;
  getClasses?(): Map<string, { styles?: unknown }>;
}

export interface SpatialDiagramAppearance {
  fill?: string;
  stroke?: string;
  color?: string;
  strokeWidth?: number;
  dashed?: boolean;
}

export type SpatialEdgeMarker = 'none' | 'point' | 'circle' | 'cross';

export interface SpatialDiagramNode {
  id: string;
  key: string;
  label: string;
  shape: string;
  groupId?: string;
  appearance?: SpatialDiagramAppearance;
}

export interface SpatialDiagramEdge {
  id: string;
  key: string;
  label: string;
  start: string;
  end: string;
  stroke: 'normal' | 'thick' | 'dotted' | 'invisible';
  arrowStart: SpatialEdgeMarker;
  arrowEnd: SpatialEdgeMarker;
  appearance?: SpatialDiagramAppearance;
}

export interface SpatialDiagramGroup {
  id: string;
  key: string;
  label: string;
  nodeIds: string[];
  parentId?: string;
  appearance?: SpatialDiagramAppearance;
}

export interface SpatialDiagramGraph {
  artifactId: string;
  direction: 'TB' | 'TD' | 'BT' | 'LR' | 'RL';
  nodes: SpatialDiagramNode[];
  edges: SpatialDiagramEdge[];
  groups: SpatialDiagramGroup[];
  simplifications: string[];
}

export type SpatialDiagramResult =
  | { supported: true; graph: SpatialDiagramGraph }
  | { supported: false; reason: string };

export interface SpatialDiagramPage {
  /** Node IDs plus any group IDs used as explicit connector endpoints. */
  nodeIds: string[];
  edgeIds: string[];
}

export interface SpatialNodePlacement {
  id: string;
  position: [number, number, number];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? [...value] : [];
}

function plainLabel(value: unknown, fallback: string): string | undefined {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') return;
  return value.replaceAll(/<br\s*\/?\s*>/gi, '\n').trim() || fallback;
}

function plainLabelType(value: unknown): boolean {
  return value === undefined || value === 'text' || value === 'string' || value === 'markdown';
}

function staticColor(value: string): boolean {
  if (/^#(?:[\da-f]{3}|[\da-f]{6})$/.test(value) || Object.hasOwn(Color.NAMES, value)) return true;
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(value);
  if (rgb) return rgb.slice(1).every((channel) => Number(channel) <= 255);
  const percentages = /^(rgb|hsl)\(\s*(\d+(?:\.\d+)?)(%?)\s*,\s*(\d+(?:\.\d+)?)%\s*,\s*(\d+(?:\.\d+)?)%\s*\)$/.exec(value);
  return Boolean(percentages && percentages[3] === (percentages[1] === 'rgb' ? '%' : '')
    && Number(percentages[2]) <= (percentages[1] === 'rgb' ? 100 : 360)
    && Number(percentages[4]) <= 100 && Number(percentages[5]) <= 100);
}

/** Copy only static scalar presentation values; never apply arbitrary diagram CSS to the DOM. */
function appearance(styles: string[], simplifications: Set<string>): SpatialDiagramAppearance {
  const result: SpatialDiagramAppearance = {};
  for (const declaration of styles) {
    const colon = declaration.indexOf(':');
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).replace(/\s*!important\s*$/i, '').trim().toLowerCase();
    if (property === 'fill' || property === 'stroke' || property === 'color') {
      if (staticColor(value) || value === 'none' && property !== 'color') result[property] = value;
      else simplifications.add('Unsupported colors use the spatial theme.');
    } else if (property === 'stroke-width' && /^\d+(?:\.\d+)?(?:px)?$/.test(value)) {
      result.strokeWidth = Math.max(0.5, Math.min(6, Number.parseFloat(value)));
    } else if (property === 'stroke-dasharray' && /^(?:none|[\d. ,]+)$/.test(value)) {
      result.dashed = value !== 'none' && Number.parseFloat(value) > 0;
    } else {
      simplifications.add('Decorative CSS is simplified in 3D.');
    }
  }
  return result;
}

function edgeMarkers(type: unknown): { arrowStart: SpatialEdgeMarker; arrowEnd: SpatialEdgeMarker } | undefined {
  if (type === 'arrow_open') return { arrowStart: 'none', arrowEnd: 'none' };
  const match = /^(double_)?arrow_(point|circle|cross)$/.exec(String(type));
  if (!match) return;
  const marker = match[2] as SpatialEdgeMarker;
  return { arrowStart: match[1] ? marker : 'none', arrowEnd: marker };
}

function unsupported(reason: string): SpatialDiagramResult {
  return { supported: false, reason: `2D projection retained: ${reason}` };
}

export function deriveSpatialDiagram(artifactId: string, diagram: { type: string; db: unknown }): SpatialDiagramResult {
  if (diagram.type !== 'flowchart' && diagram.type !== 'flowchart-v2') return unsupported('this Mermaid diagram type is not in the spatial flowchart subset.');
  const db = diagram.db as FlowchartDatabase;
  if (!db.getVertices || !db.getEdges || !db.getSubGraphs) return unsupported('the parsed diagram does not expose a complete flowchart graph.');
  const vertexValue = db.getVertices();
  const edgeValue = db.getEdges();
  const groupValue = db.getSubGraphs();
  if (!(vertexValue instanceof Map) || !Array.isArray(edgeValue) || !Array.isArray(groupValue)) {
    return unsupported('the parsed flowchart graph has an unknown shape.');
  }
  const directionValue = db.getDirection?.();
  const direction = typeof directionValue === 'string' ? directionValue.toUpperCase() : 'TB';
  if (!DIRECTIONS.has(direction)) return unsupported(`direction ${String(directionValue)} is not supported.`);
  if (vertexValue.size > MAX_SPATIAL_NODES + groupValue.length || edgeValue.length > MAX_SPATIAL_EDGES || groupValue.length > MAX_SPATIAL_GROUPS) {
    return unsupported(`the graph exceeds the ${MAX_SPATIAL_NODES}-node, ${MAX_SPATIAL_EDGES}-edge, or ${MAX_SPATIAL_GROUPS}-group spatial limit.`);
  }

  const rawGroups = groupValue as ParsedGroup[];
  const groupIds = new Set(rawGroups.map((group) => typeof group.id === 'string' ? group.id : ''));
  if (groupIds.size !== rawGroups.length) return unsupported('subgraph identifiers are not unique.');
  const simplifications = new Set<string>();
  const classes = db.getClasses?.() || new Map();
  const stylesFor = (classNames: unknown, inline: unknown, defaults: string[] = []) => appearance([
    ...defaults, ...strings(classNames).flatMap((name) => strings(classes.get(name)?.styles)), ...strings(inline),
  ], simplifications);
  const defaultNodeStyles = ['default', 'node'].flatMap((name) => strings(classes.get(name)?.styles));
  const noteLabel = (type: unknown) => { if (type === 'markdown') simplifications.add('Markdown labels are shown as text.'); };
  const memberOwner = new Map<string, string>();
  const groups: SpatialDiagramGroup[] = [];
  for (const group of rawGroups) {
    if (typeof group.id !== 'string' || !group.id || !plainLabelType(group.labelType)) {
      return unsupported('a subgraph has no stable identifier or text title.');
    }
    const label = plainLabel(group.title, group.id);
    if (!label) return unsupported('a subgraph label is not plain text.');
    noteLabel(group.labelType);
    if (group.dir && group.dir !== direction) simplifications.add('Subgraph directions use the diagram layout.');
    if (group.metadata) simplifications.add('Subgraph layout metadata is simplified in 3D.');
    const styledGroup = vertexValue.get(group.id) as ParsedVertex | undefined;
    groups.push({ id: group.id, key: `${artifactId}:group:${group.id}`, label, nodeIds: strings(group.nodes),
      appearance: stylesFor(group.classes, styledGroup?.styles) });
  }
  // Mermaid represents child groups as membership IDs and styled groups as shadow vertices.
  for (const group of groups) for (const id of group.nodeIds) {
    if (memberOwner.has(id)) return unsupported('overlapping subgraphs are not supported.');
    memberOwner.set(id, group.id);
    const child = groups.find((candidate) => candidate.id === id);
    if (child) child.parentId = group.id;
  }
  const rawMembership = new Map(groups.map((group) => [group.id, group.nodeIds]));
  const expandMembers = (id: string, ancestors: Set<string>): string[] | undefined => {
    if (ancestors.has(id)) return;
    const nextAncestors = new Set([...ancestors, id]);
    const result: string[] = [];
    for (const member of rawMembership.get(id) || []) {
      const members = groupIds.has(member) ? expandMembers(member, nextAncestors) : [member];
      if (!members) return;
      result.push(...members);
    }
    return result;
  };
  for (const group of groups) {
    const members = expandMembers(group.id, new Set());
    if (!members) return unsupported('subgraph membership contains a cycle.');
    group.nodeIds = members;
  }

  const nodes: SpatialDiagramNode[] = [];
  const nodeIds = new Set<string>();
  for (const [mapId, value] of vertexValue as Map<unknown, ParsedVertex>) {
    const id = typeof value.id === 'string' ? value.id : typeof mapId === 'string' ? mapId : undefined;
    if (id && groupIds.has(id)) continue;
    const rawShape = typeof value.type === 'string' ? value.type : '';
    let shape = Object.hasOwn(SHAPE_ALIASES, rawShape) ? SHAPE_ALIASES[rawShape] : rawShape;
    if (!id || nodeIds.has(id)) return unsupported('a node has no unique explicit identifier.');
    if (!plainLabelType(value.labelType)) return unsupported(`node ${id} has an unknown label type.`);
    if (value.link || value.haveCallback || value.icon || value.img) {
      return unsupported(`node ${id} uses links, callbacks, or media that the spatial projection cannot preserve.`);
    }
    noteLabel(value.labelType);
    if (!NODE_SHAPES.has(shape)) {
      shape = 'rect';
      simplifications.add('Specialized shapes are shown as labelled rectangles.');
    }
    if (value.props && typeof value.props === 'object' && Object.keys(value.props).length) {
      simplifications.add('Node layout metadata is simplified in 3D.');
    }
    const label = plainLabel(value.text, id);
    if (!label) return unsupported(`node ${id} does not have a plain text label.`);
    nodeIds.add(id);
    nodes.push({ id, key: `${artifactId}:node:${id}`, label, shape, groupId: memberOwner.get(id),
      appearance: stylesFor(value.classes, value.styles, defaultNodeStyles) });
  }
  if (nodes.length > MAX_SPATIAL_NODES) return unsupported(`the graph exceeds the ${MAX_SPATIAL_NODES}-node spatial limit.`);
  if (groups.some((group) => group.nodeIds.some((id) => !nodeIds.has(id)))) return unsupported('a subgraph references a missing node.');

  const edges: SpatialDiagramEdge[] = [];
  const edgeIds = new Set<string>();
  for (const value of edgeValue as ParsedEdge[]) {
    const { id, start, end } = value;
    if (typeof id !== 'string' || !id || edgeIds.has(id) || typeof start !== 'string' || typeof end !== 'string') {
      return unsupported('an edge has no unique parsed identity or endpoints.');
    }
    if (!nodeIds.has(start) && !groupIds.has(start) || !nodeIds.has(end) && !groupIds.has(end)) {
      return unsupported(`edge ${id} references a missing node or group.`);
    }
    const markers = edgeMarkers(value.type);
    const stroke = value.stroke || 'normal';
    if (!markers || !['normal', 'thick', 'dotted', 'invisible'].includes(String(stroke)) || !plainLabelType(value.labelType)) {
      return unsupported(`edge ${id} has an unknown connector or label type.`);
    }
    noteLabel(value.labelType);
    if (value.animate || value.animation) simplifications.add('Animated edges are shown as static connectors.');
    if (value.interpolate) simplifications.add('Connector curves use spatial routing.');
    if (stroke === 'invisible') simplifications.add('Invisible layout connectors remain hidden.');
    const label = plainLabel(value.text, '');
    if (label === undefined) return unsupported(`edge ${id} does not have a plain text label.`);
    edgeIds.add(id);
    edges.push({ id, key: `${artifactId}:edge:${id}`, label, start, end, ...markers,
      stroke: stroke as SpatialDiagramEdge['stroke'],
      appearance: stylesFor(value.classes, value.style, strings((edgeValue as { defaultStyle?: unknown }).defaultStyle)) });
  }
  return { supported: true, graph: { artifactId, direction: direction as SpatialDiagramGraph['direction'], nodes, edges, groups,
    simplifications: [...simplifications] } };
}

export async function parseSpatialDiagram(
  artifactId: string,
  source: string,
  theme: ThemeName,
): Promise<SpatialDiagramResult> {
  const policy = validateMermaidSource(source);
  if (!policy.ok) return unsupported(policy.error || 'the canonical Mermaid source was rejected by policy.');
  try {
    return await readMermaidDiagram(source, theme, (diagram) => deriveSpatialDiagram(artifactId, diagram));
  } catch (error) {
    return unsupported(error instanceof Error ? error.message : 'Mermaid could not parse this diagram.');
  }
}

/** Packs complete edges and their endpoints, then isolated nodes, so every element is reachable. */
export function spatialDiagramPages(graph: SpatialDiagramGraph, collapsedGroups: ReadonlySet<string>): SpatialDiagramPage[] {
  const hiddenNodes = new Set(graph.groups.filter((group) => collapsedGroups.has(group.id)).flatMap((group) => group.nodeIds));
  for (const group of graph.groups) if (spatialGroupHidden(graph, group.id, collapsedGroups)) hiddenNodes.add(group.id);
  const nodes = graph.nodes.filter((node) => !hiddenNodes.has(node.id));
  const edges = graph.edges.filter((edge) => !hiddenNodes.has(edge.start) && !hiddenNodes.has(edge.end));
  const pages: Array<{ nodes: Set<string>; edges: string[]; pairs: Map<string, number> }> = [];
  for (const edge of edges) {
    let page = pages.at(-1);
    const pair = JSON.stringify([edge.start, edge.end].sort());
    const endpoints = new Set([...(page?.nodes || []), edge.start, edge.end]);
    if (!page || page.edges.length >= MAX_VISIBLE_SPATIAL_EDGES || endpoints.size > MAX_VISIBLE_SPATIAL_NODES
      || (page.pairs.get(pair) || 0) >= MAX_VISIBLE_PARALLEL_EDGES) {
      page = { nodes: new Set(), edges: [], pairs: new Map() };
      pages.push(page);
    }
    page.pairs.set(pair, (page.pairs.get(pair) || 0) + 1);
    page.nodes.add(edge.start); page.nodes.add(edge.end); page.edges.push(edge.id);
  }
  for (const node of nodes) {
    if (pages.some((page) => page.nodes.has(node.id))) continue;
    let page = pages.find((candidate) => candidate.nodes.size < MAX_VISIBLE_SPATIAL_NODES);
    if (!page) { page = { nodes: new Set(), edges: [], pairs: new Map() }; pages.push(page); }
    page.nodes.add(node.id);
  }
  if (!pages.length) pages.push({ nodes: new Set(), edges: [], pairs: new Map() });
  return pages.map((page) => ({ nodeIds: [...page.nodes], edgeIds: page.edges }));
}

export function spatialGroupHidden(graph: SpatialDiagramGraph, id: string, collapsedGroups: ReadonlySet<string>): boolean {
  let parent = graph.groups.find((group) => group.id === id)?.parentId;
  while (parent) {
    if (collapsedGroups.has(parent)) return true;
    parent = graph.groups.find((group) => group.id === parent)?.parentId;
  }
  return false;
}

export function layoutSpatialNodes(graph: SpatialDiagramGraph, page: SpatialDiagramPage): SpatialNodePlacement[] {
  const nodeOrder = new Map([...graph.nodes, ...graph.groups].map((node, index) => [node.id, index]));
  const indegree = new Map(page.nodeIds.map((id) => [id, 0]));
  const outgoing = new Map(page.nodeIds.map((id) => [id, [] as string[]]));
  for (const edge of graph.edges.filter((candidate) => page.edgeIds.includes(candidate.id))) {
    if (edge.start === edge.end) continue;
    indegree.set(edge.end, (indegree.get(edge.end) || 0) + 1);
    outgoing.get(edge.start)?.push(edge.end);
  }
  const ranks = new Map(page.nodeIds.map((id) => [id, 0]));
  const queue = page.nodeIds.filter((id) => indegree.get(id) === 0);
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    for (const next of outgoing.get(id) || []) {
      ranks.set(next, Math.max(ranks.get(next) || 0, (ranks.get(id) || 0) + 1));
      indegree.set(next, (indegree.get(next) || 1) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  const maxRank = Math.max(0, ...ranks.values());
  const layers = Array.from({ length: maxRank + 1 }, () => [] as string[]);
  for (const id of page.nodeIds) layers[ranks.get(id) || 0].push(id);
  for (const layer of layers) layer.sort((left, right) => (nodeOrder.get(left) || 0) - (nodeOrder.get(right) || 0));
  const horizontal = graph.direction === 'LR' || graph.direction === 'RL';
  const reverse = graph.direction === 'RL' || graph.direction === 'BT';
  const placements: SpatialNodePlacement[] = [];
  if (layers.some((layer) => layer.length > 6)) {
    const columns = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(page.nodeIds.length * 1.2))));
    const rows = Math.ceil(page.nodeIds.length / columns);
    page.nodeIds.forEach((id, index) => {
      const rawColumn = index % columns;
      const rawRow = Math.floor(index / columns);
      const column = reverse && horizontal ? columns - rawColumn - 1 : rawColumn;
      const row = reverse && !horizontal ? rows - rawRow - 1 : rawRow;
      const groupIndex = Math.max(0, graph.groups.findIndex((group) => group.nodeIds.includes(id)) + 1);
      placements.push({ id, position: [
        (column / Math.max(1, columns - 1) - 0.5) * 1.02,
        -(row / Math.max(1, rows - 1) - 0.5) * 0.52,
        0.025 + groupIndex * 0.012 + (row % 3) * 0.006,
      ] });
    });
    return placements;
  }
  layers.forEach((layer, rank) => layer.forEach((id, lane) => {
    const primary = (reverse ? maxRank - rank : rank) / Math.max(1, maxRank) - 0.5;
    const secondary = lane / Math.max(1, layer.length - 1) - 0.5;
    const groupIndex = Math.max(0, graph.groups.findIndex((group) => group.nodeIds.includes(id)) + 1);
    placements.push({ id, position: horizontal
      ? [primary * 1.02, -secondary * 0.52, 0.025 + groupIndex * 0.012]
      : [secondary * 1.02, -primary * 0.52, 0.025 + groupIndex * 0.012] });
  }));
  return placements;
}
