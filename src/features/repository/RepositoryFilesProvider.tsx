'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MarkdownTable } from '@/features/markdown/MarkdownTable';
import { ShellIcon } from '@/features/shell/ShellIcon';
import type { ToastInput } from '@/features/shell/toasts';
import type { CheckoutSummary, GitChangedFile } from '@/shared/types';
import { openTab, closeTab, resolveTab, tabFileContext, type FileTabs } from './repositoryFileTabs';
import type { ActiveFileContext } from '@/shared/activeFileContext';
import { repositoryDownloadKind, repositoryPreviewKind, type RepositoryFile } from '@/shared/repositoryFiles';
import { localFileLink, type LocalFileLink } from './localFileLinks';
import { MarkdownPreviewCodeBlock } from './MarkdownPreviewCodeBlock';
import { RepositoryFileSource } from './RepositoryFileSource';
import { RepositoryHtmlPreview } from './RepositoryHtmlPreview';
import { useRepositoryAutoRefresh } from './useRepositoryAutoRefresh';
import { RepositoryDownloadPanel, type RepositoryAsset } from './RepositoryDownloadPanel';

type OpenFile = (link: LocalFileLink, checkoutId?: string) => void;
type FileRepository = Pick<CheckoutSummary, 'id' | 'name' | 'worktree'>;
interface FilesContextValue extends FileTabs {
  download?: RepositoryAsset;
  closeDownload(): void;
  repositories: FileRepository[];
  apiBase: string;
  openFile: OpenFile;
  openDiff(checkoutId: string, file: GitChangedFile, showPatch?: boolean): void;
  select(id: number): void;
  close(id: number): void;
  resolved(id: number, checkoutId: string, path: string): void;
  contextCandidate?: ActiveFileContext;
  activeFile?: ActiveFileContext;
  setContextIncluded(included: boolean): void;
  restoreContext(context?: ActiveFileContext): void;
}
const FilesContext = createContext<FilesContextValue | undefined>(undefined);
const InsideRepositoryLink = createContext(false);
const EMPTY_TABS: FileTabs = { tabs: [] };
export const useRepositoryFiles = () => useContext(FilesContext);
export const useOpenRepositoryFile = () => {
  const context = useRepositoryFiles();
  return context?.repositories.length ? context.openFile : undefined;
};

/** Retain tab metadata per workspace; Send and the file pane share this synchronous owner. */
export function useRepositoryFileWorkspace({ scope, parentScope, repositories, apiBase, docker = false, onOpen }: {
  scope: string;
  parentScope?: string;
  repositories: FileRepository[];
  apiBase: string;
  docker?: boolean;
  onOpen(emptyPane: boolean): void;
}): FilesContextValue {
  const workspaceKey = (key: string, container: boolean) => JSON.stringify([key, apiBase, container, repositories.map(item => item.id)]);
  const identity = workspaceKey(scope, docker);
  const [download, setDownload] = useState<{ scope: string; asset: RepositoryAsset }>();
  const closeDownload = useCallback(() => setDownload(undefined), []);
  useEffect(() => { setDownload(undefined); }, [identity]);
  const [workspaces, setWorkspaces] = useState<Record<string, FileTabs>>({});
  const sequence = useRef(0);
  const parent = parentScope ? workspaces[workspaceKey(parentScope, false)] : undefined;
  const parentTab = parent?.tabs.find(tab => tab.id === parent.activeId);
  const stored = workspaces[identity];
  const primaryId = repositories[0]?.id;
  const inherited = useMemo<FileTabs | undefined>(() => {
    const context = tabFileContext(parentTab);
    if (stored || !parentTab || !context || docker && context.checkoutId !== primaryId) return;
    // Viewer keys must be unique across workspaces, so their reads and view choices stay separate.
    const id = ++sequence.current;
    const tab = { ...parentTab, id, navigation: id };
    return { tabs: [tab.kind === 'file' ? { ...tab, checkoutId: context.checkoutId, link: { path: context.path } } : tab], activeId: id };
  }, [stored, parentTab, docker, primaryId, identity]);
  const current = stored || inherited || EMPTY_TABS;
  useEffect(() => {
    // Seed once; returning to a conversation (even one whose tabs were closed) keeps its own state.
    if (inherited) setWorkspaces(value => value[identity] ? value : { ...value, [identity]: inherited });
  }, [identity, inherited]);
  const updateTabs = useCallback((update: (tabs: FileTabs) => FileTabs) => {
    setWorkspaces(value => {
      const prior = value[identity] || current;
      const next = update(prior);
      return next === prior ? value : { ...value, [identity]: next };
    });
  }, [identity, current]);
  const openFile = useCallback<OpenFile>((link, checkoutId) => {
    const target = docker && !checkoutId && link.path.startsWith('/workspace/')
      ? { ...link, path: link.path.slice('/workspace/'.length) } : link;
    const bound = checkoutId || (!target.path.startsWith('/') ? repositories[0]?.id : undefined);
    const kind = repositoryDownloadKind(target.path, target.line);
    if (kind) {
      const checkoutIds = repositories.filter(repo => !bound || repo.id === bound).map(repo => repo.id);
      setDownload({ scope: identity, asset: { path: target.path, kind, checkoutIds } });
      return;
    }
    const navigation = ++sequence.current;
    updateTabs(value => openTab(value, { kind: 'file', link: target, checkoutId: bound }, navigation));
    onOpen(current.tabs.length === 0);
  }, [updateTabs, docker, repositories, onOpen, current.tabs.length, identity]);
  const resolved = useCallback((id: number, checkoutId: string, path: string) => {
    updateTabs(value => resolveTab(value, id, checkoutId, path));
  }, [updateTabs]);
  const activeTab = current.tabs.find(tab => tab.id === current.activeId);
  const candidate = tabFileContext(activeTab);
  const contextCandidate = candidate && repositories.some(repository => repository.id === candidate.checkoutId)
    && (!docker || candidate.checkoutId === repositories[0]?.id) ? candidate : undefined;
  return { ...current, repositories, apiBase, openFile, resolved, contextCandidate,
    download: download?.scope === identity ? download.asset : undefined, closeDownload,
    activeFile: activeTab?.contextExcluded ? undefined : contextCandidate,
    setContextIncluded: included => updateTabs(value => ({ ...value,
      tabs: value.tabs.map(tab => tab.id === value.activeId ? { ...tab, contextExcluded: !included } : tab),
    })),
    restoreContext: context => {
      const navigation = ++sequence.current;
      updateTabs(value => {
        if (!context || !repositories.some(repository => repository.id === context.checkoutId)) {
          return { ...value, tabs: value.tabs.map(tab => tab.id === value.activeId ? { ...tab, contextExcluded: true } : tab) };
        }
        let next = openTab(value, context.view === 'diff'
          ? { kind: 'diff', checkoutId: context.checkoutId, file: { path: context.path, status: 'modified', staged: false, unstaged: true } }
          : { kind: 'file', checkoutId: context.checkoutId, link: { path: context.path } }, navigation);
        if (context.view === 'file') next = resolveTab(next, next.activeId!, context.checkoutId, context.path);
        return { ...next, tabs: next.tabs.map(tab => tab.id === next.activeId ? { ...tab, contextExcluded: false } : tab) };
      });
    },
    openDiff: (checkoutId, file, showPatch) => {
      const navigation = ++sequence.current;
      updateTabs(value => openTab(value, { kind: 'diff', checkoutId, file, ...(showPatch ? { patchNavigation: navigation } : {}) }, navigation));
      onOpen(current.tabs.length === 0);
    },
    select: activeId => updateTabs(value => ({ ...value, activeId })),
    close: id => updateTabs(value => closeTab(value, id)),
  };
}

export function RepositoryFilesProvider({ value, children }: { value: FilesContextValue; children: ReactNode }) {
  return <FilesContext.Provider value={value}>{children}
    {value.download && <RepositoryDownloadPanel asset={value.download} apiBase={value.apiBase} onClose={value.closeDownload} />}
  </FilesContext.Provider>;
}

/** The default Markdown URL filter drops file: URLs; preserve only parsed local references. */
export function repositoryUrlTransform(url: string): string {
  return localFileLink(url) ? url : defaultUrlTransform(url);
}

/** An image in a linked download supplies the enclosing link label; a reply never fetches a repository download until requested. */
export function RepositoryImageLink({ src, alt }: { src?: string | Blob; alt?: string }) {
  const insideLink = useContext(InsideRepositoryLink);
  const label = alt || 'Image';
  if (insideLink || typeof src !== 'string') return <span>{label}</span>;
  return <RepositoryLink href={src}>{label}</RepositoryLink>;
}

function hasSelectedText(element: HTMLElement): boolean {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.containsNode(element, true));
}

export function RepositoryLink({ href, children, documentPath, checkoutId }: {
  href?: string; children?: ReactNode; documentPath?: string; checkoutId?: string;
}) {
  const openFile = useOpenRepositoryFile();
  const [copyMenu, setCopyMenu] = useState<{ anchor: HTMLButtonElement; failed?: boolean }>();
  const local = href ? localFileLink(href, documentPath) : undefined;
  const label = <InsideRepositoryLink.Provider value>{children}</InsideRepositoryLink.Provider>;
  if (href && local && openFile) return <>
    <Link component="button" type="button" underline="always"
      sx={{ font: 'inherit', textAlign: 'left', verticalAlign: 'baseline', userSelect: 'text' }}
      title={`${repositoryDownloadKind(local.path, local.line) === 'archive' ? 'Download' : 'Open'} ${local.path}${local.line ? ` at line ${local.line}` : ''} · Right-click to copy link target`}
      aria-keyshortcuts="Shift+F10"
      onClick={event => {
        if (event.detail && hasSelectedText(event.currentTarget)) return;
        openFile(local, checkoutId);
      }}
      onContextMenu={event => {
        if (documentPath && hasSelectedText(event.currentTarget)) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        setCopyMenu({ anchor: event.currentTarget });
      }}
      onKeyDown={event => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        if (documentPath && hasSelectedText(event.currentTarget)) return;
        event.preventDefault();
        setCopyMenu({ anchor: event.currentTarget });
      }}>{label}</Link>
    {copyMenu && <Menu open anchorEl={copyMenu.anchor} onClose={() => setCopyMenu(undefined)}
      slotProps={{ list: { 'aria-label': 'File link actions' } }}>
      <MenuItem aria-label="Copy link target" sx={{ display: 'block' }} onClick={async () => {
        try {
          await navigator.clipboard.writeText(href);
          setCopyMenu(current => current === copyMenu ? undefined : current);
        } catch {
          setCopyMenu(current => current === copyMenu ? { ...current, failed: true } : current);
        }
      }}>
        Copy link target
        {copyMenu.failed && <div role="status">Could not copy. Try again.</div>}
      </MenuItem>
    </Menu>}
  </>;
  if (href && /^(https?:|mailto:)/i.test(href)) return <a href={href} target="_blank" rel="noreferrer noopener">{label}</a>;
  return <span title={local ? 'Attach a repository to open this file.' : href}>{label}</span>;
}

const FILE_REFRESH_INTERVAL_MS = 3_000;
const WORKTREE_FILE_REFRESH_INTERVAL_MS = 15_000;

export function RepositoryFileViewer({ link, checkoutId, repositories, apiBase, active, navigation, revision, onResolved, onOpenDiff, notify }: {
  link: LocalFileLink; checkoutId?: string; repositories: FileRepository[]; apiBase: string;
  active: boolean; navigation: number; revision: number; onResolved(checkoutId: string, path: string): void;
  onOpenDiff(checkoutId: string, file: GitChangedFile): void; notify(input: ToastInput): void;
}) {
  const [result, setResult] = useState<{ file: RepositoryFile; checkoutId: string; canReveal: boolean }>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [source, setSource] = useState(Boolean(link.line) || !repositoryPreviewKind(link.path));
  const [wrap, setWrap] = useState(true);
  const [revealing, setRevealing] = useState(false);
  const [changeRefresh, setChangeRefresh] = useState(0);
  const [change, setChange] = useState<{ checkoutId: string; file: GitChangedFile }>();
  const content = useRef<HTMLDivElement>(null);
  const readFile = useRef<(foreground?: boolean) => void>(undefined);
  const resolvedCallback = useRef(onResolved);
  resolvedCallback.current = onResolved;
  const lastNavigation = useRef<number>(undefined);
  const candidateIds = JSON.stringify((checkoutId ? repositories.filter(item => item.id === checkoutId)
    : link.path.startsWith('/') ? repositories : repositories.slice(0, 1)).map(item => item.id));
  useEffect(() => {
    const controller = new AbortController();
    setResult(undefined);
    setError(undefined);
    // Relative chat references belong to the primary repository. Absolute references may name
    // any bound repository; the server proves containment separately for each candidate.
    const candidates = JSON.parse(candidateIds) as string[];
    let lastRead: typeof result;
    let etag: string | null = null;
    let reading = false;
    let pendingManualRead = false;
    const read = async (foreground = false) => {
      if (reading) {
        if (foreground) pendingManualRead = true;
        return;
      }
      reading = true;
      if (foreground) setLoading(true);
      try {
        const available = lastRead ? [lastRead.checkoutId] : candidates;
        for (const candidate of available) {
          const query = new URLSearchParams({ checkoutId: candidate, path: link.path });
          const headers = !foreground && etag ? { 'If-None-Match': etag } : undefined;
          const response = await fetch(`${apiBase}/repository/file?${query}`, { cache: 'no-store', signal: controller.signal, headers });
          if (controller.signal.aborted) return;
          const canReveal = apiBase === '/api' && response.headers.get('X-CodeAI-File-Reveal') === 'available';
          if (response.status === 304 && etag) {
            if (lastRead && lastRead.canReveal !== canReveal) {
              lastRead = { ...lastRead, canReveal };
              setResult(lastRead);
            }
            setError(undefined);
            return;
          }
          const data = await response.json() as { file?: RepositoryFile; error?: string };
          if (controller.signal.aborted) return;
          if (response.status === 404 && available.length > 1) continue;
          if (!response.ok || !data.file) throw new Error(data.error || 'Could not open this file.');
          const sameFile = lastRead?.checkoutId === candidate && lastRead.file.path === data.file.path;
          if (!sameFile || lastRead?.file.text !== data.file.text || lastRead.canReveal !== canReveal) {
            lastRead = { file: data.file, checkoutId: candidate, canReveal };
            setResult(lastRead);
          }
          if (!sameFile) resolvedCallback.current(candidate, data.file.path);
          etag = response.headers.get('ETag');
          setError(undefined);
          return;
        }
        throw new Error('File not found in this conversation’s repositories.');
      } catch (reason: unknown) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not open this file.');
      } finally {
        reading = false;
        if (!controller.signal.aborted) {
          if (foreground) setLoading(false);
          if (pendingManualRead) {
            pendingManualRead = false;
            void read(true);
          }
        }
      }
    };
    readFile.current = foreground => { void read(foreground); };
    readFile.current(true);
    return () => {
      readFile.current = undefined;
      controller.abort();
    };
  }, [apiBase, candidateIds, link.path]);
  const refresh = useCallback(() => readFile.current?.(), []);
  const refreshChange = useCallback(() => {
    refresh();
    setChangeRefresh(value => value + 1);
  }, [refresh]);
  const retry = () => {
    readFile.current?.(true);
    setChangeRefresh(value => value + 1);
  };
  useRepositoryAutoRefresh(active, refreshChange, { refreshOnOpen: false });
  const resolvedCheckoutId = result?.checkoutId || checkoutId;
  // Managed worktree access verifies the source's Git metadata on each read.
  const interval = repositories.some(repo => repo.worktree && (!resolvedCheckoutId || repo.id === resolvedCheckoutId))
    ? WORKTREE_FILE_REFRESH_INTERVAL_MS : FILE_REFRESH_INTERVAL_MS;
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') refresh();
    }, interval);
    return () => window.clearInterval(timer);
  }, [active, interval, refresh]);
  const file = result?.file;
  const fileCheckoutId = result?.checkoutId;
  useEffect(() => {
    if (!active || !file || !fileCheckoutId) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ checkoutId: fileCheckoutId, path: file.path, summary: '1' });
    void fetch(`${apiBase}/repository/diff?${query}`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const data = response.ok ? await response.json() as { change?: GitChangedFile | null } : undefined;
        if (!controller.signal.aborted) {
          setChange(data?.change?.path === file.path ? { checkoutId: fileCheckoutId, file: data.change } : undefined);
        }
      }).catch(() => { if (!controller.signal.aborted) setChange(undefined); });
    return () => controller.abort();
  }, [active, apiBase, file, fileCheckoutId, revision, changeRefresh]);
  const changedFile = change && change.checkoutId === fileCheckoutId && change.file.path === file?.path ? change.file : undefined;
  const copyFile = async () => {
    if (!file) return;
    try {
      await navigator.clipboard.writeText(file.text);
      notify({ tone: 'success', message: 'File contents copied.' });
    } catch {
      notify({ tone: 'error', message: 'Could not copy file contents. Try again.' });
    }
  };
  const revealFile = async () => {
    if (!result?.canReveal || revealing) return;
    setRevealing(true);
    try {
      const query = new URLSearchParams({ checkoutId: result.checkoutId, path: result.file.path });
      const response = await fetch(`${apiBase}/repository/file?${query}`, { method: 'POST' });
      if (!response.ok) {
        const data = await response.json() as { error?: string };
        notify({ tone: 'error', message: data.error || 'Could not show this file. Try again.' });
      }
    } catch {
      notify({ tone: 'error', message: 'Could not show this file. Try again.' });
    } finally { setRevealing(false); }
  };
  const lines = useMemo(() => file?.text.split('\n') || [], [file]);
  const lineExists = Boolean(link.line && link.line <= lines.length);
  const previewKind = repositoryPreviewKind(file?.path || link.path);
  const markdown = previewKind === 'markdown';
  useEffect(() => {
    if (!active || !file || error || loading || lastNavigation.current === navigation || link.line && !source || markdown && link.anchor && source) return;
    lastNavigation.current = navigation;
    const target = source ? content.current?.querySelector('[data-file-line]')
      : Array.from(content.current?.querySelectorAll('h1,h2,h3,h4,h5,h6') || []).find(element =>
        element.textContent?.toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, '').trim().replace(/\s+/g, '-') === link.anchor);
    if (target) target.scrollIntoView({ block: 'center' });
    else if (content.current) content.current.scrollTop = 0;
  }, [file, error, loading, source, link.anchor, link.line, active, navigation, markdown]);
  useEffect(() => {
    if (link.line) setSource(true);
    else if (link.anchor && markdown) setSource(false);
  }, [navigation, link.line, link.anchor, markdown]);
  return <section className="repository-inspector diff-inspector repository-file-viewer">
      <header className="diff-inspector-header">
        <div><span className="eyebrow">{repositories.find(item => item.id === result?.checkoutId)?.name || 'Repository'} · read only</span><strong title={file?.path || link.path}>Repository file: {file?.path || link.path}</strong></div>
        {changedFile && fileCheckoutId && <IconButton size="small" aria-label="Open file diff" title="Open file diff"
          onClick={() => onOpenDiff(fileCheckoutId, changedFile)}><ShellIcon name="changes" /></IconButton>}
        <IconButton size="small" aria-label="Copy file contents" title="Copy file contents" disabled={!file} onClick={copyFile}><ShellIcon name="copy" /></IconButton>
        {result?.canReveal && <IconButton size="small" aria-label="Show in file manager" title="Show in file manager"
          disabled={revealing} onClick={revealFile}><ShellIcon name="folder" /></IconButton>}
        <IconButton size="small" aria-label="Refresh file" title="Refresh file" disabled={loading} onClick={retry}><ShellIcon name="refresh" /></IconButton>
      </header>
      <div className="diff-inspector-toolbar">
        {previewKind && <ToggleButtonGroup size="small" exclusive value={source ? 'source' : 'preview'} aria-label="File view"
          onChange={(_, value) => { if (value) setSource(value === 'source'); }}>
          <ToggleButton value="preview">Preview</ToggleButton><ToggleButton value="source">Source</ToggleButton>
        </ToggleButtonGroup>}
        {source && <ToggleButton size="small" value="wrap" selected={wrap} onChange={() => setWrap(!wrap)} aria-label="Wrap text">Wrap</ToggleButton>}
        <span className="diff-preview-source">{file && error ? 'Last readable version' : 'Current working-tree file'}{lineExists ? ` · Line ${link.line}${link.endLine ? `–${Math.min(link.endLine, lines.length)}` : ''}` : ''}</span>
        {file && error && <Alert severity="warning" sx={{ width: '100%', overflowWrap: 'anywhere' }}>{error}</Alert>}
      </div>
      <div ref={content} className="diff-inspector-scroll">
        {!file && loading && <div className="repository-state" role="status"><p>Reading file…</p></div>}
        {!file && !loading && error && <div className="repository-state error" role="alert"><strong>File unavailable</strong><p>{error}</p><Button onClick={retry}>Try again</Button></div>}
        {file && (source ? <>
            {link.line && !lineExists && <p role="status">Line {link.line} is beyond this file ({lines.length} lines).</p>}
            <RepositoryFileSource file={file} wrap={wrap} lines={lines} line={lineExists ? link.line : undefined} endLine={link.endLine} />
          </> : previewKind === 'html' ? <RepositoryHtmlPreview html={file.text} /> : <article className="assistant-blocks diff-markdown-preview" aria-label="Markdown preview">
            <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={repositoryUrlTransform} components={{
              pre: MarkdownPreviewCodeBlock,
              table: MarkdownTable,
              a: ({ href, children }) => <RepositoryLink href={href} documentPath={file.path} checkoutId={result.checkoutId}>{children}</RepositoryLink>,
              img: ({ alt }) => <span>[Image: {alt || 'image'}]</span>,
            }}>{file.text}</ReactMarkdown>
          </article>)}
      </div>
    </section>;
}
