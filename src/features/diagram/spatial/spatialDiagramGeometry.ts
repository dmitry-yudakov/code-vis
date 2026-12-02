import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { SpatialDiagramEdge, SpatialDiagramGroup, SpatialDiagramNode, SpatialEdgeMarker, SpatialNodePlacement } from './spatialDiagramModel';

export function spatialNodeSize(node: SpatialDiagramNode): [number, number, number] {
  const width = Math.min(0.18, Math.max(0.13, 0.10 + [...node.label].length * 0.0035));
  return [node.shape === 'circle' || node.shape === 'doublecircle' ? 0.10 : width,
    ['circle', 'ellipse', 'doublecircle', 'diamond'].includes(node.shape) ? 0.10 : 0.085, 0.045];
}

export function spatialGroupBounds(group: SpatialDiagramGroup, placements: readonly SpatialNodePlacement[], collapsed: boolean, index: number) {
  const members = placements.filter((placement) => group.nodeIds.includes(placement.id));
  const xs = members.map((member) => member.position[0]); const ys = members.map((member) => member.position[1]);
  const anchor = placements.find((placement) => placement.id === group.id);
  const center: [number, number, number] = members.length
    ? [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, 0]
    : anchor?.position || [-0.45 + index % 5 * 0.22, 0.30 - Math.floor(index / 5) * 0.12, 0];
  const size: [number, number, number] = [
    collapsed ? 0.19 : Math.min(1.24, Math.max(0.24, members.length ? Math.max(...xs) - Math.min(...xs) + 0.24 : 0)),
    collapsed ? 0.09 : Math.min(0.70, Math.max(0.14, members.length ? Math.max(...ys) - Math.min(...ys) + 0.15 : 0)), 0.014,
  ];
  return { center, size };
}

export interface SpatialEndpointBounds { shape: string; size: [number, number, number] }

function endpointMargin(direction: THREE.Vector3, bounds?: SpatialEndpointBounds): number {
  const [width, height] = bounds?.size || [0.18, 0.10, 0.045];
  const x = Math.abs(direction.x); const y = Math.abs(direction.y);
  const w = width / 2; const h = height / 2;
  if (bounds && ['circle', 'doublecircle', 'ellipse'].includes(bounds.shape)) return 1 / Math.sqrt((x / w) ** 2 + (y / h) ** 2);
  if (bounds?.shape === 'diamond') return 1 / (x / w + y / h);
  return Math.min(x > 0 ? w / x : Infinity, y > 0 ? h / y : Infinity);
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const result = mergeGeometries(parts)!;
  parts.forEach((part) => part.dispose());
  return result;
}

function polyline(points: THREE.Vector3[]): THREE.CurvePath<THREE.Vector3> {
  const path = new THREE.CurvePath<THREE.Vector3>();
  for (let i = 1; i < points.length; i++) path.add(new THREE.LineCurve3(points[i - 1], points[i]));
  return path;
}

/** Classic Mermaid silhouettes, extruded for depth, with one bounded border geometry. */
export function spatialNodeGeometry(shape: string, size: [number, number, number], strokeWidth = 1, dashed = false) {
  const [width, height, depth] = size;
  const w = width / 2; const h = height / 2;
  const outline = new THREE.Shape();
  const extra: THREE.Vector2[][] = [];
  const polygon = (points: number[][]) => {
    outline.moveTo(points[0][0], points[0][1]);
    points.slice(1).forEach(([x, y]) => outline.lineTo(x, y));
    outline.closePath();
  };
  if (['circle', 'ellipse', 'doublecircle'].includes(shape)) {
    outline.absellipse(0, 0, w, h, 0, Math.PI * 2, false, 0);
    if (shape === 'doublecircle') extra.push(new THREE.EllipseCurve(0, 0, w * 0.78, h * 0.78, 0, Math.PI * 2).getPoints(32));
  } else if (shape === 'round' || shape === 'stadium') {
    const r = shape === 'stadium' ? h : Math.min(w, h) * 0.35;
    outline.moveTo(-w + r, -h); outline.lineTo(w - r, -h);
    outline.quadraticCurveTo(w, -h, w, -h + r); outline.lineTo(w, h - r);
    outline.quadraticCurveTo(w, h, w - r, h); outline.lineTo(-w + r, h);
    outline.quadraticCurveTo(-w, h, -w, h - r); outline.lineTo(-w, -h + r);
    outline.quadraticCurveTo(-w, -h, -w + r, -h);
  } else if (shape === 'cylinder') {
    const r = h * 0.25;
    outline.moveTo(-w, h - r); outline.absellipse(0, h - r, w, r, Math.PI, 0, true, 0);
    outline.lineTo(w, -h + r); outline.absellipse(0, -h + r, w, r, 0, Math.PI, true, 0); outline.closePath();
    extra.push(new THREE.EllipseCurve(0, h - r, w, r, 0, Math.PI, true).getPoints(24));
  } else if (shape === 'diamond') polygon([[0, h], [w, 0], [0, -h], [-w, 0]]);
  else if (shape === 'hexagon') polygon([[-w * 0.65, h], [w * 0.65, h], [w, 0], [w * 0.65, -h], [-w * 0.65, -h], [-w, 0]]);
  else if (shape === 'trapezoid') polygon([[-w * 0.65, h], [w * 0.65, h], [w, -h], [-w, -h]]);
  else if (shape === 'inv_trapezoid') polygon([[-w, h], [w, h], [w * 0.65, -h], [-w * 0.65, -h]]);
  else if (shape === 'lean_right') polygon([[-w * 0.6, h], [w, h], [w * 0.6, -h], [-w, -h]]);
  else if (shape === 'lean_left') polygon([[-w, h], [w * 0.6, h], [w, -h], [-w * 0.6, -h]]);
  else if (shape === 'odd') polygon([[-w, h], [w, h], [w, -h], [-w, -h], [-w * 0.6, 0]]);
  else {
    polygon([[-w, h], [w, h], [w, -h], [-w, -h]]);
    if (shape === 'subroutine') for (const x of [-w * 0.78, w * 0.78]) extra.push([new THREE.Vector2(x, -h), new THREE.Vector2(x, h)]);
  }
  const fill = new THREE.ExtrudeGeometry(outline, { depth, bevelEnabled: false, steps: 1, curveSegments: 12 });
  fill.translate(0, 0, -depth / 2);
  const paths = [outline.getPoints(24), ...extra];
  const border = merged(paths.map((points) => {
    const path = polyline(points.map((point) => new THREE.Vector3(point.x, point.y, depth / 2 + 0.0005)));
    const radius = Math.min(6, Math.max(0.5, strokeWidth)) * 0.0008;
    return dashed ? spatialEdgeGeometry(path, radius, true)
      : new THREE.TubeGeometry(path, Math.max(1, points.length - 1), radius, 4, false);
  }));
  return { fill, border };
}

/** Lane order uses the unordered endpoint pair, so reverse/parallel edges cannot overlap. */
export function spatialEdgeCurve(edge: SpatialDiagramEdge, start: SpatialNodePlacement, end: SpatialNodePlacement,
  edges: readonly SpatialDiagramEdge[], bounds?: ReadonlyMap<string, SpatialEndpointBounds>): THREE.Curve<THREE.Vector3> {
  const peers = edges.filter((other) => other.start === edge.start && other.end === edge.end
    || other.start === edge.end && other.end === edge.start);
  const index = peers.findIndex((other) => other.id === edge.id);
  const a = new THREE.Vector3(...start.position); const b = new THREE.Vector3(...end.position);
  const startBounds = bounds?.get(edge.start); const endBounds = bounds?.get(edge.end);
  a.z += (startBounds?.size[2] || 0.045) / 2 + 0.003;
  b.z += (endBounds?.size[2] || 0.045) / 2 + 0.003;
  if (edge.start === edge.end) {
    const inward = a.x > 0 ? -1 : 1;
    const side = ((startBounds?.size[0] || 0.18) / 2 + 0.024) * inward;
    const reach = (Math.abs(side) + 0.08 + index / Math.max(1, peers.length - 1) * 0.08) * inward;
    return new THREE.CubicBezierCurve3(a.clone().add(new THREE.Vector3(side, 0.025, 0.01)),
      a.clone().add(new THREE.Vector3(reach, Math.abs(reach), 0.03)), a.clone().add(new THREE.Vector3(reach, -Math.abs(reach), 0.03)),
      a.clone().add(new THREE.Vector3(side, -0.025, 0.01)));
  }
  const vector = b.clone().sub(a); vector.z = 0; vector.normalize();
  if (vector.lengthSq() === 0) vector.set(1, 0, 0);
  const length = a.distanceTo(b);
  a.addScaledVector(vector, Math.min(endpointMargin(vector, startBounds) + 0.016, length * 0.45));
  b.addScaledVector(vector, -Math.min(endpointMargin(vector, endBounds) + 0.016, length * 0.45));
  const canonical = edge.start < edge.end ? vector : vector.clone().negate();
  const normal = new THREE.Vector3(-canonical.y, canonical.x, 0).normalize();
  if (normal.lengthSq() === 0) normal.set(1, 0, 0);
  const lane = peers.length > 1 ? (index / (peers.length - 1) - 0.5) * 0.6 : 0;
  const midpoint = a.clone().add(b).multiplyScalar(0.5).addScaledVector(normal, lane);
  return new THREE.QuadraticBezierCurve3(a, midpoint, b);
}

/** At most 12 dashes merged into one mesh, independent of connector length. */
export function spatialEdgeGeometry(curve: THREE.Curve<THREE.Vector3>, radius: number, dashed: boolean): THREE.BufferGeometry {
  if (!dashed) return new THREE.TubeGeometry(curve, 24, radius, 6, false);
  return merged(Array.from({ length: 12 }, (_, index) => new THREE.TubeGeometry(
    new THREE.LineCurve3(curve.getPoint(index / 12), curve.getPoint((index + 0.55) / 12)), 1, radius, 6, false,
  )));
}

export function spatialMarkerGeometry(marker: SpatialEdgeMarker): THREE.BufferGeometry {
  if (marker === 'circle') return new THREE.SphereGeometry(0.009, 10, 6);
  if (marker === 'cross') {
    const a = new THREE.BoxGeometry(0.022, 0.004, 0.004); a.rotateZ(Math.PI / 4);
    const b = new THREE.BoxGeometry(0.022, 0.004, 0.004); b.rotateZ(-Math.PI / 4);
    return merged([a, b]);
  }
  return new THREE.ConeGeometry(0.014, 0.028, 10);
}
