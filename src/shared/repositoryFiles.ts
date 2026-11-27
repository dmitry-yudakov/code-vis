export interface RepositoryFile { path: string; text: string }

export function repositoryDownloadKind(path: string, line?: number): 'image' | 'archive' | undefined {
  if (line && /\.svg$/i.test(path)) return; // A response can cite a line in the SVG source.
  if (/\.(?:png|jpe?g|gif|webp|svg|ico)$/i.test(path)) return 'image';
  if (/\.(?:zip|7z|rar|tar|tgz|gz|bz2|xz|zst|tbz2?|txz)$/i.test(path)) return 'archive';
}
export interface RepositoryFileList { paths: string[] }
export interface RepositoryDirectory {
  path: string;
  entries: { name: string; kind: 'file' | 'directory' }[];
}
