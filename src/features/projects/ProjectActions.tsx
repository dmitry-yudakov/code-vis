'use client';

import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { useId, useState } from 'react';
import { ShellIcon } from '@/features/shell/ShellIcon';

export type ProjectAction = 'rename' | 'archive' | 'restore' | 'delete';

type ProjectActionsProps = {
  name: string;
  disabled?: boolean;
  id?: string;
} & ({ onAction(action: ProjectAction): void } | { onRenameWorktree?(): void; onCloseWorktree(): void });

export function ProjectActions(props: ProjectActionsProps) {
  const generatedId = useId();
  const { name, disabled, id = generatedId } = props;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const choose = (action: () => void) => {
    setAnchor(null);
    // Let the menu release its focus trap before the dialog records its opener.
    requestAnimationFrame(() => { anchor?.focus(); action(); });
  };
  return <>
    <IconButton id={id} type="button" disabled={disabled} aria-label={`Project actions for ${name}`}
      title={`Project actions for ${name}`} aria-haspopup="menu" aria-expanded={Boolean(anchor)}
      aria-controls={anchor ? `${id}-menu` : undefined} onClick={event => setAnchor(event.currentTarget)}>
      <ShellIcon name="ellipsis" />
    </IconButton>
    <Menu anchorEl={anchor} open={Boolean(anchor) && !disabled} onClose={() => { anchor?.focus(); setAnchor(null); }}
      disableRestoreFocus slotProps={{ list: { id: `${id}-menu`, 'aria-labelledby': id } }}>
      {'onCloseWorktree' in props
        ? [
          props.onRenameWorktree && <MenuItem key="rename" onClick={() => choose(props.onRenameWorktree!)}>Rename worktree</MenuItem>,
          <MenuItem key="close" title="Hide this tile on this device. Sessions stay in the project."
            onClick={props.onCloseWorktree}>Close in Arena</MenuItem>,
        ]
        : [
          <MenuItem key="rename" onClick={() => choose(() => props.onAction('rename'))}>Rename project</MenuItem>,
          <MenuItem key="archive" onClick={() => choose(() => props.onAction('archive'))}>Archive project</MenuItem>,
          <MenuItem key="delete" onClick={() => choose(() => props.onAction('delete'))}>Delete project</MenuItem>,
        ]}
    </Menu>
  </>;
}
