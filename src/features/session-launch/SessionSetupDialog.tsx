'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import CircularProgress from '@mui/material/CircularProgress';
import Collapse from '@mui/material/Collapse';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import IconButton from '@mui/material/IconButton';
import NativeSelect from '@mui/material/NativeSelect';
import Paper from '@mui/material/Paper';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import Tooltip from '@mui/material/Tooltip';
import { worktreeName } from '@/shared/worktreeDisplay';
import { AttachmentChip } from '@/features/conversation/AttachmentChip';
import { useChatCommandInput } from '@/features/conversation/ChatCommandInput';
import { CheckoutChoice } from '@/features/conversation/CheckoutChoice';
import { ModelMenu } from '@/features/conversation/InstructionComposer';
import { DesktopPopover } from '@/features/shell/DesktopPopover';
import { ShellIcon } from '@/features/shell/ShellIcon';
import { useTheme } from '@/features/shell/useTheme';
import { useDialogFocus } from '@/features/shell/useDialogFocus';
import { DiagramCanvas, isSharedMarks } from '@/features/diagram/components/DiagramCanvas';
import { reportCaptureLabel, reportDescription, reportTitle } from '@/features/reports/reportModel';
import { immersiveReportPath } from '@/features/reports/useImmersiveReports';
import { pastedImageFiles } from '@/features/conversation/imageAttachments';
import { launchInstructions } from '@/features/shell/devicePreferences';
import { AGENT_MODE_LABELS } from '@/features/agents/toolActivity';
import { ProviderChips } from '@/features/agents/ProviderChips';
import { AGENT_ROLES, AGENT_ROLE_LABELS } from '@/shared/participants';
import type { AgentMode, AgentRole } from '@/shared/types';
import { SESSION_LAUNCH_MODES } from '@/shared/agentModes';
import { isolatesLocalCodex } from '@/shared/globalInstructions';
import type { SessionLauncher } from './useSessionLauncher';

export function SessionSetupDialog({ launcher, immersive, inline = false }: { launcher: SessionLauncher; immersive: boolean; inline?: boolean }) {
  const { resolved: theme } = useTheme();
  const [view, setView] = useState<'compact' | 'full' | { imageId: string }>('compact');
  const expanded = view !== 'compact';
  const [previewReportId, setPreviewReportId] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reportsOpen, setReportsOpen] = useState(false);
  const settingsId = useId();
  const draft = launcher.draft;
  const open = launcher.isOpen && !immersive;
  const image = typeof view === 'object' ? draft?.images.find(item => item.id === view.imageId) : undefined;
  const commandInput = useChatCommandInput(draft?.text ?? '', launcher.setText, open && !image && !launcher.settingsLocked,
    { placement: 'bottom-start', autocloseOnly: true });
  const input = commandInput.ref;
  const submitButton = useRef<HTMLButtonElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const focusedDraft = useRef<HTMLElement | null>(null);
  const restoreFocus = useDialogFocus(open && !inline, '.more-menu > button', launcher.opener.current);
  useEffect(() => {
    if (!open) { setView('compact'); setPreviewReportId(undefined); setSettingsOpen(false); setReportsOpen(false); }
    if (!open || image || launcher.busy) focusedDraft.current = null;
    const target = launcher.frozen ? submitButton.current : input.current;
    if (open && !launcher.busy && draft && target && focusedDraft.current !== target) { target.focus(); focusedDraft.current = target; }
  }, [open, launcher.busy, launcher.frozen, Boolean(draft), image?.id, expanded]);
  const settings = draft?.settings;
  const locked = launcher.settingsLocked;
  const previewReport = launcher.reports.reports.find((report) => report.id === previewReportId && report.screenshot);
  const previewUrl = previewReport && launcher.reports.available && launcher.reports.projectId
    ? immersiveReportPath(launcher.reports.projectId, previewReport.id, true) : undefined;
  const projectName = launcher.selectedProject?.name ?? launcher.checkoutChoice.source?.name ?? 'No project';
  const targetDetails = [
    !settings?.projectId && launcher.checkoutChoice.source?.name,
    !settings?.codeai && launcher.machines.length > 1 && (launcher.machine?.machine.label ?? 'Unavailable machine'),
    settings?.execution === 'docker' && 'Docker',
    settings?.existingWorktreeId && (launcher.existingWorktree?.worktree ? worktreeName(launcher.existingWorktree.worktree, launcher.existingWorktree.branch) : 'Unavailable worktree'),
    settings?.checkoutMode === 'worktree' && 'New worktree',
  ].filter(Boolean).join(' · ');
  const canDiscard = launcher.hasDraftChanges || launcher.error || launcher.targetNotice || launcher.createdSession;
  const queueOffered = settings?.checkoutMode === 'current' && !launcher.submitFailed && !launcher.frozen;
  const canQueue = queueOffered && launcher.canSubmit && launcher.hasContent;
  const queueRequested = draft?.launch === 'queue' && !launcher.submitFailed && !launcher.frozen;
  const activeProjectSessions = launcher.selectedProject && launcher.machine?.machine.state === 'online' && launcher.machine.snapshotFresh !== false
    ? launcher.machine.sessions.filter((session) => session.projectId === launcher.selectedProject?.id
      && !session.archivedAt && session.id !== launcher.createdSession?.id).length : 0;
  const sizeLabel = expanded ? 'Compact setup' : 'Expand setup';
  const startSession = () => launcher.submit({ openAfterStart: expanded });
  const content = image && draft && open ? <>
    <DialogTitle component="header" id="session-setup-header"><h2 id="session-setup-title">Image {draft.images.indexOf(image) + 1}</h2>
      <Button autoFocus onClick={() => setView('full')}>Back to setup</Button>
    </DialogTitle>
    <Box className="canvas-stage" sx={{ flex: 1 }}>
      <DiagramCanvas key={image.id} target={{ kind: 'image', image }} theme={theme} initialMarks={image.marks ?? []}
        readOnly={launcher.frozen} onMarksChange={marks => {
          if (!isSharedMarks(marks, image.marks ?? [])) launcher.setImageMarks(image.id, marks);
        }} />
    </Box>
  </> : <>
    <DialogTitle component="header" id="session-setup-header"><h2 id="session-setup-title">{settings?.codeai ? 'New CodeAI session' : 'New session'}</h2>
      {draft && !launcher.busy && <Tooltip title={sizeLabel}><IconButton type="button" aria-label={sizeLabel} sx={{ ml: 'auto' }}
        onClick={() => setView(expanded ? 'compact' : 'full')}><ShellIcon name={expanded ? 'restore' : 'maximize'} /></IconButton></Tooltip>}
      <IconButton type="button" aria-label="Close setup" title="Close and keep draft" onClick={launcher.close}>×</IconButton></DialogTitle>
    <DialogContent className="session-setup-body" sx={expanded ? { width: '100%', maxWidth: 960, mx: 'auto' } : undefined}>
    {launcher.busy ? <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, py: 3 }}>
      <CircularProgress size={20} />
      {launcher.createdSession && launcher.hasContent ? 'Session created. Sending message…' : settings?.waitForCheckout ? 'Queueing session…' : 'Starting session…'}
    </Box> : <>
    {launcher.preparing && !draft && <p role="status">Preparing CodeAI project…</p>}
    {open && draft && settings && <>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 1.5 }}>
        {settings.codeai || settings.source || settings.existingWorktreeId ? <Typography variant="body2" color="text.secondary">{projectName}</Typography>
          : <NativeSelect disableUnderline inputProps={{ 'aria-label': 'Project' }} value={settings.projectId ?? ''} disabled={locked}
            sx={{ minWidth: 0, maxWidth: '100%', '& select': { textOverflow: 'ellipsis' } }}
            onChange={(event) => launcher.setSettings({ projectId: event.target.value || undefined, checkoutId: undefined })}>
            <option value="">No project</option>{launcher.projectChoices.map(project => <option key={project.id} value={project.id}>
              {project.name}{project.archivedAt ? ' (archived)' : ''}</option>)}
          </NativeSelect>}
        {targetDetails && <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{targetDetails}</Typography>}
      </Box>
      <Paper variant="outlined" sx={{ p: 1.5, borderRadius: 2 }}>
        {commandInput.list}
        <TextField label="First message" required multiline fullWidth variant="standard" inputRef={input} value={draft.text} rows={expanded ? 10 : 4}
          slotProps={{ input: { disableUnderline: true }, htmlInput: { maxLength: 8_000, 'aria-label': 'First message', ...commandInput.aria } }} disabled={launcher.frozen}
          onChange={commandInput.onChange}
          onFocus={commandInput.onFocus}
          onBlur={commandInput.onBlur}
          onSelect={commandInput.onSelect}
          onPaste={(event) => { const images = pastedImageFiles(event.clipboardData); if (images.length) { event.preventDefault(); void launcher.addFiles(images); } }}
          onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
          onDrop={(event) => { event.preventDefault(); void launcher.addFiles(Array.from(event.dataTransfer.files)); }}
          onKeyDown={(event) => {
            if (commandInput.onKeyDown(event)) return;
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !event.repeat) {
              event.preventDefault();
              if (event.ctrlKey || event.metaKey || queueRequested) { if (canQueue) void launcher.submit({ waitForCheckout: true }); }
              else if (launcher.canSubmit) void startSession();
            }
          }} />
        <div className="session-setup-attachments">
          {draft.images.map((image, index) => <AttachmentChip className="image" key={image.id}
            removeLabel={`Remove image ${index + 1}`} disabled={launcher.frozen} onRemove={() => launcher.removeImage(image.id)}>
            <Button type="button" variant="text" className="image-open" onClick={() => setView({ imageId: image.id })} aria-label={`Open image ${index + 1} on canvas`} title="Open on canvas to draw">
              <img src={image.dataUrl} alt={`Pending image ${index + 1}`} /><span>Image {index + 1}{image.marks?.length ? ` · ${image.marks.length} ${image.marks.length === 1 ? 'mark' : 'marks'}` : ''}</span>
            </Button>
          </AttachmentChip>)}
          {draft.files.map((file, index) => <AttachmentChip key={index} removeLabel={`Remove file ${file.name}`} disabled={launcher.frozen} onRemove={() => launcher.removeFile(index)}>
            <span>{file.name} · {new TextEncoder().encode(file.text).length} bytes</span>
          </AttachmentChip>)}
          {draft.reportIds.map((id) => <AttachmentChip className="report" key={id} removeLabel="Remove report attachment" disabled={launcher.frozen} onRemove={() => launcher.removeReport(id)}>
            <span>{launcher.reports.reports.find((report) => report.id === id) ? reportTitle(launcher.reports.reports.find((report) => report.id === id)!) : `Report ${id}`}</span>
          </AttachmentChip>)}
        </div>
        <input ref={files} hidden type="file" multiple onChange={(event) => { void launcher.addFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
        <DesktopPopover group="composer-picker" className="session-setup-attach" label="Attach" summary={<>+ Attach</>} placement="bottom-start" disabled={launcher.preparing || launcher.frozen}>
          {(close) => <Box role="menu" aria-label="Attach to first message" sx={{ display: 'grid' }}>
            <Button role="menuitem" onClick={() => { files.current?.click(); close(); }}>Files or screenshot…</Button>
            {launcher.reports.available && <Button role="menuitem" onClick={() => { setReportsOpen(true); close(); }}>Attach CodeAI report</Button>}
          </Box>}
        </DesktopPopover>
      </Paper>
      {settings.source?.context !== undefined && <details><summary>Continuation context</summary>
        <TextField multiline fullWidth label="Context to include" disabled={locked} value={settings.source.context}
          onChange={event => launcher.setSettings({ source: { ...settings.source!, context: event.target.value } })} />
      </details>}
      {settings.allowAgentArchive !== undefined && <Typography role="status" variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        Auto-close {settings.allowAgentArchive ? 'enabled' : 'disabled'}.
      </Typography>}
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, mt: 1 }}>
        <ProviderChips value={settings.provider} available={(['claude', 'codex'] as const).filter(provider => launcher.providers?.[provider]?.available)}
          disabled={locked || Boolean(settings.source)} onChange={provider => launcher.setSettings({ provider })} />
        <NativeSelect disableUnderline inputProps={{ 'aria-label': 'Role' }} value={settings.role ?? 'coder'} disabled={locked}
          onChange={event => launcher.setSettings({ role: event.target.value as AgentRole })}>
          {AGENT_ROLES.map(role => <option key={role} value={role}>{AGENT_ROLE_LABELS[role]}</option>)}
        </NativeSelect>
        <NativeSelect disableUnderline inputProps={{ 'aria-label': 'Mode' }} value={settings.mode} disabled={launcher.turnSettingsLocked} onChange={(event) => launcher.setSettings({ mode: event.target.value as AgentMode })}>
          {(settings.source ? launcher.modes : SESSION_LAUNCH_MODES).filter((mode) => mode !== 'auto' || launcher.modes.includes(mode)).map((mode) => <option key={mode} value={mode} disabled={!launcher.modes.includes(mode)}>{AGENT_MODE_LABELS[mode]}</option>)}
        </NativeSelect>
        <ModelMenu choices={launcher.health} selection={settings.modelSelection} disabled={launcher.turnSettingsLocked} onChange={(modelSelection) => launcher.setSettings({ modelSelection })} />
        <Button sx={{ ml: 'auto' }} aria-expanded={settingsOpen} aria-controls={settingsId} onClick={() => setSettingsOpen(!settingsOpen)}><span aria-hidden="true">⚙</span>&nbsp;Settings</Button>
      </Box>
      {queueRequested && !queueOffered && <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        Queue requires the current checkout.
      </Typography>}
      {settings.waitForCheckout && (launcher.submitFailed || launcher.frozen) && <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        Starts after earlier sessions on this repository are benched or archived.
      </Typography>}
      <Collapse in={settingsOpen} id={settingsId}>
        <div className="session-setup-fields">
        {settings.codeai || settings.source ? <Typography component="p" variant="body2" color="text.secondary">{launcher.machine?.machine.label} · {settings.execution === 'docker' ? 'Docker' : 'Local'}</Typography> : <>
          {(launcher.machines.length > 1 || !launcher.machine || launcher.machine.machine.state !== 'online') && <label><span>Machine</span><NativeSelect inputProps={{ 'aria-label': 'Machine' }} value={settings.machineId} disabled={locked || Boolean(settings.existingWorktreeId)} onChange={(event) => launcher.setSettings({ machineId: event.target.value })}>
            {!launcher.machine && <option value={settings.machineId} disabled>Unavailable machine</option>}
            {launcher.machines.map((entry) => <option key={entry.machine.id} value={entry.machine.id} disabled={entry.machine.state !== 'online'}>{entry.machine.label}{entry.machine.state !== 'online' && ' · Offline'}</option>)}
          </NativeSelect></label>}
          {!settings.projectId && <label><span>Repository</span><NativeSelect inputProps={{ 'aria-label': 'Repository' }} value={settings.checkoutId ?? ''} disabled={locked} onChange={(event) => launcher.setSettings({ checkoutId: event.target.value || undefined })}>
            <option value="">No repository</option>{launcher.machine?.checkouts.map((checkout) => <option key={checkout.id} value={checkout.id}>{checkout.name}</option>)}
          </NativeSelect></label>}
          {launcher.machine?.machine.kind === 'local' && launcher.dockerOffered && <label><span>Execution</span><NativeSelect inputProps={{ 'aria-label': 'Execution' }} value={settings.execution} disabled={locked} onChange={(event) => launcher.setSettings({ execution: event.target.value as 'local' | 'docker' })}>
            <option value="local">Local</option><option value="docker">Docker</option>
          </NativeSelect></label>}
        </>}
        {!settings.source && !settings.existingWorktreeId && <CheckoutChoice value={settings.checkoutMode} choice={launcher.checkoutChoice} disabled={locked} onChange={(checkoutMode) => launcher.setSettings({ checkoutMode })} />}
        <Tooltip describeChild title="After each successful reply, a separate check may archive this session and release queued work. You can restore it later.">
          <FormControlLabel sx={{ gridColumn: '1 / -1', '&&': { flexDirection: 'row', gap: 0, m: 0 } }} label="Allow agent to archive"
            control={<Checkbox checked={Boolean(settings.allowAgentArchive)} disabled={locked}
              onChange={(_, checked) => launcher.setSettings({ allowAgentArchive: checked })} />} />
        </Tooltip>
        <label><span>Global instructions</span><NativeSelect inputProps={{ 'aria-label': 'Global instructions' }} value={launchInstructions(settings.instructions, settings.execution, settings.provider) ?? 'default'} disabled={locked || Boolean(settings.source)} onChange={(event) => launcher.setSettings({ instructions: event.target.value === 'default' ? undefined : event.target.value as 'global' | 'isolated' })}>
          <option value="default">Default</option><option value="global">Use</option><option value="isolated" title={settings.execution === 'local' && settings.provider === 'codex' ? 'Local Codex always loads your global AGENTS.md. Use Docker for an isolated Codex.' : undefined} disabled={isolatesLocalCodex('isolated', settings.execution, settings.provider)}>Isolate{settings.execution === 'local' && settings.provider === 'codex' ? ' · Docker only for Codex' : ''}</option>
        </NativeSelect></label>
        </div>
        {canDiscard && <Button color="inherit" disabled={launcher.frozen || launcher.preparing} title="Discard the message, attachments and session choices. Created sessions are kept." onClick={launcher.clear}>Discard draft</Button>}
      </Collapse>
      <Collapse in={reportsOpen && launcher.reports.available}>
        <Box component="section" aria-label="CodeAI reports" className="session-setup-reports" sx={{ mt: 1.5 }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
            <Button onClick={() => void launcher.reports.refresh()}>Refresh reports</Button>
            <Button onClick={() => setReportsOpen(false)}>Close reports</Button>
          </Box>
          {launcher.reports.loading && <p role="status">Loading reports…</p>}
          {!launcher.reports.loading && !launcher.reports.reports.length && <p>No reports available.</p>}
          {launcher.reports.reports.map((report) => <label key={report.id}>
            <Checkbox disabled={launcher.frozen} checked={draft.reportIds.includes(report.id)}
              onChange={(event) => event.target.checked ? launcher.attachReport(report.id) : launcher.removeReport(report.id)} />
            <span>{reportTitle(report)} · {reportDescription(report)} · {report.receivedAt} · {reportCaptureLabel(report.context, launcher.machines, settings.projectId)}</span>
            {report.screenshot && launcher.reports.projectId && <Button onClick={() => setPreviewReportId(report.id)}>Preview report screenshot</Button>}
          </label>)}
        </Box>
      </Collapse>
      {settings.execution === 'docker' && <p>Agent edits this repository directly and runs commands without individual approvals. Mounted files, including ignored files, are accessible.</p>}
      {launcher.createdSession && <Button onClick={launcher.openCreated}>Open created session</Button>}
    </>}
    {open && previewUrl && <div className="session-setup-preview"><img src={previewUrl} alt="Attachment preview" /><Button onClick={() => setPreviewReportId(undefined)}>Close preview</Button></div>}
    {launcher.blocker && !launcher.error && <p role="status">{launcher.blocker}</p>}
    {launcher.targetNotice && <Alert severity="info" role="status">{launcher.targetNotice}</Alert>}
    {launcher.error && <Alert severity="error">{launcher.error}</Alert>}
    </>}
    </DialogContent>
    <DialogActions sx={{ rowGap: 0.5 }}>
      {launcher.busy || !draft ? <Button autoFocus onClick={launcher.close}>Close</Button> : <>
        {activeProjectSessions > 0 && <Tooltip describeChild
          title="Active conversations in this project. Queue waits for earlier conversations on the same repository to be benched or archived.">
          <Typography variant="caption" color="text.secondary" tabIndex={0} sx={{ mr: 'auto', width: { xs: '100%', sm: 'auto' } }}>
            {activeProjectSessions} active {activeProjectSessions === 1 ? 'session' : 'sessions'} in this project
          </Typography>
        </Tooltip>}
        {queueOffered && <Tooltip describeChild
          title={queueRequested ? 'Enter. Starts after earlier sessions on this repository are benched or archived.'
            : 'Ctrl/Cmd+Enter. Starts after earlier sessions on this repository are benched or archived.'}>
          <span><Button variant={queueRequested ? 'contained' : 'outlined'} disabled={!canQueue}
            aria-keyshortcuts={queueRequested ? 'Enter Control+Enter Meta+Enter' : 'Control+Enter Meta+Enter'}
            onClick={() => void launcher.submit({ waitForCheckout: true })}>Queue session</Button></span>
        </Tooltip>}
        <Button ref={submitButton} variant={queueRequested && queueOffered ? 'outlined' : 'contained'} disabled={!launcher.canSubmit} onClick={() => {
          void startSession();
          if (launcher.autocloseOnly) input.current?.focus();
        }}>
          {launcher.submitFailed ? 'Retry' : launcher.autocloseOnly ? 'Apply auto-close' : inline || expanded || draft.launch === 'open' ? 'Start session' : 'Start in background'}
        </Button>
      </>}
    </DialogActions>
  </>;
  if (inline && !expanded) return open ? <Paper component="section" variant="outlined" aria-label="New session" className="session-setup-dialog"
    sx={{ width: '100%', maxWidth: 600, minWidth: 0, flexShrink: 1, my: 'auto' }}>{content}</Paper> : null;
  return <Dialog open={open} keepMounted disableRestoreFocus fullScreen={expanded} fullWidth maxWidth={expanded ? false : 'sm'} aria-labelledby="session-setup-title"
    onClose={(_, reason) => {
      if (reason !== 'escapeKeyDown') return;
      if (image) setView('full');
      else if (previewReportId) setPreviewReportId(undefined);
      else if (expanded) setView('compact');
      else launcher.close();
    }}
    slotProps={{ paper: { className: 'session-setup-dialog' }, transition: {
      onEntered: () => {
        const target = launcher.frozen ? submitButton.current : input.current;
        if (target && focusedDraft.current !== target) { target.focus(); focusedDraft.current = target; }
      },
      onExited: () => { if (!immersive && launcher.opener.current) restoreFocus(); },
    } }}>{content}</Dialog>;
}
