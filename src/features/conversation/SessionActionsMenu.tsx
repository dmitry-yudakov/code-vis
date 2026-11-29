'use client';

import IconButton from '@mui/material/IconButton';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { useId, useState } from 'react';
import { ShellIcon } from '@/features/shell/ShellIcon';

export function SessionActionsMenu({ onBench, onArchive, onExport, benchDisabledReason, archiveDisabledReason }: {
  onBench(): void;
  onArchive(): void;
  onExport(): void;
  benchDisabledReason?: string;
  archiveDisabledReason?: string;
}) {
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const choose = (action: () => void) => {
    setAnchor(null);
    action();
  };
  return <>
    <IconButton id={id} type="button" className="drawer-session-action" title="Session actions" aria-label="Session actions"
      aria-haspopup="menu" aria-expanded={Boolean(anchor)} aria-controls={anchor ? `${id}-menu` : undefined}
      onClick={event => setAnchor(event.currentTarget)}>
      <ShellIcon name="ellipsis" />
    </IconButton>
    <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}
      slotProps={{ list: { id: `${id}-menu`, 'aria-labelledby': id }, paper: { sx: { maxWidth: 260 } } }}>
      <MenuItem disabled={Boolean(benchDisabledReason)} aria-label="Bench session" aria-description={benchDisabledReason}
        sx={{ whiteSpace: 'normal' }} onClick={() => choose(onBench)}>
        <ListItemText primary="Bench session" secondary={benchDisabledReason} />
      </MenuItem>
      <MenuItem disabled={Boolean(archiveDisabledReason)} aria-description={archiveDisabledReason}
        onClick={() => choose(onArchive)}>Archive session</MenuItem>
      <MenuItem onClick={() => choose(onExport)}>Export session</MenuItem>
    </Menu>
  </>;
}
