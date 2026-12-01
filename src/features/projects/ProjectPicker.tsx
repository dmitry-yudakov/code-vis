'use client';

import Button from '@mui/material/Button';
import ListItemButton from '@mui/material/ListItemButton';
import IconButton from '@mui/material/IconButton';
import TextField from '@mui/material/TextField';

import { machineApiBase } from '@/features/machines/routes';
import { DesktopPopover } from '@/features/shell/DesktopPopover';
import { ShellIcon } from '@/features/shell/ShellIcon';
import { useEffect, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { fuzzySearch } from '@/shared/fuzzySearch';
import type { ArenaMachineSnapshot, CheckoutSummary, DurableProject } from '@/shared/types';
import { ProjectLogo, ProjectLogoButton, projectLogoSource } from './ProjectLogo';
import type { ProjectAction } from './ProjectActions';

// A 360px results pane shows up to nine 40px rows, including a partially visible row.
const PICKER_LOGO_WARMUP_ROWS = 9;

function ProjectLogoWarmup({ sources }: { sources: (string | undefined)[] }) {
  // Native image elements share the document's image cache with the picker and Arena.
  return <div hidden>{sources.map(source => source && (
    // eslint-disable-next-line @next/next/no-img-element
    <img key={source} src={source} alt="" width={24} height={24} fetchPriority="low" />
  ))}</div>;
}

interface ProjectOption {
  key: string;
  name: string;
  detail?: string;
  checkout?: CheckoutSummary;
  current?: boolean;
  logo?: ReactNode;
  logoButton?: ReactNode;
  actions?: ReactNode;
  open(): void;
}

function projectCheckout(project: DurableProject, machineId: string | undefined, checkouts: ReadonlyMap<string, CheckoutSummary>) {
  const binding = project.repositories.find(repository => repository.role === 'primary') ?? project.repositories[0];
  return binding && binding.hostId === machineId ? checkouts.get(binding.checkoutId) : undefined;
}

function ProjectSearch({ options, children }: { options: ProjectOption[]; children?: ReactNode }) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [highlightedKey, setHighlightedKey] = useState<string>();
  const matches = fuzzySearch(options, query, option => option.name.replace(/\s/g, ''));
  const highlighted = matches.find(option => option.key === highlightedKey)
    ?? (!query.trim() ? matches.find(option => option.current) : undefined) ?? matches[0];
  const activeId = focused && highlighted ? `${listId}-${highlighted.key}` : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  return <>
    <TextField size="small" fullWidth placeholder="Search projects…" value={query}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onChange={event => { setQuery(event.target.value); setHighlightedKey(undefined); }}
      slotProps={{ htmlInput: {
        role: 'combobox', 'aria-label': 'Search projects', 'aria-autocomplete': 'list',
        'aria-controls': listId, 'aria-expanded': true, 'aria-activedescendant': activeId, autoComplete: 'off',
        onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
          if (!highlighted || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
            || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            if (!event.repeat) highlighted.open();
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const next = matches.indexOf(highlighted) + (event.key === 'ArrowDown' ? 1 : -1);
            setHighlightedKey(matches[(next + matches.length) % matches.length].key);
          }
        },
      } }}
    />
    {children}
    <div className="project-search-results" id={listId} role="listbox" aria-label="Projects">
      {matches.map(option => {
        const id = `${listId}-${option.key}`;
        const selected = focused ? option === highlighted : Boolean(option.current);
        const folder = option.checkout?.name;
        const branch = option.checkout?.branch || option.checkout?.worktreeCreation?.branch;
        const button = <ListItemButton key={option.key} id={id} component="button" type="button"
          role="option" aria-selected={selected} selected={selected} className="project-search-option" onClick={option.open}
          sx={{ gap: 1, px: 1, minHeight: 40, borderRadius: 1 }}>
          {option.logo}
          <span className="project-search-label">
            <strong title={option.name}>{option.name}</strong>
            {(option.detail || folder || branch) && <small>
              {option.detail && <span title={option.detail}>{option.detail}</span>}
              {folder && <span className="project-search-folder" title={folder}>{folder}</span>}
              {branch && <span className="project-search-branch" title={branch}>{branch}</span>}
            </small>}
          </span>
          {option.current && <i aria-hidden="true">✓</i>}
        </ListItemButton>;
        return option.logoButton ? <div className="project-record-option" key={option.key} role="presentation">
          {option.logoButton}{button}{option.actions}
        </div> : button;
      })}
    </div>
    {!matches.length && <p className="project-search-empty" role="status">
      {options.length ? 'No matching projects' : 'No projects available.'}
    </p>}
  </>;
}

export function ProjectPicker({ projects, checkouts, machineId, value, worktreeName, disabled, apiBase, shortcut, onChange, onCreate, onManage, onLogo }: {
  projects: DurableProject[];
  checkouts: CheckoutSummary[];
  machineId?: string;
  value?: string;
  worktreeName?: string;
  disabled?: boolean;
  apiBase?: string;
  shortcut?: boolean;
  onChange(value?: string): void;
  onCreate(name: string): void;
  onManage(project: DurableProject, action: ProjectAction): void;
  onLogo(project: DurableProject): void;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const activeProjects = projects.filter(project => !project.archivedAt);
  const selected = projects.find(project => project.id === value);
  const selectedName = selected ? `${selected.name}${worktreeName ? ` · ${worktreeName}` : ''}${selected.archivedAt ? ' (archived)' : ''}` : 'No project';
  const selectedIndex = activeProjects.findIndex(project => project.id === value);
  const firstWarmupRow = Math.max(0, selectedIndex + 1 - PICKER_LOGO_WARMUP_ROWS);
  const warmupSources = activeProjects.slice(firstWarmupRow, firstWarmupRow + PICKER_LOGO_WARMUP_ROWS)
    .filter(project => project !== selected).map(project => projectLogoSource(project, apiBase));
  const checkoutById = useMemo(() => new Map(checkouts.map(checkout => [checkout.id, checkout])), [checkouts]);

  return (
    <div className="project-picker-with-logo">
    {selected && <ProjectLogoButton project={selected} apiBase={apiBase} disabled={disabled} onClick={() => onLogo(selected)} />}
    {!disabled && <ProjectLogoWarmup sources={warmupSources} />}
    <DesktopPopover className="project-search-picker" triggerClassName="project-search-trigger" disabled={disabled}
      label={`Project: ${selectedName}`} width={390} placement="bottom-start" shortcutKey={shortcut ? 'k' : undefined}
      focusOnKeyboardOpen
      summary={<><span>{selectedName}</span><ShellIcon name="chevronDown" /></>}>
      {(close) =>
        <ProjectSearch options={[
          { key: 'loose', name: 'No project', detail: 'Loose sessions', current: !value, open: () => { onChange(undefined); close(); } },
          ...activeProjects.map(project => ({
            key: project.id, name: project.name, current: project.id === value,
            checkout: projectCheckout(project, machineId, checkoutById),
            open: () => { onChange(project.id); close(); },
            logoButton: <ProjectLogoButton project={project} apiBase={apiBase} loading="lazy" onClick={() => { close(); onLogo(project); }} />,
            actions: <>
              <IconButton type="button" aria-label={`Rename ${project.name}`} onClick={() => { close(); onManage(project, 'rename'); }}>✎</IconButton>
              <IconButton type="button" aria-label={`Archive ${project.name}`} title="Archive project" onClick={() => { close(); onManage(project, 'archive'); }}><ShellIcon name="archive" /></IconButton>
              <IconButton type="button" aria-label={`Delete ${project.name}`} onClick={() => { close(); onManage(project, 'delete'); }}>×</IconButton>
            </>,
          })),
        ]}>
          <Button type="button" sx={{ display: 'flex', ml: 'auto', mt: 0.5 }} onClick={() => setCreating(true)}>New project</Button>
          {creating && (
            <form className="project-create-form" onSubmit={(event) => {
              event.preventDefault();
              if (!name.trim()) return;
              onCreate(name.trim());
              setName('');
              setCreating(false);
            }}>
              <TextField autoFocus value={name} placeholder="Project name" onChange={(event) => setName(event.target.value)} slotProps={{ htmlInput: { "maxLength": 200, "aria-label": "Project name" } }} />
              <Button type="submit" disabled={!name.trim()}>Create</Button>
              <Button type="button" onClick={() => { setCreating(false); setName(''); }}>Cancel</Button>
            </form>
          )}
        </ProjectSearch>
      }
    </DesktopPopover>
    </div>
  );
}

export function ArenaProjectPicker({ machines, shortcut, preloadLogos, onOpen }: {
  machines: ArenaMachineSnapshot[];
  shortcut: boolean;
  preloadLogos: boolean;
  onOpen(projectId: string, machineId: string): void;
}) {
  const localMachineId = machines.find(({ machine }) => machine.kind === 'local')?.machine.id;
  const onlineMachines = machines.filter(({ machine }) => machine.state === 'online');
  const warmupSources = preloadLogos ? onlineMachines.flatMap(({ machine, projects }) => {
    const apiBase = machineApiBase(machine.id, localMachineId);
    return projects.filter(project => !project.archivedAt).slice(0, PICKER_LOGO_WARMUP_ROWS).map(project => projectLogoSource(project, apiBase));
  }).slice(0, PICKER_LOGO_WARMUP_ROWS) : [];
  return <>
    {preloadLogos && <ProjectLogoWarmup sources={warmupSources} />}
    <DesktopPopover className="project-search-picker" triggerClassName="project-search-trigger" label="Projects"
      width={390} placement="bottom-start" shortcutKey={shortcut ? 'k' : undefined} focusOnKeyboardOpen
      summary={<><span>Projects</span><ShellIcon name="chevronDown" /></>}>
      {close => <ProjectSearch options={onlineMachines.flatMap(({ machine, projects, checkouts }) => {
        const apiBase = machineApiBase(machine.id, localMachineId);
        const checkoutById = new Map(checkouts.map(checkout => [checkout.id, checkout]));
        return projects.filter(project => !project.archivedAt).map(project => ({
          key: `${machine.id}:${project.id}`, name: project.name,
          detail: machines.length > 1 ? machine.label : undefined,
          checkout: projectCheckout(project, machine.id, checkoutById),
          logo: <ProjectLogo project={project} apiBase={apiBase} loading="lazy" placeholder />,
          open: () => { close(); onOpen(project.id, machine.id); },
        }));
      })} />}
    </DesktopPopover>
  </>;
}
