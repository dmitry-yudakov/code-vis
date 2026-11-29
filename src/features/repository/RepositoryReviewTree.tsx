'use client';

import { useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import Typography from '@mui/material/Typography';
import { ShellIcon } from '@/features/shell/ShellIcon';
import { areaLabel, fileStatus, type ReviewDirectory, type ReviewFocus } from './repositoryReviewModel';

const PAGE_SIZE = 24;

export function RepositoryReviewTree({ root, expanded, focus, onExpand, onFocus }: {
  root: ReviewDirectory;
  expanded: ReadonlySet<string>;
  focus?: ReviewFocus;
  onExpand(path: string): void;
  onFocus(focus: ReviewFocus): void;
}) {
  const [limits, setLimits] = useState<Map<string, number>>(new Map());
  const branch = (directory: ReviewDirectory): ReactNode => {
    const open = expanded.has(directory.path);
    const label = areaLabel(directory.path);
    return <Box key={directory.path}>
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

  const children = (directory: ReviewDirectory, top = false) => {
    // The root files group has its own page state without colliding with real directory paths.
    const page = top ? '/' : directory.path;
    const limit = limits.get(page) ?? PAGE_SIZE;
    const directories = [...directory.directories.values()];
    const total = directories.length + directory.files.length;
    return <>
      {directories.slice(0, limit).map(branch)}
      {directory.files.slice(0, Math.max(0, limit - directories.length)).map(file => (
        <ListItemButton key={file.path} component="button" type="button" aria-label={`Review ${file.path}`}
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
      ))}
      {total > limit && <Button size="small" aria-label={`Show more in ${top ? 'changed areas' : areaLabel(directory.path)}`}
        onClick={() => setLimits(current => new Map(current).set(page, limit + PAGE_SIZE))}>
        Show more ({total - limit} left)
      </Button>}
    </>;
  };
  return <Box component="nav" aria-label="Changed files">
    {root.files.length > 0 && branch({ path: '', count: root.files.length, files: root.files, directories: new Map() })}
    {children({ ...root, files: [] }, true)}
  </Box>;
}
