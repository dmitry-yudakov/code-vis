import type { GitImportEdge } from '@/shared/gitChangeGraph';
import type { GitChangedFile } from '@/shared/types';

export interface ReviewDirectory {
  path: string;
  count: number;
  files: GitChangedFile[];
  directories: Map<string, ReviewDirectory>;
}

export function changedFileTree(files: GitChangedFile[]): ReviewDirectory {
  const directory = (path: string): ReviewDirectory => ({ path, count: 0, files: [], directories: new Map() });
  const root = directory('');
  for (const file of files) {
    let current = root;
    current.count++;
    const parts = file.path.split('/');
    for (const part of parts.slice(0, -1)) {
      let child = current.directories.get(part);
      if (!child) {
        child = directory(current.path ? `${current.path}/${part}` : part);
        current.directories.set(part, child);
      }
      child.count++;
      current = child;
    }
    current.files.push(file);
  }
  return root;
}

export interface ReviewFocus { kind: 'file' | 'area'; path: string }

export function directoryPaths(path: string): string[] {
  const parts = path.split('/');
  return path ? parts.map((_, index) => parts.slice(0, index + 1).join('/')) : [];
}

export function insideReviewFocus(focus: ReviewFocus, file: string): boolean {
  if (focus.kind === 'file') return file === focus.path;
  return focus.path ? file.startsWith(focus.path + '/') : !file.includes('/');
}

/** Area totals are directional and count confirmed pairs between changed files only. */
export function reviewAreaLinks(edges: GitImportEdge[], files: ReadonlyMap<string, GitChangedFile>) {
  const area = (file: string) => file.split('/').slice(0, -1).slice(0, 2).join('/');
  const links = new Map<string, { id: string; from: string; to: string; edges: GitImportEdge[] }>();
  for (const edge of edges) {
    if (!files.has(edge.from) || !files.has(edge.to)) continue;
    const from = area(edge.from);
    const to = area(edge.to);
    if (from === to) continue;
    const id = JSON.stringify([from, to]);
    const group = links.get(id);
    if (group) group.edges.push(edge);
    else links.set(id, { id, from, to, edges: [edge] });
  }
  return [...links.values()].sort((a, b) => b.edges.length - a.edges.length || a.id.localeCompare(b.id));
}

export const areaLabel = (path: string) => path || 'Repository root';
export const fileStatus = (file: GitChangedFile) => file.gitStatus?.startsWith('T') ? 'type changed' : file.status;
