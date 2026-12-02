import { describe, expect, it } from 'vitest';
import { Ray, Vector3 } from 'three';
import { spatialEdgeCurve, spatialEdgeGeometry, spatialNodeGeometry } from '@/features/diagram/spatial/spatialDiagramGeometry';
import type { SpatialDiagramEdge } from '@/features/diagram/spatial/spatialDiagramModel';

function edge(id: string, start = 'A', end = 'B'): SpatialDiagramEdge {
  return { id, key: id, start, end, label: '', stroke: 'normal', arrowStart: 'none', arrowEnd: 'point' };
}

describe('spatial flowchart geometry', () => {
  it.each(['square', 'round', 'stadium', 'circle', 'ellipse', 'doublecircle', 'cylinder', 'diamond',
    'subroutine', 'hexagon', 'odd', 'trapezoid', 'inv_trapezoid', 'lean_left', 'lean_right'])
  ('keeps %s inside its declared size with finite, bounded geometry', (shape) => {
    const { fill, border } = spatialNodeGeometry(shape, [0.18, 0.10, 0.045], 6);
    for (const geometry of [fill, border]) {
      const positions = geometry.getAttribute('position');
      expect(positions.count).toBeLessThan(15_000);
      expect([...positions.array].every(Number.isFinite)).toBe(true);
      geometry.computeBoundingBox();
      const size = geometry.boundingBox!.getSize(new Vector3());
      expect(size.x).toBeLessThanOrEqual(0.19);
      expect(size.y).toBeLessThanOrEqual(0.11);
      expect(size.z).toBeLessThanOrEqual(0.055);
      expect(size.x).toBeGreaterThan(0.01);
      expect(size.y).toBeGreaterThan(0.01);
      geometry.dispose();
    }
  });

  it('separates parallel and reverse lanes and gives loops a nonzero selectable path', () => {
    const edges = [edge('one'), edge('two'), edge('reverse', 'B', 'A'), edge('loop', 'A', 'A')];
    const a = { id: 'A', position: [-0.2, 0, 0] as [number, number, number] };
    const b = { id: 'B', position: [0.2, 0, 0] as [number, number, number] };
    const curves = edges.map((edge) => spatialEdgeCurve(edge, edge.start === 'A' ? a : b, edge.end === 'A' ? a : b, edges));
    expect(new Set(curves.slice(0, 3).map((curve) => curve.getPoint(0.5).y)).size).toBe(3);
    expect(curves[3].getLength()).toBeGreaterThan(0.1);
    expect(curves[3].getPoint(0.5).distanceTo(new Vector3(...a.position))).toBeGreaterThan(0.08);
    expect(curves.every((curve) => curve.getPoints(24).every((point) => point.toArray().every(Number.isFinite)))).toBe(true);
  });

  it('builds real gaps for dashed edges using one bounded geometry', () => {
    const link = edge('dotted');
    const curve = spatialEdgeCurve(link, { id: 'A', position: [-0.3, 0, 0] }, { id: 'B', position: [0.3, 0, 0] }, [link]);
    const geometry = spatialEdgeGeometry(curve, 0.0045, true);
    const positions = geometry.getAttribute('position');
    const pointAtGap = curve.getPoint(0.8 / 12);
    const pointAtDash = curve.getPoint(0.275 / 12);
    const intersects = (point: Vector3) => {
      const ray = new Ray(point.clone().add(new Vector3(0, 0, 1)), new Vector3(0, 0, -1));
      const indices = geometry.index!;
      for (let i = 0; i < indices.count; i += 3) {
        const vertices = [0, 1, 2].map((offset) => new Vector3().fromBufferAttribute(positions, indices.getX(i + offset)));
        if (ray.intersectTriangle(vertices[0], vertices[1], vertices[2], false, new Vector3())) return true;
      }
      return false;
    };
    expect(intersects(pointAtDash)).toBe(true);
    expect(intersects(pointAtGap)).toBe(false);
    expect(positions.count).toBeLessThan(1_000);
    geometry.dispose();
  });

  it('clips arrow paths outside wide nodes and keeps high-count routing inside the room', () => {
    const bounds = new Map([['A', { shape: 'rect', size: [0.18, 0.10, 0.045] as [number, number, number] }],
      ['B', { shape: 'rect', size: [0.18, 0.10, 0.045] as [number, number, number] }]]);
    const a = { id: 'A', position: [-0.51, 0, 0] as [number, number, number] };
    const b = { id: 'B', position: [0.51, 0, 0] as [number, number, number] };
    const parallel = Array.from({ length: 150 }, (_, i) => edge(`edge-${i}`));
    const loops = Array.from({ length: 150 }, (_, i) => edge(`loop-${i}`, 'B', 'B'));
    const first = spatialEdgeCurve(parallel[0], a, b, parallel, bounds);
    expect(first.getPoint(0).x).toBeGreaterThan(a.position[0] + 0.09);
    expect(first.getPoint(1).x).toBeLessThan(b.position[0] - 0.09);
    for (const links of [parallel, loops]) for (const link of links) {
      const curve = spatialEdgeCurve(link, link.start === 'A' ? a : b, b, links, bounds);
      for (const point of curve.getPoints(24)) {
        expect(Math.abs(point.x)).toBeLessThanOrEqual(0.65);
        expect(Math.abs(point.y)).toBeLessThanOrEqual(0.4);
      }
    }
  });
});
