import type { GitChangedFile } from './types';

/** A static import or re-export, from the importing path to its resolved source path. */
export interface GitImportEdge {
  from: string;
  to: string;
  line: number;
  specifier: string;
}

export interface GitReviewComparison {
  baseRef: string;
  /** The merge base, rather than the base ref's tip. */
  base: string;
  head: string;
}

export interface GitChangeGraph {
  files: GitChangedFile[];
  edges: GitImportEdge[];
  notices: string[];
  comparison?: GitReviewComparison;
}
