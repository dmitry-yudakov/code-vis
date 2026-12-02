import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { ThemeName } from '@/shared/design/tokens';
import type {
  SpatialDiagramEdge, SpatialDiagramGraph, SpatialDiagramGroup, SpatialDiagramNode, SpatialNodePlacement,
} from '@/features/diagram/spatial/spatialDiagramModel';
import { layoutSpatialNodes, spatialDiagramPages, spatialGroupHidden } from '@/features/diagram/spatial/spatialDiagramModel';
import { spatialEdgeCurve, spatialEdgeGeometry, spatialGroupBounds, spatialMarkerGeometry, spatialNodeGeometry,
  spatialNodeSize, type SpatialEndpointBounds } from '@/features/diagram/spatial/spatialDiagramGeometry';
import { CANVAS_REVIEW_ACTIONS, type CanvasReviewActionName } from './canvasReviewControls';
import { createWorkspaceButtonResource, createWorkspaceLabelResource, createWorkspaceTextResource } from './workspaceResources';
import { useTextureResource } from './useTextureResource';
import { ControlGroupSurface, WorkspacePager, WorldButton } from './WorkspacePanel';
import { immersiveTheme } from './immersiveTheme';

export interface SpatialDiagramController {
  perform(action: CanvasReviewActionName): void;
}

interface Selection {
  key: string;
  kind: 'node' | 'edge' | 'group';
  id: string;
}

function SpatialNode({ node, placement, theme, selected, neighbor, onSelect }: {
  node: SpatialDiagramNode;
  placement: SpatialNodePlacement;
  theme: ThemeName;
  selected: boolean;
  neighbor: boolean;
  onSelect(selection: Selection): void;
}) {
  const size = spatialNodeSize(node);
  const resource = useTextureResource((ledger) => {
    const shape = spatialNodeGeometry(node.shape, size, node.appearance?.strokeWidth, node.appearance?.dashed);
    const geometry = ledger.trackGeometry(shape.fill);
    const borderGeometry = ledger.trackGeometry(shape.border);
    const material = ledger.trackMaterial(new THREE.MeshStandardMaterial({
      color: selected ? immersiveTheme[theme].selected : neighbor ? immersiveTheme[theme].hover : node.appearance?.fill === 'none'
        ? immersiveTheme[theme].raised : node.appearance?.fill || immersiveTheme[theme].raised,
      transparent: node.appearance?.fill === 'none', opacity: node.appearance?.fill === 'none' ? 0 : 1,
      emissive: selected ? immersiveTheme[theme].link : '#000000', emissiveIntensity: selected ? 0.18 : 0,
      roughness: 0.72, metalness: 0.04,
    }));
    const borderMaterial = ledger.trackMaterial(new THREE.MeshBasicMaterial({
      color: selected ? immersiveTheme[theme].focus : node.appearance?.stroke === 'none'
        ? immersiveTheme[theme].secondaryText : node.appearance?.stroke || immersiveTheme[theme].secondaryText,
      transparent: node.appearance?.stroke === 'none', opacity: node.appearance?.stroke === 'none' ? 0 : 1,
    }));
    const label = createWorkspaceLabelResource(node.label.replaceAll('\n', ' '), theme, ledger);
    if (node.appearance?.color) label.material.color.set(node.appearance.color);
    return { geometry, material, borderGeometry, borderMaterial, label };
  }, [node.key, node.label, node.shape, node.appearance, selected, neighbor, theme, ...size]);
  if (!resource) return null;
  return <group name={`Spatial node ${node.id}`} position={placement.position}
    userData={{ spatialKey: node.key, spatialKind: 'node', elementId: node.id, fullLabel: node.label, groupId: node.groupId,
      selected, neighbor, appearance: node.appearance, shape: node.shape }}>
    <mesh geometry={resource.geometry} material={resource.material}
      onClick={(event: ThreeEvent<MouseEvent>) => { event.stopPropagation(); onSelect({ key: node.key, kind: 'node', id: node.id }); }} />
    <mesh name={`Spatial node border ${node.id}`} geometry={resource.borderGeometry} material={resource.borderMaterial}
      pointerEvents="none" raycast={() => undefined} />
    <mesh name={`Spatial node label ${node.id}`} geometry={resource.label.geometry} material={resource.label.material}
      position={[0, 0, size[2] / 2 + 0.002]}
      scale={[Math.min(1, size[0] / Math.max(0.01, resource.label.width)), 0.7, 1]} pointerEvents="none" raycast={() => undefined} />
  </group>;
}

function SpatialEdgeObject({ edge, start, end, edges, bounds, theme, selected, neighbor, onSelect }: {
  edge: SpatialDiagramEdge;
  start: SpatialNodePlacement;
  end: SpatialNodePlacement;
  edges: readonly SpatialDiagramEdge[];
  bounds: ReadonlyMap<string, SpatialEndpointBounds>;
  theme: ThemeName;
  selected: boolean;
  neighbor: boolean;
  onSelect(selection: Selection): void;
}) {
  const curve = useMemo(() => spatialEdgeCurve(edge, start, end, edges, bounds), [edge, start, end, edges, bounds]);
  const midpoint = useMemo(() => curve.getPoint(0.5), [curve]);
  const dashed = edge.appearance?.dashed ?? edge.stroke === 'dotted';
  const bodyCenter = useMemo(() => curve.getPoint(dashed ? 6.275 / 12 : 0.5), [curve, dashed]);
  const radius = (edge.appearance?.strokeWidth || (edge.stroke === 'thick' ? 4 : 2.5)) * 0.0018;
  const resource = useTextureResource((ledger) => {
    if (edge.stroke === 'invisible') return;
    const label = edge.label ? createWorkspaceLabelResource(edge.label.replaceAll('\n', ' '), theme, ledger) : undefined;
    if (label && edge.appearance?.color) label.material.color.set(edge.appearance.color);
    const geometry = spatialEdgeGeometry(curve, radius, dashed);
    geometry.translate(-bodyCenter.x, -bodyCenter.y, -bodyCenter.z);
    return {
      geometry: ledger.trackGeometry(geometry),
      markers: (['arrowStart', 'arrowEnd'] as const).filter((end) => edge[end] !== 'none').map((end) => {
        const t = end === 'arrowStart' ? 0 : 1;
        const tangent = curve.getTangent(t).normalize().multiplyScalar(t === 0 ? -1 : 1);
        return { end, geometry: ledger.trackGeometry(spatialMarkerGeometry(edge[end])), position: curve.getPoint(t),
          rotation: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent) };
      }),
      material: ledger.trackMaterial(new THREE.MeshStandardMaterial({
        color: selected ? immersiveTheme[theme].focus : neighbor ? immersiveTheme[theme].link : edge.appearance?.stroke === 'none'
          ? immersiveTheme[theme].secondaryText : edge.appearance?.stroke || immersiveTheme[theme].secondaryText,
        emissive: selected ? immersiveTheme[theme].link : '#000000', emissiveIntensity: selected ? 0.2 : 0,
      })), label,
    };
  }, [edge, curve, bodyCenter, radius, dashed, selected, neighbor, theme]);
  if (!resource || edge.stroke === 'invisible') return null;
  const choose = (event: ThreeEvent<MouseEvent>) => { event.stopPropagation(); onSelect({ key: edge.key, kind: 'edge', id: edge.id }); };
  return <group name={`Spatial edge ${edge.id}`} userData={{ spatialKey: edge.key, spatialKind: 'edge', elementId: edge.id,
    fullLabel: edge.label, start: edge.start, end: edge.end, selected, neighbor, stroke: edge.stroke, dashed,
    arrowStart: edge.arrowStart, arrowEnd: edge.arrowEnd, appearance: edge.appearance }}>
    {edge.appearance?.stroke !== 'none' && <mesh name={`Spatial edge body ${edge.id}`} geometry={resource.geometry} material={resource.material} position={bodyCenter} onClick={choose} />}
    {edge.appearance?.stroke !== 'none' && resource.markers.map((marker) => <mesh key={marker.end} name={`Spatial edge ${marker.end} ${edge.id}`}
      geometry={marker.geometry} material={resource.material} position={marker.position} quaternion={marker.rotation} onClick={choose} />)}
    {resource.label && <mesh name={`Spatial edge label ${edge.id}`} geometry={resource.label.geometry} material={resource.label.material}
      position={[midpoint.x, midpoint.y + 0.025, midpoint.z + 0.012]}
      scale={[Math.min(0.75, 0.16 / Math.max(0.01, resource.label.width)), 0.65, 1]} onClick={choose} />}
  </group>;
}

function SpatialGroupObject({ graph, groupId, placements, collapsed, theme, selected, onSelect }: {
  graph: SpatialDiagramGraph;
  groupId: string;
  placements: SpatialNodePlacement[];
  collapsed: boolean;
  theme: ThemeName;
  selected: boolean;
  onSelect(selection: Selection): void;
}) {
  const group = graph.groups.find((candidate) => candidate.id === groupId)!;
  const { center, size: [width, height] } = spatialGroupBounds(group, placements, collapsed, graph.groups.indexOf(group));
  const resource = useTextureResource((ledger) => {
    const shape = spatialNodeGeometry('rect', [width, height, 0.014], group.appearance?.strokeWidth, group.appearance?.dashed);
    return {
      geometry: ledger.trackGeometry(shape.fill),
      material: ledger.trackMaterial(new THREE.MeshStandardMaterial({
        color: selected ? immersiveTheme[theme].selected : group.appearance?.fill === 'none'
          ? immersiveTheme[theme].surface : group.appearance?.fill || immersiveTheme[theme].surface,
        transparent: true, opacity: group.appearance?.fill === 'none' ? 0 : collapsed ? 0.95 : 0.42, roughness: 0.8,
      })),
      border: ledger.trackGeometry(shape.border),
      borderMaterial: ledger.trackMaterial(new THREE.MeshBasicMaterial({ color: selected ? immersiveTheme[theme].focus
        : group.appearance?.stroke === 'none' ? immersiveTheme[theme].secondaryText : group.appearance?.stroke || immersiveTheme[theme].secondaryText,
        transparent: group.appearance?.stroke === 'none', opacity: group.appearance?.stroke === 'none' ? 0 : 1 })),
    };
  }, [group.key, group.label, group.nodeIds.length, group.appearance, collapsed, selected, theme, width, height]);
  if (!resource) return null;
  const choose = (event: ThreeEvent<MouseEvent>) => { event.stopPropagation(); onSelect({ key: group.key, kind: 'group', id: group.id }); };
  return <group name={`Spatial group ${group.id}`} position={center}
    userData={{ spatialKey: group.key, spatialKind: 'group', elementId: group.id, fullLabel: group.label,
      memberCount: group.nodeIds.length, collapsed, selected, appearance: group.appearance }}>
    <mesh geometry={resource.geometry} material={resource.material} position-z={-0.02}
      onClick={choose} />
    <mesh geometry={resource.border} material={resource.borderMaterial} position-z={-0.02}
      pointerEvents="none" raycast={() => undefined} />
  </group>;
}

function SpatialGroupHeader({ group, index, collapsed, theme, onSelect }: {
  group: SpatialDiagramGroup; index: number; collapsed: boolean; theme: ThemeName; onSelect(selection: Selection): void;
}) {
  const resource = useTextureResource((ledger) => {
    const label = createWorkspaceLabelResource(`${group.label}${collapsed ? ` (${group.nodeIds.length} hidden)` : ''}`, theme, ledger);
    if (group.appearance?.color) label.material.color.set(group.appearance.color);
    return { label, hit: ledger.trackGeometry(new THREE.PlaneGeometry(0.20, 0.032)),
      hitMaterial: ledger.trackMaterial(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })) };
  }, [group.key, group.label, group.nodeIds.length, group.appearance, collapsed, theme]);
  if (!resource) return null;
  // Group controls stay outside diagram rotation/scale/focus. Tight hit planes avoid transparent
  // text padding capturing a neighbouring row, and the grid stays below Reset/detail controls.
  return <group position={[-0.44 + index % 5 * 0.22, 0.10 + Math.floor(index / 5) * 0.05, 0.50]}>
    <mesh geometry={resource.label.geometry} material={resource.label.material}
      scale={[Math.min(0.8, 0.20 / Math.max(0.01, resource.label.width)), 0.65, 1]}
      pointerEvents="none" raycast={() => undefined} />
    <mesh name={`Spatial group label ${group.id}`} geometry={resource.hit} material={resource.hitMaterial}
      onClick={(event: ThreeEvent<MouseEvent>) => { event.stopPropagation(); onSelect({ key: group.key, kind: 'group', id: group.id }); }} />
  </group>;
}

export function SpatialDiagram({ graph, theme, enabled, scale, selectedKey, onSelectedKey, onProjection, onController }: {
  graph: SpatialDiagramGraph;
  theme: ThemeName;
  enabled: boolean;
  scale: number;
  selectedKey?: string;
  onSelectedKey(key?: string): void;
  onProjection(): void;
  onController(controller?: SpatialDiagramController): void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [pageIndex, setPageIndex] = useState(0);
  const [rotation, setRotation] = useState(0);
  const [focused, setFocused] = useState(false);
  const pages = useMemo(() => spatialDiagramPages(graph, collapsed), [graph, collapsed]);
  const page = pages[Math.min(pageIndex, pages.length - 1)];
  const pageEdges = useMemo(() => graph.edges.filter((edge) => page.edgeIds.includes(edge.id)), [graph.edges, page]);
  const placements = useMemo(() => {
    const placed = layoutSpatialNodes(graph, page);
    return placed.map((placement) => {
      const group = graph.groups.find((group) => group.id === placement.id);
      return group ? { ...placement, position: spatialGroupBounds(group, placed, collapsed.has(group.id), graph.groups.indexOf(group)).center } : placement;
    });
  }, [graph, page, collapsed]);
  const placementById = useMemo(() => new Map(placements.map((placement) => [placement.id, placement])), [placements]);
  const endpointBounds = useMemo(() => {
    const bounds = new Map<string, SpatialEndpointBounds>(graph.nodes.map((node) => [node.id, { shape: node.shape, size: spatialNodeSize(node) }]));
    for (const group of graph.groups) bounds.set(group.id, { shape: 'rect',
      size: spatialGroupBounds(group, placements, collapsed.has(group.id), graph.groups.indexOf(group)).size });
    return bounds;
  }, [graph, placements, collapsed]);
  const selection = useMemo<Selection | undefined>(() => {
    const node = graph.nodes.find((item) => item.key === selectedKey);
    if (node) return { key: node.key, kind: 'node', id: node.id };
    const edge = graph.edges.find((item) => item.key === selectedKey);
    if (edge) return { key: edge.key, kind: 'edge', id: edge.id };
    const group = graph.groups.find((item) => item.key === selectedKey);
    return group ? { key: group.key, kind: 'group', id: group.id } : undefined;
  }, [graph, selectedKey]);
  const selectedNodeIds = useMemo(() => {
    const ids = new Set<string>();
    if (selection?.kind === 'node') {
      ids.add(selection.id);
      for (const edge of graph.edges) {
        if (edge.start === selection.id) ids.add(edge.end);
        if (edge.end === selection.id) ids.add(edge.start);
      }
    } else if (selection?.kind === 'edge') {
      const edge = graph.edges.find((item) => item.id === selection.id);
      if (edge) { ids.add(edge.start); ids.add(edge.end); }
    } else if (selection?.kind === 'group') {
      graph.groups.find((item) => item.id === selection.id)?.nodeIds.forEach((id) => ids.add(id));
    }
    return ids;
  }, [graph, selection]);
  const selectionLabel = selection?.kind === 'node' ? graph.nodes.find((node) => node.id === selection.id)?.label
    : selection?.kind === 'edge' ? graph.edges.find((edge) => edge.id === selection.id)?.label || `${graph.edges.find((edge) => edge.id === selection.id)?.start} → ${graph.edges.find((edge) => edge.id === selection.id)?.end}`
      : selection?.kind === 'group' ? graph.groups.find((group) => group.id === selection.id)?.label : undefined;
  const visibleNodes = page.nodeIds.filter((id) => graph.nodes.some((node) => node.id === id)).length;
  const hiddenNodes = graph.nodes.length - visibleNodes;
  const hiddenEdges = graph.edges.length - page.edgeIds.length;
  const statusDetail = `Detail ${Math.min(pageIndex, pages.length - 1) + 1}/${pages.length} · ${hiddenNodes} hidden nodes · ${hiddenEdges} hidden edges`
    + (selection ? ` · ${selectedNodeIds.size} connected` : '')
    + (graph.simplifications.length ? ' · Simplified appearance; 2D retains original' : '');
  const status = useTextureResource((ledger) => createWorkspaceTextResource(
    selectionLabel ? `${selection?.kind}: ${selectionLabel}` : `Spatial flowchart · ${graph.nodes.length} nodes · ${graph.edges.length} edges`,
    statusDetail,
    theme, ledger, true, true,
  ), [selectionLabel, selection?.kind, graph.nodes.length, graph.edges.length, statusDetail, theme]);
  const actions: CanvasReviewActionName[] = ['projection', 'rotate-left', 'rotate-right', 'focus-selection', 'toggle-group', 'reset-spatial'];
  const icons = useTextureResource((ledger) => Object.fromEntries(actions.map((action) => [action,
    createWorkspaceButtonResource(CANVAS_REVIEW_ACTIONS[action], theme, ledger),
  ])), [theme]);
  const perform = useCallback((action: CanvasReviewActionName) => {
    if (!enabled) return;
    if (action === 'projection') onProjection();
    else if (action === 'rotate-left') setRotation((value) => value - Math.PI / 12);
    else if (action === 'rotate-right') setRotation((value) => value + Math.PI / 12);
    else if (action === 'focus-selection' && selection) setFocused((value) => !value);
    else if (action === 'toggle-group' && selection?.kind === 'group') setCollapsed((value) => {
      const next = new Set(value);
      if (next.has(selection.id)) next.delete(selection.id); else next.add(selection.id);
      return next;
    });
    else if (action === 'previous-detail') setPageIndex((value) => Math.max(0, value - 1));
    else if (action === 'next-detail') setPageIndex((value) => Math.min(pages.length - 1, value + 1));
    else if (action === 'reset-spatial') { setCollapsed(new Set()); setPageIndex(0); setRotation(0); setFocused(false); onSelectedKey(undefined); }
  }, [enabled, onProjection, onSelectedKey, pages.length, selection]);
  useEffect(() => { setPageIndex((value) => Math.min(value, pages.length - 1)); }, [pages.length]);
  useEffect(() => { onController({ perform }); return () => onController(undefined); }, [onController, perform]);
  const select = (value: Selection) => { if (enabled) { onSelectedKey(value.key); setFocused(false); } };
  const focusPosition = useMemo(() => {
    if (!focused || !selection) return;
    if (selection.kind === 'node') return placementById.get(selection.id)?.position;
    if (selection.kind === 'edge') {
      const edge = graph.edges.find((item) => item.id === selection.id);
      const start = edge && placementById.get(edge.start); const end = edge && placementById.get(edge.end);
      return start && end ? [
        (start.position[0] + end.position[0]) / 2,
        (start.position[1] + end.position[1]) / 2,
        (start.position[2] + end.position[2]) / 2,
      ] as [number, number, number] : undefined;
    }
    const memberPlacements = graph.groups.find((group) => group.id === selection.id)?.nodeIds
      .flatMap((id) => placementById.get(id) || []);
    return memberPlacements?.length ? [
      memberPlacements.reduce((sum, item) => sum + item.position[0], 0) / memberPlacements.length,
      memberPlacements.reduce((sum, item) => sum + item.position[1], 0) / memberPlacements.length,
      memberPlacements.reduce((sum, item) => sum + item.position[2], 0) / memberPlacements.length,
    ] as [number, number, number] : undefined;
  }, [focused, graph.edges, graph.groups, placementById, selection]);
  const visibleGroups = graph.groups.filter((group) => !spatialGroupHidden(graph, group.id, collapsed)
    && (collapsed.has(group.id) || page.nodeIds.includes(group.id) || group.nodeIds.some((id) => page.nodeIds.includes(id))));
  const buttonPositions: Record<string, [number, number, number]> = {
    projection: [-0.51, 0.58, 0], 'rotate-left': [-0.24, 0.58, 0], 'rotate-right': [0.02, 0.58, 0],
    'focus-selection': [0.30, 0.58, 0], 'toggle-group': [0.52, 0.58, 0], 'reset-spatial': [0.49, 0.38, 0],
  };
  return <group name="Spatial diagram" userData={{ artifactId: graph.artifactId, selectedKey, rotation, scale,
    page: Math.min(pageIndex, pages.length - 1) + 1, pages: pages.length, visibleNodes,
    visibleEdges: page.edgeIds.length, hiddenNodes, hiddenEdges, collapsedGroups: [...collapsed], focused, simplifications: graph.simplifications }}>
    <group name="Spatial diagram geometry" position={[focusPosition ? -focusPosition[0] : 0, focusPosition ? -focusPosition[1] - 0.04 : -0.05, 0.01]}
      rotation-y={rotation} scale={scale}>
      {visibleGroups.map((group) => <SpatialGroupObject key={group.key} graph={graph} groupId={group.id} placements={placements}
        collapsed={collapsed.has(group.id)} theme={theme} selected={selection?.key === group.key} onSelect={select} />)}
      {page.edgeIds.map((id) => {
        const edge = graph.edges.find((candidate) => candidate.id === id)!;
        const start = placementById.get(edge.start); const end = placementById.get(edge.end);
        return start && end ? <SpatialEdgeObject key={edge.key} edge={edge} start={start} end={end} edges={pageEdges} bounds={endpointBounds} theme={theme}
          selected={selection?.key === edge.key} neighbor={selectedNodeIds.has(edge.start) && selectedNodeIds.has(edge.end)} onSelect={select} /> : null;
      })}
      {page.nodeIds.map((id) => {
        const node = graph.nodes.find((candidate) => candidate.id === id);
        return node ? <SpatialNode key={node.key} node={node} placement={placementById.get(id)!} theme={theme}
          selected={selection?.key === node.key} neighbor={selectedNodeIds.has(node.id)} onSelect={select} /> : null;
      })}
    </group>
    {visibleGroups.map((group) => <SpatialGroupHeader key={group.key} group={group} index={graph.groups.indexOf(group)}
      collapsed={collapsed.has(group.id)} theme={theme} onSelect={select} />)}
    {status && <mesh name="Spatial diagram status" geometry={status.geometry} material={status.material} position={[0, -0.49, 0.02]}
      userData={{ detail: statusDetail }} pointerEvents="none" raycast={() => undefined} />}
    <ControlGroupSurface name="Spatial diagram controls" width={1.2} position={[0, 0.58, 0]} theme={theme} />
    {actions.map((action) => <WorldButton key={action} action={`canvas:${action}`} label={CANVAS_REVIEW_ACTIONS[action]}
      resource={icons?.[action]} iconTheme={theme} position={buttonPositions[action]}
      selected={action === 'focus-selection' && focused || action === 'toggle-group' && selection?.kind === 'group' && collapsed.has(selection.id)}
      disabled={!enabled || action === 'focus-selection' && !selection || action === 'toggle-group' && selection?.kind !== 'group'}
      onAction={() => perform(action)} />)}
    {pages.length > 1 && <WorkspacePager label={`Detail ${Math.min(pageIndex, pages.length - 1) + 1} of ${pages.length}`}
      previousAction="canvas:previous-detail" nextAction="canvas:next-detail" previousLabel="Previous detail" nextLabel="Next detail"
      position={[-0.17, 0.38, 0]} theme={theme} previousDisabled={pageIndex === 0} nextDisabled={pageIndex >= pages.length - 1}
      onAction={(action) => perform(action.slice('canvas:'.length) as CanvasReviewActionName)} />}
  </group>;
}
