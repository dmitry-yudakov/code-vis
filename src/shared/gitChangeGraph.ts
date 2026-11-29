import type { GitChangedFile } from './types';

/** A static relative import or re-export, from the importing file to its resolved source file. */
export interface GitImportEdge {
  from: string;
  to: string;
  line: number;
  specifier: string;
}

export interface GitChangeGraph {
  files: GitChangedFile[];
  edges: GitImportEdge[];
  notices: string[];
}
