'use client';

import TextField from '@mui/material/TextField';
import Paper from '@mui/material/Paper';
import IconButton from '@mui/material/IconButton';
import ListItemButton from '@mui/material/ListItemButton';
import Alert from '@mui/material/Alert';
import { AttachmentChip } from './AttachmentChip';
import { useRepositoryFiles } from '@/features/repository/RepositoryFilesProvider';

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { DraftSource } from './draftLifecycle';
import type { ThemeName } from '@/shared/design/tokens';
import { AGENT_MODES, isLaunchMode } from '@/shared/agentModes';
import type { AgentExecution, AgentMode, AgentProvider, CanvasTarget, InstructionsLine, ModelChoices, ModelSelection, SecurityLevel } from '@/shared/types';
import { nativeClaudeIsolationIssue } from '@/shared/globalInstructions';
import { canvasTargetId } from '@/features/conversation/sessionStore';
import type { RecentCanvas } from '@/features/conversation/recentCanvases';
import { AGENT_MODE_LABELS, agentModeHint, agentModeTooltip, effortLabel, executionModeHint } from '@/features/agents/toolActivity';
import { CanvasThumbnail } from '@/features/diagram/components/CanvasThumbnail';
import { offeredEfforts, offeredModelSelection } from '@/shared/modelChoices';
import Button from '@mui/material/Button';
import { DesktopPopover } from '@/features/shell/DesktopPopover';
import { ShellIcon } from '@/features/shell/ShellIcon';
import type { TextFile } from '@/shared/textFiles';
import { carriesFiles, pastedImageFiles, pendingImageDetail, type PendingImage } from './imageAttachments';
import { chatCommand } from './chatCommands';
import { useChatCommandInput } from './ChatCommandInput';

const MOBILE_INPUT_QUERY = '(max-width: 620px), (pointer: coarse)';

const ICON_PATHS = {
  plus: 'M12 5v14M5 12h14',
  chevronDown: 'm6 9 6 6 6-6',
  chevronUp: 'm6 15 6-6 6 6',
  check: 'M20 6 9 17l-5-5',
  local: 'M5.5 5h13A1.5 1.5 0 0 1 20 6.5v8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 14.5v-8A1.5 1.5 0 0 1 5.5 5zM2 19h20',
  docker: 'M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.3 7 12 12l8.7-5M12 22V12',
  pen: 'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z',
  report: 'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7',
};

function Icon({ name }: { name: keyof typeof ICON_PATHS }) {
  return <svg className="composer-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICON_PATHS[name]} /></svg>;
}

/**
 * A MUI popover of the composer, opening upward. Escape or a press outside closes it, and so
 * does a running turn when the menu is disabled by one. Choosing an item closes it and returns focus
 * to its trigger.
 */
function ComposerMenu({ className, label, summary, disabled = false, color = 'primary', children }: {
  className: string;
  label: string;
  summary: ReactNode;
  disabled?: boolean;
  color?: 'primary' | 'warning' | 'error' | 'inherit';
  children(close: () => void): ReactNode;
}) {
  return (
    <DesktopPopover group="composer-picker" className={`composer-menu ${className}`} label={label} summary={summary} disabled={disabled} color={color} anchorSelector=".instruction-composer">
      {children}
    </DesktopPopover>
  );
}

/**
 * One choice of a composer menu: its name, and a line under it. The line and a longer title, when
 * there is one, are its accessible description.
 */
function MenuItem({ role, label, detail, checked, disabled, title, className, lead, children, onClick }: {
  role: 'radio' | 'menuitem' | 'menuitemcheckbox';
  label: string;
  detail?: string;
  checked?: boolean;
  disabled?: boolean;
  title?: string;
  className?: string;
  lead?: ReactNode;
  children?: ReactNode;
  onClick(): void;
}) {
  const id = useId();
  const longTitle = title && title !== detail ? title : undefined;
  const describedBy = [detail && `${id}-detail`, longTitle && `${id}-title`].filter(Boolean).join(' ');
  return (
    <ListItemButton component="button" type="button" role={role} aria-checked={checked} aria-label={label} aria-describedby={describedBy || undefined}
      className={className} selected={checked} sx={{ gap: 1, width: '100%', whiteSpace: 'normal', textAlign: 'left' }} disabled={disabled} title={title} onClick={onClick}>
      {lead}
      <span className="menu-item-text"><span>{label}</span>{detail && <small id={`${id}-detail`}>{detail}</small>}</span>
      {longTitle && <span id={`${id}-title`} hidden>{longTitle}</span>}
      {children}
    </ListItemButton>
  );
}

const MORE_NATIVE = 'Native runs Claude and Codex with your own settings, hooks, and MCP servers in writing modes, and adds Accept edits and Full access. Set CODEAI_SECURITY_LEVEL=native on this computer and restart CodeAI.';
const NATIVE_SETTING = 'Set CODEAI_SECURITY_LEVEL on this computer and restart CodeAI to change its security level.';

function ModePicker({ mode, execution, unsupportedModes, disabled, onChange, level, provider, isolated }: {
  mode: AgentMode;
  execution: AgentExecution;
  unsupportedModes: AgentMode[];
  disabled: boolean;
  onChange(mode: AgentMode): void;
  level: SecurityLevel;
  provider: AgentProvider;
  isolated: boolean;
}) {
  return (
    <ComposerMenu className={`mode-menu mode-${mode}`} disabled={disabled} color={mode === 'auto' ? 'inherit' : mode === 'full' ? 'error' : ['agent', 'edits'].includes(mode) ? 'warning' : 'primary'}
      label={`Mode: ${AGENT_MODE_LABELS[mode]}. ${agentModeHint(mode, execution, level, provider)}`}
      summary={<>{AGENT_MODE_LABELS[mode]}<Icon name="chevronDown" /></>}>
      {(close) => (
        <div role="radiogroup" aria-label="Agent mode">
          {AGENT_MODES.filter((item) => isLaunchMode(item)
            || !unsupportedModes.includes(item) && execution === 'local' && (level === 'native' || item === 'auto')).map((item) => {
            const reason = nativeClaudeIsolationIssue({ provider, execution, level, mode: item, choice: isolated ? 'isolated' : undefined }) || (unsupportedModes.includes(item)
              ? `${AGENT_MODE_LABELS[item]} is unavailable for this provider and execution. Check provider setup.`
              : undefined);
            return (
              <MenuItem key={item} role="radio" className={`mode-choice mode-choice-${item}`} checked={mode === item}
                disabled={disabled || Boolean(reason)} label={AGENT_MODE_LABELS[item]}
                detail={reason || agentModeHint(item, execution, level, provider)} title={reason || agentModeTooltip(item, execution, level, provider)}
                lead={<Icon name="check" />}
                onClick={() => { onChange(item); close(); }} />
            );
          })}
          {execution === 'local' && level === 'guarded' && <p title={MORE_NATIVE}>More modes at Native</p>}
        </div>
      )}
    </ComposerMenu>
  );
}

function AttachMenu({ canvases, attachedIds, theme, sketchDisabled, onToggle, onOpenHistory, onNewSketch, onOpenReports, onChooseFiles }: {
  canvases: RecentCanvas[];
  attachedIds: string[];
  theme: ThemeName;
  sketchDisabled: boolean;
  onToggle(id: string): void;
  onOpenHistory(): void;
  onNewSketch(): void;
  onOpenReports?(): void;
  onChooseFiles?(): void;
}) {
  return (
    <ComposerMenu className="attach-menu" label="Attach" summary={<Icon name="plus" />}>
      {(close) => (<>
        <span className="composer-menu-heading">This session</span>
        {!canvases.length && <p>No diagrams or sketches yet.</p>}
        <div role="menu" aria-label="Attach to the next instruction">
          {canvases.map((canvas) => {
            const attached = attachedIds.includes(canvas.id);
            return (
              <MenuItem key={canvas.id} role="menuitemcheckbox" checked={attached} label={canvas.title} detail={canvas.detail}
                // The thumbnail renders once the open menu shows it, one Mermaid render at a time.
                lead={<CanvasThumbnail
                  artifact={canvas.target.kind === 'diagram' ? canvas.target.artifact : undefined}
                  sketch={canvas.target.kind === 'sketch' ? canvas.target.sketch : undefined}
                  marks={canvas.marks}
                  theme={theme}
                  fallback={canvas.target.kind === 'sketch' ? '✎' : '◇'}
                />}
                onClick={() => { onToggle(canvas.id); close(); }}>
                {attached && <span className="menu-item-check"><Icon name="check" />{canvas.active && 'Included'}</span>}
              </MenuItem>
            );
          })}
          <MenuItem role="menuitem" className="attach-more" label="All history…" onClick={() => { onOpenHistory(); close(); }} />
          {onChooseFiles && <MenuItem role="menuitem" label="Files or screenshot…" onClick={() => { onChooseFiles(); close(); }} />}
          <span role="separator" />
          <MenuItem role="menuitem" label="New sketch" detail="Draw, then send the drawing as the instruction" lead={<Icon name="pen" />}
            disabled={sketchDisabled}
            onClick={() => { onNewSketch(); close(); }} />
          {onOpenReports && (
            <MenuItem role="menuitem" label="Headset report…" detail="CodeAI's own project" lead={<Icon name="report" />}
              onClick={() => { onOpenReports(); close(); }} />
          )}
        </div>
      </>)}
    </ComposerMenu>
  );
}

interface ComposerContinuation {
  /** Why the session cannot continue in the other execution now. */
  unavailable?: string;
  /** A new session is being created. */
  busy?: boolean;
  onContinue(): void;
}

// Claude keeps the prompt its provider session started with, so the line is about what starts next.
const TAKES_EFFECT = 'A change reaches the next Docker Codex turn and a Claude agent\'s next provider session.';
const INSTRUCTIONS_LINE: Record<InstructionsLine, { label: string; title: string }> = {
  global: { label: 'global instructions', title: `This agent gets your global instructions. ${TAKES_EFFECT}` },
  isolated: { label: 'isolated', title: `This agent runs without your global instructions. ${TAKES_EFFECT}` },
  unavailable: {
    label: 'global instructions unavailable',
    title: 'Global instructions are on for this agent, but this machine has none it can give it. Global instructions in Machine settings shows why.',
  },
};

/**
 * Where the turn runs, as a menu that continues the session in the other execution, then the mode's
 * hint, or that a continuation is being created, and last whether the addressed agent gets the
 * user's global instructions.
 */
export function ExecutionLine({ id, execution, mode, continuation, instructions, level, provider, onKeyDown }: {
  id?: string;
  execution: AgentExecution;
  mode: AgentMode;
  continuation: ComposerContinuation;
  instructions?: InstructionsLine;
  level: SecurityLevel;
  provider: AgentProvider;
  onKeyDown?(event: KeyboardEvent<HTMLDivElement>): void;
}) {
  const name = execution === 'docker' ? 'Docker' : 'Local';
  const other = execution === 'docker' ? 'Local' : 'Docker';
  return (
    <div id={id} className="execution-line" onKeyDown={onKeyDown}>
      {/* Two pieces: where a narrow panel has no room for both, the second moves under the first whole. */}
      <div className="execution-part">
      <ComposerMenu className="execution-menu" label={`Execution: ${name}`}
        summary={<><Icon name={execution === 'docker' ? 'docker' : 'local'} />{name}<Icon name="chevronUp" /></>}>
        {(close) => (<>
          <span className="composer-menu-heading">{name} session</span>
          <p>{executionModeHint(mode, execution, level, provider)}</p>
          {instructions && <p title={INSTRUCTIONS_LINE[instructions].title}>{INSTRUCTIONS_LINE[instructions].label}</p>}
          <div role="menu" aria-label="Execution">
            <MenuItem role="menuitem" label={`Continue in ${other}…`} disabled={continuation.busy || Boolean(continuation.unavailable)}
              detail={continuation.unavailable || 'Opens a new session with an editable recap.'}
              onClick={() => { continuation.onContinue(); close(); }} />
          </div>
        </>)}
      </ComposerMenu>
      {execution === 'local' && level === 'native' && <span className="execution-instructions" title={NATIVE_SETTING}>Native</span>}
      <span aria-hidden="true">·</span>
      <span className="execution-hint">
        {continuation.busy ? `Creating a ${other} session…` : executionModeHint(mode, execution, level, provider)}
      </span>
      </div>
      {instructions && (
        <div className="execution-part instructions-part">
          <span aria-hidden="true">·</span>
          <span className="execution-instructions" title={INSTRUCTIONS_LINE[instructions].title}>{INSTRUCTIONS_LINE[instructions].label}</span>
        </div>
      )}
    </div>
  );
}

const DEFAULT_MODEL_TITLE = 'No override. A machine that sets a default model sends it; otherwise a new agent starts on the provider default and an agent that already ran keeps its last model.';
const DEFAULT_EFFORT_TITLE = 'No override. A new agent starts on the model default; an agent that already ran keeps its last effort.';

/** The model and effort the machine lists for the addressed agent's provider. Absent when it lists none. */
export function ModelMenu({ choices, selection, disabled, onChange }: {
  choices?: ModelChoices;
  selection: ModelSelection;
  disabled: boolean;
  onChange(selection: ModelSelection): void;
}) {
  const models = choices?.models ?? [];
  if (!models.length && !choices?.efforts?.length) return null;
  const efforts = offeredEfforts(choices, selection.model);
  const modelLabel = models.find((item) => item.id === selection.model)?.label ?? 'Default';
  const label = selection.effort ? `${modelLabel} · ${effortLabel(selection.effort)}` : modelLabel;
  // Offered-only: a model that does not allow the current effort resets it to Default.
  const choose = (next: ModelSelection) => onChange(offeredModelSelection(next, choices));
  const option = (key: string, label: string, checked: boolean, title: string | undefined, next: ModelSelection) => (
    <Button sx={{ maxWidth: '100%', overflowWrap: 'anywhere' }} key={key} type="button" role="radio" aria-checked={checked} variant={checked ? 'contained' : 'outlined'}
      disabled={disabled} title={title} onClick={() => choose(next)}>{label}</Button>
  );
  return (
    <DesktopPopover group="composer-picker" className="model-menu" disabled={disabled} label={`Model and effort for this agent's next turn: ${label}`} summary={label} anchorSelector=".instruction-composer">
      {() => <div className="model-options">
        <span>Model</span>
        <div role="radiogroup" aria-label="Model">
          {option(':default', 'Default', !selection.model, DEFAULT_MODEL_TITLE, { effort: selection.effort })}
          {models.map((item) => option(item.id, item.label, selection.model === item.id, undefined, { model: item.id, effort: selection.effort }))}
        </div>
        {efforts.length > 0 && <>
          <span>Effort</span>
          <div role="radiogroup" aria-label="Effort">
            {option(':default', 'Default', !selection.effort, DEFAULT_EFFORT_TITLE, { model: selection.model })}
            {efforts.map((effort) => option(effort, effortLabel(effort), selection.effort === effort, undefined, { model: selection.model, effort }))}
          </div>
        </>}
      </div>}
    </DesktopPopover>
  );
}

export interface PendingReportChip {
  id: string;
  label: string;
}

export function InstructionComposer({
  agentControl, settingsControl, draft, running, cancelReady = true, queueReady, queueing, sendBlocked, autoFocus, autoFocusRequest, focusRequest, onFocusRequestHandled, attached, reports = [], images = [], files = [], onRemoveFile, activeDiagramId, markCounts, mode, unsupportedModes,
  modelChoices, modelSelection, sendContext, theme, recentCanvases, continuation, onChange, onModeChange, onModelSelectionChange, onSend, onQueue, onCancel, onArchiveAllowedChange,
  onNewChat, onArchive, newChatDisabledReason, archiveDisabledReason,
  onRemoveAttachment, onRemoveReport, onAddImages, onRemoveImage, onOpenImage, onToggleAttachment, onOpenHistory, onNewSketch, onOpenReports,
  execution = 'local', instructions, securityLevel = 'guarded', provider = 'claude', isolated = false,
}: {
  agentControl?: ReactNode;
  settingsControl?: ReactNode;
  draft: DraftSource;
  execution?: AgentExecution;
  securityLevel?: SecurityLevel;
  provider?: AgentProvider;
  isolated?: boolean;
  /** What the addressed agent's next turn gets; absent while the executing machine's switch is unknown. */
  instructions?: InstructionsLine;
  theme: ThemeName;
  /** The attach menu's canvases: the active one first, then the newest others. */
  recentCanvases: RecentCanvas[];
  continuation: ComposerContinuation;
  running: boolean;
  cancelReady?: boolean;
  queueReady?: boolean;
  queueing?: boolean;
  sendBlocked?: string;
  autoFocus?: boolean;
  /** Session-opening focus is skipped on phones and touch devices. */
  autoFocusRequest?: string;
  /** Deliberate editing, such as choosing a starter, also focuses on mobile. */
  focusRequest?: string;
  onFocusRequestHandled?(): void;
  attached: CanvasTarget[];
  /** CodeAI reports for the next message; each is enough to send on its own. */
  reports?: PendingReportChip[];
  /** Pasted or dropped images for the next message; each is enough to send on its own. */
  images?: PendingImage[];
  files?: TextFile[];
  onRemoveFile?(index: number): void;
  activeDiagramId?: string;
  markCounts: Record<string, number>;
  mode: AgentMode;
  unsupportedModes: AgentMode[];
  /** Server-owned choices for the addressed agent's provider on the executing machine. */
  modelChoices?: ModelChoices;
  /** Already reduced to what the provider lists. */
  modelSelection: ModelSelection;
  /** Addressed participant and canvas marks owned outside the composer. */
  sendContext?: string;
  onChange(value: string): void;
  onModeChange(mode: AgentMode): void;
  onModelSelectionChange(selection: ModelSelection): void;
  onSend(): void;
  onQueue?(): void;
  onCancel(): void;
  /** Existing sessions handle /autoclose (on by default) without an agent turn. */
  onArchiveAllowedChange?(allowed: boolean): Promise<void>;
  onNewChat?(): Promise<boolean>;
  onArchive?(): Promise<boolean>;
  newChatDisabledReason?: string;
  archiveDisabledReason?: string;
  onRemoveAttachment(id: string): void;
  onRemoveReport?(id: string): void;
  /** Files pasted into the field, which are all images, or dropped on the composer, which may be anything. */
  onAddImages?(files: File[]): void;
  onRemoveImage?(id: string): void;
  onOpenImage?(id: string): void;
  /** The same toggle as History's Attach next. */
  onToggleAttachment(id: string): void;
  onOpenHistory(): void;
  onNewSketch(): void;
  /** Present only in CodeAI's own project, where the Reports view exists. */
  onOpenReports?(): void;
}) {
  const value = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot);
  const repositoryFiles = useRepositoryFiles();
  const activeFile = repositoryFiles?.activeFile;
  const fileInput = useRef<HTMLInputElement>(null);
  const [settingsExpanded, setSettingsExpanded] = useState(false);
  const settingsId = useId();
  const executionId = `${settingsId}-execution`;
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const closeSettingsOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || !settingsExpanded
      || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    setSettingsExpanded(false);
    settingsTrigger.current?.focus();
  };
  const [dropTarget, setDropTarget] = useState(false);
  const commandBusy = useRef(false);
  const [commandPending, setCommandPending] = useState(false);
  const [commandFeedback, setCommandFeedback] = useState<{ severity: 'success' | 'error'; text: string }>();
  const localCommands = Boolean(onArchiveAllowedChange);
  const commandInput = useChatCommandInput(value, text => { setCommandFeedback(undefined); onChange(text); }, localCommands && !commandPending);
  const { ref } = commandInput;
  const localCommand = localCommands ? chatCommand(value) : undefined;
  const context = [sendContext, mode, modelSelection.model, modelSelection.effort,
    attached.map(canvasTargetId).join(','), reports.map(report => report.id).join(','),
    images.length ? images : undefined, files.length ? files : undefined, JSON.stringify(activeFile)];
  const send = running ? queueReady ? onQueue : undefined : onSend;
  const blockedSend = Boolean(sendBlocked || queueing);
  const latestSend = useRef({ draft, context, send, running, blocked: blockedSend, mounted: true });
  latestSend.current = { draft, context, send, running, blocked: blockedSend, mounted: true };
  useEffect(() => () => { latestSend.current.mounted = false; }, []);
  // A drawing, a report, or an image is an instruction in itself, so such a turn does not need typed text.
  const canSend = Boolean(value.trim()) || attached.some((canvas) => canvas.kind === 'sketch') || reports.length > 0 || images.length > 0 || files.length > 0;
  const submit = async () => {
    if (commandBusy.current) return;
    const submitted = draft.getSnapshot();
    const submittedContext = latestSend.current.context;
    const command = localCommands ? chatCommand(submitted) : undefined;
    if (!command) {
      if (canSend && !blockedSend) send?.();
      return;
    }
    commandInput.dismiss();
    if (command.kind === 'invalid') {
      setCommandFeedback({ severity: 'error', text: command.usage });
      return;
    }
    const blocked = command.kind !== 'autoclose' && running ? 'Wait for this turn to finish.'
      : command.kind === 'archive' ? archiveDisabledReason : command.kind === 'new' ? newChatDisabledReason : undefined;
    if (blocked) { setCommandFeedback({ severity: 'error', text: blocked }); return; }
    // Keep observing this session's draft even if navigation remounts the composer during the save.
    let edited = false;
    const unsubscribe = draft.subscribe(() => { if (draft.getSnapshot() !== submitted) edited = true; });
    commandBusy.current = true;
    setCommandPending(true);
    setCommandFeedback(undefined);
    try {
      if (command.kind === 'autoclose') await onArchiveAllowedChange!(command.allowed);
      else {
        const succeeded = await (command.kind === 'new' ? onNewChat?.() : onArchive?.());
        if (!succeeded) throw new Error(command.kind === 'new' ? 'Could not create the session. Try again.' : 'Could not archive the session. Try again.');
      }
      if (!edited && draft.getSnapshot() === submitted) {
        const remaining = command.kind === 'autoclose' ? command.remainingText || '' : '';
        onChange(remaining);
        // Navigation, a new run or changed send choices leave the remaining message as a draft.
        const owner = latestSend.current;
        if (remaining && owner.mounted && owner.draft === draft && (!owner.running || running) && !owner.blocked
          && owner.context.every((item, index) => item === submittedContext[index])) owner.send?.();
      }
      if (command.kind === 'autoclose') setCommandFeedback({ severity: 'success', text: `Auto-close ${command.allowed ? 'enabled' : 'disabled'}.` });
    } catch (cause) {
      setCommandFeedback({ severity: 'error', text: cause instanceof Error ? cause.message : 'Could not run the command. Try again.' });
    } finally {
      unsubscribe();
      commandBusy.current = false;
      setCommandPending(false);
      ref.current?.focus();
    }
  };
  const takesDrop = Boolean(onAddImages);
  // A dragged file is always taken here: left to the browser, a drop would replace the page with the file.
  const dragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = takesDrop ? 'copy' : 'none';
    setDropTarget(takesDrop);
  };
  const dragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(false);
  };
  const drop = (event: DragEvent<HTMLDivElement>) => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    setDropTarget(false);
    if (takesDrop) onAddImages?.(Array.from(event.dataTransfer.files));
  };
  // An image on the clipboard becomes a chip, and nothing is put into the text.
  const paste = (event: ClipboardEvent<HTMLDivElement>) => {
    const files = pastedImageFiles(event.clipboardData);
    if (!files.length || !onAddImages) return;
    event.preventDefault();
    onAddImages(files);
  };
  useEffect(() => {
    // Opening a session should not bring up the on-screen keyboard on phones or touch devices.
    if (window.matchMedia(MOBILE_INPUT_QUERY).matches) return;
    // Header navigation owns keyboard focus; explicit focus requests still win.
    if (autoFocus && !document.activeElement?.closest('.header-breadcrumbs')) ref.current?.focus();
  }, [autoFocus]);
  useEffect(() => {
    if (!(focusRequest || autoFocusRequest) || !ref.current) return;
    if (focusRequest || !window.matchMedia(MOBILE_INPUT_QUERY).matches) ref.current.focus();
    onFocusRequestHandled?.();
  }, [focusRequest, autoFocusRequest, onFocusRequestHandled]);
  useEffect(() => {
    const field = ref.current;
    if (!field) return;
    const fit = () => {
      field.style.height = 'auto';
      field.style.height = `${Math.min(field.scrollHeight, 260)}px`;
    };
    fit();
    let width = field.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const nextWidth = field.getBoundingClientRect().width;
      if (nextWidth === width) return;
      width = nextWidth;
      fit();
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [value]);
  return (
    <div className="composer-layout">
    {agentControl && <div className="composer-agent">{agentControl}</div>}
    <Paper sx={{ p: 1.5, borderRadius: '14px' }} className={`instruction-composer${dropTarget ? ' drop-target' : ''}`} onDragOver={dragOver} onDragLeave={dragLeave} onDrop={drop}>
      {commandInput.list}
      {repositoryFiles?.contextCandidate && <div className="attachment-chips" aria-label="File context">
        {activeFile ? <AttachmentChip removeLabel="Remove active file from context" onRemove={() => repositoryFiles.setContextIncluded(false)}>
          <span title="Only the file reference is sent. The agent can read it if relevant.">
            {repositoryFiles.repositories.find(repository => repository.id === activeFile.checkoutId)?.name} · {activeFile.path}{activeFile.view === 'diff' ? ' · Diff' : ''}
          </span>
        </AttachmentChip> : <Button size="small" onClick={() => repositoryFiles.setContextIncluded(true)}>Add active file to context</Button>}
      </div>}
      {attached.length + reports.length + images.length + files.length > 0 && (
        <div className="attachment-chips" aria-label="Attachments">
          {attached.map((canvas) => {
            const id = canvasTargetId(canvas);
            const label = canvas.kind === 'sketch' ? 'Your sketch' : id === activeDiagramId ? 'Active diagram' : 'Additional diagram';
            const marks = markCounts[id] || 0;
            return <AttachmentChip className={canvas.kind} key={id} removeLabel={`Remove ${canvas.kind} attachment`} onRemove={() => onRemoveAttachment(id)}>
              <span>{label} included{marks > 0 ? ` · ${marks} ${marks === 1 ? 'mark' : 'marks'}` : ''}</span>
            </AttachmentChip>;
          })}
          {reports.map((report) => <AttachmentChip className="report" key={report.id} removeLabel="Remove report attachment" onRemove={() => onRemoveReport?.(report.id)}><span>{report.label}</span></AttachmentChip>)}
          {files.map((file, index) => <AttachmentChip key={`file-${index}`} removeLabel={`Remove file ${file.name}`} onRemove={() => onRemoveFile?.(index)}><span>{file.name}</span></AttachmentChip>)}
          {images.map((image, index) => <AttachmentChip className="image" key={image.id} removeLabel={`Remove image ${index + 1}`} onRemove={() => onRemoveImage?.(image.id)}>
            <Button type="button" variant="text" className="image-open" aria-label={`Open image ${index + 1} on canvas`}
              title="Open on canvas to draw" onClick={() => onOpenImage?.(image.id)}>
              <img src={image.dataUrl} alt="" />
              <span>{`Image ${index + 1} · ${pendingImageDetail(image)}${image.marks?.length ? ` · ${image.marks.length} ${image.marks.length === 1 ? 'mark' : 'marks'}` : ''}`}</span>
            </Button>
          </AttachmentChip>)}
        </div>
      )}
      <TextField fullWidth variant="standard"
        multiline inputRef={ref}
        value={value}
        rows={1}
        slotProps={{ htmlInput: { maxLength: 8_000, 'aria-label': 'Instruction',
          ...commandInput.aria,
        }, input: { inputComponent: 'textarea', disableUnderline: true } }}
        placeholder={attached.some((canvas) => canvas.kind === 'sketch')
          ? 'Describe what you drew, or just send the sketch…'
          : reports.length ? 'Explain what the report shows, or just send it…'
          : images.length ? 'Say what to do with the image, or just send it…'
          : attached.length ? 'Ask about or revise the attached diagram…' : 'Ask anything about this project…'}
        onChange={commandInput.onChange}
        onFocus={commandInput.onFocus}
        onBlur={commandInput.onBlur}
        onSelect={commandInput.onSelect}
        onPaste={paste}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (commandInput.onKeyDown(event)) return;
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !event.repeat) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      {commandPending && <Alert severity="info" role="status">{localCommand?.kind === 'autoclose' ? 'Saving auto-close…' : 'Running command…'}</Alert>}
      {commandFeedback && <Alert severity={commandFeedback.severity} role={commandFeedback.severity === 'error' ? 'alert' : 'status'}>{commandFeedback.text}</Alert>}
      <input ref={fileInput} type="file" multiple hidden onChange={(event) => { onAddImages?.(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
      <div className="composer-actions">
        <AttachMenu
          canvases={recentCanvases}
          attachedIds={attached.map(canvasTargetId)}
          theme={theme}
          sketchDisabled={running}
          onToggle={onToggleAttachment}
          onOpenHistory={onOpenHistory}
          onNewSketch={onNewSketch}
          onOpenReports={onOpenReports}
          onChooseFiles={onAddImages ? () => fileInput.current?.click() : undefined}
        />
        <ModePicker mode={mode} execution={execution} unsupportedModes={unsupportedModes} disabled={false} onChange={onModeChange} level={securityLevel} provider={provider} isolated={isolated} />
        <ModelMenu choices={modelChoices} selection={modelSelection} disabled={running} onChange={onModelSelectionChange} />
        {settingsControl && <>
          <IconButton ref={settingsTrigger} type="button" aria-label="Session settings"
            title="Session settings · Type /autoclose to enable or /autoclose off to disable"
            aria-expanded={settingsExpanded} aria-controls={settingsExpanded ? `${settingsId} ${executionId}` : undefined}
            onKeyDown={closeSettingsOnEscape}
            onClick={() => setSettingsExpanded(current => !current)}>
            <ShellIcon name="ellipsis" />
          </IconButton>
          <div id={settingsId} role="group" aria-label="Session settings" className="session-settings-options" hidden={!settingsExpanded}
            onKeyDown={closeSettingsOnEscape}>
            {settingsControl}
          </div>
        </>}
        <div className={`composer-submit${running && onQueue ? ' with-queue' : ''}`}>
          <Button
            type="button"
            className={running ? 'cancel-button' : 'send-button'} variant="contained"
            aria-label={running ? 'Cancel' : 'Send'}
            title={running ? cancelReady ? 'Cancel the active turn' : 'Waiting for the run to be accepted' : localCommand ? 'Run command' : sendBlocked || 'Send'}
            disabled={running ? !cancelReady : commandPending || (!localCommand && blockedSend) || !canSend}
            onClick={running ? onCancel : () => void submit()}
          >
            <span aria-hidden="true">{running ? '■' : '↑'}</span>
          </Button>
          {running && onQueue && <Button type="button" size="small" variant="contained"
            disabled={queueing || commandPending || !canSend || (!localCommand && (!queueReady || blockedSend))}
            title={sendBlocked || 'Queue for the next turn'} onClick={() => void submit()}>
            {queueing ? 'Queuing…' : 'Queue'}
          </Button>}
        </div>
      </div>
    </Paper>
    {settingsExpanded && <ExecutionLine id={executionId} execution={execution} mode={mode} continuation={continuation}
      instructions={instructions} level={securityLevel} provider={provider} onKeyDown={closeSettingsOnEscape} />}
    </div>
  );
}
