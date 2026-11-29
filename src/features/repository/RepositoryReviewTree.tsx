'use client';

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import Typography from '@mui/material/Typography';
import { ShellIcon } from '@/features/shell/ShellIcon';
import { areaLabel, fileStatus, type ReviewDirectory, type ReviewFocus } from './repositoryReviewModel';

const PAGE_SIZE = 24;

function pagesForFocus(root: ReviewDirectory, focus: ReviewFocus): [string, number][] {
  const pages: [string, number][] = [];
  const parts = focus.path.split('/');
  let current = root;
  for (const part of focus.kind === 'file' ? parts.slice(0, -1) : parts) {
    const directory = current.directories.get(part);
    if (!directory) return pages;
    const index = [...current.directories.keys()].indexOf(part);
    pages.push([current.path || '/', Math.floor(index / PAGE_SIZE)]);
    current = directory;
  }
  if (focus.kind === 'file') {
    const index = current.files.findIndex(file => file.path === focus.path);
    // Root files are rendered under their own group, separately from root directories.
    const preceding = current === root ? 0 : current.directories.size;
    if (index >= 0) pages.push([current.path, Math.floor((preceding + index) / PAGE_SIZE)]);
  }
  return pages;
}

export function RepositoryReviewTree({ root, expanded, focus, onExpand, onFocus }: {
  root: ReviewDirectory;
  expanded: ReadonlySet<string>;
  focus?: ReviewFocus;
  onExpand(path: string): void;
  onFocus(focus: ReviewFocus): void;
}) {
  const [openPages, setOpenPages] = useState<Map<string, Set<number>>>(new Map());
  useEffect(() => {
    if (!focus?.path) return;
    const reveal = pagesForFocus(root, focus).filter(([, page]) => page > 0);
    if (!reveal.length) return;
    setOpenPages(current => {
      const next = new Map(current);
      for (const [path, page] of reveal) next.set(path, new Set(next.get(path)).add(page));
      return next;
    });
  }, [focus, root]);
  const branch = (directory: ReviewDirectory): ReactNode => {
    const open = expanded.has(directory.path);
    const label = areaLabel(directory.path);
    return <Box key={'directory:' + directory.path}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
        <ListItemButton component="button" type="button" aria-label={`${label}, ${directory.count} changed files`}
          aria-expanded={open} selected={focus?.kind === 'area' && focus.path === directory.path}
          title={label} onClick={() => onExpand(directory.path)}
          sx={{ minWidth: 0, gap: 0.75, borderRadius: 1, px: 0.75, py: 0.4, textAlign: 'left' }}>
          <ShellIcon name={open ? 'chevronDown' : 'chevronRight'} />
          <ShellIcon name="folder" />
          <Typography component="span" variant="body2" sx={{ flex: 1, overflowWrap: 'anywhere' }}>{label.split('/').at(-1)}</Typography>
          <Typography component="span" variant="caption" color="text.secondary">{directory.count}</Typography>
        </ListItemButton>
        <IconButton size="small" aria-label={`Trace ${label}`} title={`Trace imports for ${label}`}
          onClick={() => onFocus({ kind: 'area', path: directory.path })}><ShellIcon name="arrowUpRight" /></IconButton>
      </Box>
      {open && <Box sx={{ ml: 1, pl: 0.75, borderLeft: 1, borderColor: 'divider' }}>{children(directory)}</Box>}
    </Box>;
  };

  const fileRow = (file: ReviewDirectory['files'][number]) => (
    <ListItemButton key={'file:' + file.path} component="button" type="button" aria-label={`Review ${file.path}`}
      aria-description={file.previousPath ? `${fileStatus(file)}, from ${file.previousPath}` : fileStatus(file)}
      aria-pressed={focus?.kind === 'file' && focus.path === file.path} title={file.path}
      selected={focus?.kind === 'file' && focus.path === file.path}
      onClick={() => onFocus({ kind: 'file', path: file.path })}
      sx={{ width: '100%', minWidth: 0, gap: 0.75, borderRadius: 1, px: 0.75, py: 0.4, alignItems: 'start', textAlign: 'left' }}>
      <ShellIcon name="file" />
      <Box component="span" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        <Typography component="span" variant="body2">{file.path.split('/').at(-1)}</Typography>
        {file.previousPath && <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>From {file.previousPath}</Typography>}
      </Box>
      <Typography component="span" variant="caption" color="text.secondary">{fileStatus(file)}</Typography>
    </ListItemButton>
  );

  const children = (directory: ReviewDirectory, top = false) => {
    // Root files have their own page state, separate from the root directory list.
    const path = top ? '/' : directory.path;
    const entries = [...directory.directories.values(), ...directory.files];
    const pages = [0, ...(openPages.get(path) ?? [])].filter(page => page * PAGE_SIZE < entries.length).sort((a, b) => a - b);
    const shown = pages.reduce((count, page) => count + Math.min(PAGE_SIZE, entries.length - page * PAGE_SIZE), 0);
    const gap = pages.findIndex((page, index) => page !== index);
    const nextPage = gap < 0 ? pages.length : gap;
    return <>
      {pages.map((page, index) => {
        const hidden = (page - (pages[index - 1] ?? -1) - 1) * PAGE_SIZE;
        return <Fragment key={page}>
          {hidden > 0 && <Typography component="div" variant="caption" color="text.secondary" sx={{ px: 1, py: 0.5 }}>
            {hidden} earlier items hidden
          </Typography>}
          {entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(entry => 'directories' in entry ? branch(entry) : fileRow(entry))}
        </Fragment>;
      })}
      {shown < entries.length && <Button size="small" aria-label={`Show more in ${top ? 'changed areas' : areaLabel(directory.path)}`}
        onClick={() => setOpenPages(current => new Map(current).set(path, new Set(current.get(path)).add(nextPage)))}>
        Show more ({entries.length - shown} left)
      </Button>}
    </>;
  };
  return <Box component="nav" aria-label="Changed files">
    {root.files.length > 0 && branch({ path: '', count: root.files.length, files: root.files, directories: new Map() })}
    {children({ ...root, files: [] }, true)}
  </Box>;
}
