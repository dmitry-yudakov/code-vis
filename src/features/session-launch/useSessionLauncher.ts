'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentMode, ArenaMachineSnapshot, DurableProject, ExecutionHealth, PublicSession } from '@/shared/types';
import type { CodeAiSessionAvailability, PreparedCodeAiContext } from '@/shared/codeAiSession';
import { nativeClaudeIsolationIssue } from '@/shared/globalInstructions';
import { offeredModelSelection } from '@/shared/modelChoices';
import { createUuid } from '@/shared/uuid';
import { MAX_IMAGES_PER_MESSAGE, MAX_REPORTS_PER_MESSAGE } from '@/shared/limits';
import { validateTextFiles, type TextFile } from '@/shared/textFiles';
import { autocloseCommand } from '@/features/conversation/chatCommands';
import { prepareTextFile } from '@/features/conversation/textFiles';
import { prepareImage, type PendingImage } from '@/features/conversation/imageAttachments';
import { prepareImageForSend } from '@/features/diagram/annotations/imageCanvas';
import { projectWorktreeCheckout } from '@/shared/worktreeDisplay';
import { worktreeChoice } from '@/features/conversation/worktreeChoice';
import { worktreeCreationError } from '@/features/conversation/worktreeCreationError';
import { useImmersiveReports } from '@/features/reports/useImmersiveReports';
import type { ImmersiveReportSummary } from '@/shared/immersiveReport';
import { launchChoice, launchModes, type DevicePreferences } from '@/features/shell/devicePreferences';
import { createLaunchSession, LaunchFailure, launchSession, type LaunchAttempt, type LaunchResult, type LaunchSettings, type SessionCreation } from './sessionLaunch';

export interface SessionDraft { text: string; images: PendingImage[]; files: TextFile[]; reportIds: string[] }
interface Draft extends SessionDraft { settings: LaunchSettings; launch?: 'start' | 'queue' | 'open' }
interface WorkspaceLaunch { imageId?: string }
function draftChanged(draft: Draft, initial?: LaunchSettings) {
  return Boolean(draft.text || draft.images.length || draft.files.length || draft.reportIds.length || JSON.stringify(draft.settings) !== JSON.stringify(initial));
}
function firstMessage(draft: Draft) {
  const command = autocloseCommand(draft.text);
  return { command, text: command ? command.remainingText ?? '' : draft.text };
}

interface SetupState { open: boolean; inline?: boolean; inlineOrigin?: string; draft?: Draft; busy: boolean; preparing: boolean; voicePending: boolean; error?: string; submitFailed?: boolean; targetNotice?: string; frozen: boolean; workspaceLaunch?: WorkspaceLaunch; outcome?: LaunchResult & { settings: LaunchSettings } }
export interface LauncherOptions {
  authorized: boolean; localMachineId?: string; machines: ArenaMachineSnapshot[]; executions?: ExecutionHealth;
  preferences: DevicePreferences; currentMachineId?: string; currentProjectId?: string; origin: string;
  onSubmit(): void;
  onQueuePending(): void;
  onQueueError(error: string): void;
  onCreated(session: PublicSession, settings: LaunchSettings): void;
  onResult(result: LaunchResult, settings: LaunchSettings, autoOpen: boolean): void;
  onWorkspace(session: PublicSession, settings: LaunchSettings, draft: SessionDraft, imageId: string | undefined, autoOpen: boolean): void;
  onOpen(session: PublicSession, settings: LaunchSettings): void;
}

/** One private, memory-only draft, shared by inline, dialog and immersive setup. */
export function useSessionLauncher(options: LauncherOptions) {
  const [state, setState] = useState<SetupState>({ open: false, busy: false, preparing: false, voicePending: false, frozen: false });
  const current = useRef(state); current.current = state;
  const props = useRef(options); props.current = options;
  const generation = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const captureGeneration = useRef(0);
  const attempt = useRef<SessionCreation | LaunchAttempt | undefined>(undefined);
  const initialSettings = useRef<LaunchSettings | undefined>(undefined);
  const [availabilityError, setAvailabilityError] = useState<string>();
  const [availability, setAvailability] = useState<CodeAiSessionAvailability>();
  const availabilityRequest = useRef(0);
  const [selfProject, setSelfProject] = useState<DurableProject>();
  const patch = (update: Partial<SetupState>) => { current.current = { ...current.current, ...update }; setState(current.current); };
  const draft = state.draft;
  const machine = options.machines.find((entry) => entry.machine.id === draft?.settings.machineId);
  const selectedProject = draft?.settings.codeai ? selfProject : machine?.projects.find((project) => project.id === draft?.settings.projectId);
  const projectChoices = machine?.projects.filter(project => !project.archivedAt || project.id === draft?.settings.projectId) ?? [];
  const providers = draft?.settings.execution === 'docker' && machine?.machine.kind === 'local'
    ? options.executions?.docker.providers : machine?.machine.kind === 'local' ? options.executions?.local.providers ?? machine.providers : machine?.providers;
  const health = draft && providers?.[draft.settings.provider];
  const modes: AgentMode[] = launchModes(health?.supportedModes, draft?.settings.execution);
  const source = draft?.settings.source;
  const sourceMode = draft?.settings.mode;
  if (source && (sourceMode === 'edits' || sourceMode === 'full') && health?.supportedModes.includes(sourceMode)) modes.push(sourceMode);
  const existingWorktreeId = draft?.settings.existingWorktreeId;
  const existingWorktree = existingWorktreeId && machine ? projectWorktreeCheckout(machine.checkouts, selectedProject?.id, existingWorktreeId) : undefined;
  const checkoutChoice = worktreeChoice({ execution: draft?.settings.execution, project: selectedProject,
    checkoutId: draft?.settings.checkoutId, checkouts: machine?.checkouts ?? [], hostId: machine?.machine.id, capability: machine?.worktrees });
  const reports = useImmersiveReports(state.open && draft && draft.settings.machineId === options.localMachineId ? draft.settings.projectId : undefined);
  const refreshAvailability = async () => {
    const serial = ++availabilityRequest.current;
    if (!props.current.authorized) { setAvailability(undefined); return; }
    try {
      const response = await fetch('/api/codeai-session', { cache: 'no-store' });
      const data = await response.json() as CodeAiSessionAvailability;
      if (serial === availabilityRequest.current) { if (!response.ok) throw new Error('Could not check CodeAI session availability.'); setAvailability(data); setAvailabilityError(undefined); }
    } catch { if (serial === availabilityRequest.current) setAvailabilityError('Could not check CodeAI session availability. Retry.'); }
  };
  useEffect(() => {
    void refreshAvailability();
    if (!options.authorized) {
      generation.current++; captureGeneration.current++; attempt.current = undefined; setSelfProject(undefined);
      patch({ open: false, draft: undefined, outcome: undefined, frozen: false, busy: false, preparing: false, voicePending: false, error: undefined, submitFailed: false, targetNotice: undefined, workspaceLaunch: undefined });
    }
    // Availability belongs to the paired home, independently of the selected project or executor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.authorized]);
  useEffect(() => () => { generation.current++; availabilityRequest.current++; }, []);
  useEffect(() => {
    if (current.current.inline && current.current.open && current.current.inlineOrigin !== options.origin) patch({ open: false });
  }, [options.origin]);

  const defaults = (target?: ArenaMachineSnapshot, projectId?: string): LaunchSettings | undefined => {
    if (!target) return;
    const providers = target.machine.kind === 'local' ? props.current.executions?.local.providers ?? target.providers : target.providers;
    const fallback = Object.entries(providers ?? {}).find(([, value]) => value.available && launchModes(value.supportedModes).length)?.[0] as LaunchSettings['provider'] | undefined;
    const choice = launchChoice(props.current.preferences, providers, { provider: fallback ?? 'claude', mode: 'ask' });
    return { machineId: target.machine.id, projectId, execution: 'local', checkoutMode: 'current', ...choice,
      role: props.current.preferences.role,
      instructions: props.current.preferences.instructions,
      modelSelection: offeredModelSelection(props.current.preferences.models?.[choice.provider], providers?.[choice.provider]) };
  };
  const openSetup = (requested?: { machineId: string; projectId?: string; inline?: boolean; existingWorktreeId?: string; choices?: Partial<LaunchSettings> },
    seed?: { text: string; launch: 'start' | 'queue' }) => {
    const setup = current.current;
    if (seed && (!props.current.authorized || !props.current.localMachineId)) throw new Error('Connect to the home machine before opening setup.');
    if (seed && (setup.busy || setup.preparing || setup.frozen || attempt.current?.session
      || (setup.draft && draftChanged(setup.draft, initialSettings.current)))) {
      throw new Error('Review the pending draft in New session before opening this setup.');
    }
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!props.current.authorized) return false;
    const presentation = { inline: requested?.inline, inlineOrigin: requested?.inline ? props.current.origin : undefined };
    const changingWorktree = requested && requested.existingWorktreeId !== setup.draft?.settings.existingWorktreeId;
    if (setup.draft && !seed && ((!requested?.choices && !changingWorktree) || setup.busy || setup.frozen || attempt.current?.session || draftChanged(setup.draft, initialSettings.current))) {
      const settings = setup.draft.settings;
      const choices = requested?.choices;
      const differentConfiguration = choices && (setup.draft.launch !== 'open' || Object.entries(choices).some(([key, value]) =>
        JSON.stringify(settings[key as keyof LaunchSettings]) !== JSON.stringify(value)));
      const differentTarget = requested && (differentConfiguration || settings.existingWorktreeId !== requested.existingWorktreeId || settings.machineId !== requested.machineId || settings.projectId !== requested.projectId || settings.source?.id !== requested.choices?.source?.id || settings.codeai);
      patch({ open: true, ...presentation, targetNotice: differentTarget
        ? current.current.frozen || current.current.busy
          ? 'A setup draft is already pending for another target. Finish or recover that setup first.'
          : 'A setup draft is already pending for another target. Discard draft before starting a session here.'
        : undefined });
      return !differentTarget;
    }
    if (current.current.preparing) { patch({ open: true, ...presentation }); return false; }
    const machineId = requested?.machineId ?? props.current.preferences.machineId ?? props.current.currentMachineId;
    const target = props.current.machines.find((entry) => entry.machine.id === machineId)
      ?? (!machineId ? props.current.machines.find((entry) => entry.machine.state === 'online') : undefined);
    const projectId = requested ? requested.projectId : target?.machine.id === props.current.currentMachineId ? props.current.currentProjectId : undefined;
    if (seed && (target?.machine.state !== 'online' || target.snapshotFresh === false || !target.projects.some(project => project.id === projectId))) {
      throw new Error('The proposed machine or project is unavailable. Refresh the workspace and ask again.');
    }
    if (requested?.projectId && !target?.projects.some((project) => project.id === requested.projectId)) return false;
    // Keep an unavailable saved target visible and blocked until the user chooses another machine.
    const targetProject = target?.projects.find(project => project.id === projectId);
    const settings = defaults(target ?? (!requested ? props.current.machines[0] : undefined), requested || !targetProject?.archivedAt ? targetProject?.id : undefined);
    if (settings) {
      Object.assign(settings, requested?.choices);
      if (requested?.existingWorktreeId) settings.existingWorktreeId = requested.existingWorktreeId;
      if (machineId) settings.machineId = machineId;
      initialSettings.current = structuredClone(settings);
      captureGeneration.current++; patch({ open: true, ...presentation, error: undefined, submitFailed: false, targetNotice: undefined, frozen: false, workspaceLaunch: undefined,
        draft: { settings, text: seed?.text ?? '', launch: seed?.launch ?? (requested?.choices ? 'open' : undefined), images: [], files: [], reportIds: [] } });
      return true;
    }
    return false;
  };
  const open = () => openSetup();
  const openForProject = (machineId: string, projectId?: string, inline = false, existingWorktreeId?: string) => openSetup({ machineId, projectId, inline, existingWorktreeId });
  const openConfigured = (settings: LaunchSettings) =>
    openSetup({ machineId: settings.machineId, projectId: settings.projectId, existingWorktreeId: settings.existingWorktreeId, choices: settings });
  const openForObserver = (action: { machineId: string; projectId: string; text: string; launch: 'start' | 'queue' }) =>
    openSetup({ machineId: action.machineId, projectId: action.projectId }, action);
  const openCodeAi = async (source?: HTMLElement | null) => {
    patch({ inline: false });
    opener.current = source ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (!props.current.authorized) return;
    if (current.current.preparing && !current.current.draft) { patch({ open: true }); return; }
    if (current.current.draft) { patch({ open: true, error: current.current.draft.settings.codeai ? current.current.error : 'A setup draft is already pending. Discard draft before starting a CodeAI session.' }); return; }
    const serial = ++generation.current;
    patch({ open: true, preparing: true, error: undefined, submitFailed: false, targetNotice: undefined });
    try {
      const response = await fetch('/api/codeai-session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'prepare' }) });
      const data = await response.json() as { preparedContext?: PreparedCodeAiContext; project?: DurableProject; error?: string };
      if (!response.ok || !data.preparedContext || !data.project) throw new Error(data.error || 'Could not prepare CodeAI session.');
      const target = props.current.machines.find((entry) => entry.machine.id === props.current.localMachineId);
      const settings = defaults(target, data.project.id);
      if (!settings) throw new Error('Refresh the home machine before starting a CodeAI session.');
      if (generation.current === serial) {
        captureGeneration.current++;
        setSelfProject(data.project);
        settings.codeai = data.preparedContext;
        initialSettings.current = structuredClone(settings);
        patch({ preparing: false, frozen: false, draft: { settings, text: '', images: [], files: [], reportIds: [] } });
      }
    } catch (error) { if (generation.current === serial) patch({ preparing: false, error: error instanceof Error ? error.message : 'Setup is unavailable.' }); }
  };
  const edit = (update: Partial<Draft>) => {
    if (!current.current.draft || current.current.busy || current.current.frozen) return;
    // A definitive first-message rejection may be edited, while keeping the exact created session.
    if (attempt.current?.session) {
      if ('content' in attempt.current) {
        attempt.current.messageId = createUuid(); attempt.current.messageAttempted = false;
      }
      if (update.settings) attempt.current.settings = structuredClone(update.settings);
    } else attempt.current = undefined;
    patch({ draft: { ...current.current.draft, ...update }, error: undefined, submitFailed: false, targetNotice: undefined, workspaceLaunch: undefined });
  };
  const setSettings = (update: Partial<LaunchSettings>) => {
    const draft = current.current.draft;
    if (!draft || current.current.busy || current.current.frozen) return;
    if (attempt.current?.session) {
      if (Object.keys(update).some((key) => key !== 'mode' && key !== 'modelSelection' && key !== 'waitForCheckout')) return;
      edit({ settings: { ...draft.settings, ...update } });
      return;
    }
    if (draft.settings.existingWorktreeId && ('machineId' in update || 'projectId' in update || 'checkoutMode' in update || 'checkoutId' in update)) return;
    const settings = { ...draft.settings, ...update };
    if (settings.checkoutMode === 'worktree') settings.waitForCheckout = undefined;
    if (settings.source && ('machineId' in update || 'projectId' in update || 'checkoutId' in update || 'checkoutMode' in update || 'execution' in update || 'instructions' in update || 'provider' in update)) return;
    if (settings.codeai && (update.machineId || update.projectId || update.execution)) return;
    if (settings.machineId !== draft.settings.machineId || settings.projectId !== draft.settings.projectId || settings.checkoutId !== draft.settings.checkoutId) captureGeneration.current++;
    const target = props.current.machines.find((entry) => entry.machine.id === settings.machineId);
    const nextHealth = settings.execution === 'docker' && target?.machine.kind === 'local' ? props.current.executions?.docker.providers : target?.machine.kind === 'local' ? props.current.executions?.local.providers ?? target.providers : target?.providers;
    if (update.machineId) {
      settings.projectId = undefined; settings.checkoutId = undefined; settings.execution = 'local'; settings.checkoutMode = 'current';
    }
    if (update.machineId || update.provider || update.execution) {
      const fallback = Object.entries(nextHealth ?? {}).find(([, value]) => value.available)?.[0] as LaunchSettings['provider'] | undefined;
      if (!nextHealth?.[settings.provider]?.available) settings.provider = fallback ?? 'claude';
      const supported: AgentMode[] = launchModes(nextHealth?.[settings.provider]?.supportedModes, settings.execution);
      if (!supported.includes(settings.mode)) settings.mode = supported[0] ?? 'ask';
      settings.modelSelection = offeredModelSelection(props.current.preferences.models?.[settings.provider], nextHealth?.[settings.provider]);
    }
    edit({ settings });
  };
  useEffect(() => {
    if (!source && machine?.machine.kind === 'local' && options.executions?.docker.enabled === false && draft?.settings.execution === 'docker' && !state.frozen && !state.busy) setSettings({ execution: 'local' });
  }, [source, machine?.machine.kind, options.executions?.docker.enabled, draft?.settings.execution, state.frozen, state.busy]);
  const addFiles = async (files: File[]) => {
    if (!current.current.draft || current.current.busy || current.current.frozen || current.current.preparing) return;
    const serial = generation.current;
    patch({ preparing: true, error: undefined });
    try {
      const failures: string[] = [];
      for (const file of files) {
        try {
          const prepared = file.type.startsWith('image/') ? { ...await prepareImage(file), id: createUuid() } : await prepareTextFile(file);
          if (serial !== generation.current || !current.current.draft) return;
          if ('dataUrl' in prepared) {
            if (current.current.draft.images.length >= MAX_IMAGES_PER_MESSAGE) throw new Error(`Attach at most ${MAX_IMAGES_PER_MESSAGE} images.`);
            edit({ images: [...current.current.draft.images, prepared] });
          } else {
            const combined = [...current.current.draft.files, prepared]; validateTextFiles(combined); edit({ files: combined });
          }
        } catch (error) { failures.push(`${file.name}: ${error instanceof Error ? error.message : 'Could not attach.'}`); }
      }
      if (failures.length && serial === generation.current) patch({ error: failures.join(' ') });
    } catch (error) { if (serial === generation.current) patch({ error: error instanceof Error ? error.message : 'Could not attach files.' }); }
    finally { if (serial === generation.current) patch({ preparing: false }); }
  };
  const attachReport = (id: string) => {
    const draft = current.current.draft;
    if (!draft || draft.reportIds.includes(id)) return;
    if (draft.reportIds.length >= MAX_REPORTS_PER_MESSAGE) { patch({ error: `Attach at most ${MAX_REPORTS_PER_MESSAGE} reports.` }); return; }
    edit({ reportIds: [...draft.reportIds, id] });
  };
  const captureToken = () => current.current.open && current.current.draft && !current.current.busy && !current.current.frozen
    && reports.available ? captureGeneration.current : undefined;
  const attachCapture = (token: number, summary: ImmersiveReportSummary): boolean => {
    if (token !== captureGeneration.current || !reports.available || !current.current.open || !current.current.draft || current.current.busy || current.current.frozen) return false;
    attachReport(summary.id); void reports.refresh(); return current.current.draft.reportIds.includes(summary.id);
  };
  const clear = () => {
    if (current.current.busy || current.current.frozen) return;
    generation.current++; captureGeneration.current++; attempt.current = undefined; setSelfProject(undefined);
    patch({ draft: undefined, error: undefined, submitFailed: false, targetNotice: undefined, preparing: false, voicePending: false, open: false, workspaceLaunch: undefined });
  };
  const submit = async (start?: { waitForCheckout?: boolean; workspace?: WorkspaceLaunch }) => {
    const setup = current.current;
    const localMachineId = props.current.localMachineId;
    if (!setup.draft || setup.busy || setup.preparing || setup.voicePending || !localMachineId || (start?.workspace && setup.frozen)) return;
    const workspaceLaunch = setup.frozen ? setup.workspaceLaunch : start?.workspace ?? setup.workspaceLaunch;
    if (workspaceLaunch) {
      if (props.current.machines.find(entry => entry.machine.id === setup.draft?.settings.machineId)?.machine.state !== 'online') return;
    } else {
      if (!setup.frozen) {
        const { command, text } = firstMessage(setup.draft);
        if (command) {
          if (attempt.current?.session) return;
          edit({ text, settings: { ...setup.draft.settings, allowAgentArchive: command.allowed } });
          if (!text) return;
        }
      }
      if (!current.current.draft?.text.trim()) return;
      // Capture the action before creation; Retry preserves the exact submitted scheduling choice.
      if (!setup.frozen && !setup.submitFailed) setSettings({ waitForCheckout: start?.waitForCheckout || undefined });
    }
    const draft = current.current.draft!;
    const backgroundQueue = Boolean(!workspaceLaunch && draft.settings.waitForCheckout && !current.current.inline);
    const serial = generation.current; const origin = props.current.origin;
    props.current.onSubmit();
    patch({ busy: true, frozen: true, workspaceLaunch, error: undefined, submitFailed: false, targetNotice: undefined, ...(backgroundQueue ? { open: false } : {}) });
    if (backgroundQueue) props.current.onQueuePending();
    try {
      const onCreated = (session: PublicSession) => { if (generation.current === serial) props.current.onCreated(session, draft.settings); };
      let result: LaunchResult;
      if (workspaceLaunch) {
        attempt.current ??= { settings: structuredClone(draft.settings), creationRequestId: createUuid() };
        result = { session: await createLaunchSession(attempt.current, localMachineId, fetch, onCreated), started: false };
      } else {
        let delivery = attempt.current && 'content' in attempt.current ? attempt.current : undefined;
        // Editing a rejected message clears messageAttempted. An unchanged retry reuses its encoded pixels.
        if (!delivery || (!setup.frozen && !delivery.messageAttempted)) {
          const images = await Promise.all(draft.images.map(prepareImageForSend)).catch((error: unknown) => {
            throw new LaunchFailure(error instanceof Error ? error.message : 'Could not prepare the attached image.', true);
          });
          if (generation.current !== serial) return;
          const content = { text: draft.text, images: images.map(({ dataUrl }) => ({ dataUrl })), files: draft.files, reportIds: draft.reportIds };
          if (delivery) delivery.content = content;
          else attempt.current = delivery = { settings: structuredClone(draft.settings), content, creationRequestId: createUuid(), messageId: createUuid() };
        }
        result = await launchSession(delivery, localMachineId, fetch, onCreated);
      }
      if (generation.current !== serial) return;
      const autoOpen = Boolean(workspaceLaunch || current.current.inline || (draft.launch === 'open' && !backgroundQueue))
        && current.current.open && props.current.origin === origin;
      if (workspaceLaunch) props.current.onWorkspace(result.session, draft.settings, draft, workspaceLaunch.imageId, autoOpen);
      else props.current.onResult(result, draft.settings, autoOpen);
      if (autoOpen) opener.current = null; // The opened conversation owns keyboard focus.
      attempt.current = undefined; generation.current++; captureGeneration.current++;
      patch({ open: false, busy: false, preparing: false, voicePending: false, frozen: false, draft: undefined, targetNotice: undefined, workspaceLaunch: undefined, outcome: { ...result, settings: draft.settings } });
    } catch (error) {
      if (generation.current !== serial) return;
      const failure = error instanceof LaunchFailure ? error : new LaunchFailure('Setup failed. Retry keeps this request.', false, true);
      if (failure.editable && !attempt.current?.session) attempt.current = undefined;
      const message = worktreeCreationError({ error: failure.message, worktreeConflict: failure.worktreeConflict }, props.current.machines);
      patch({ busy: false, frozen: !failure.editable, error: message, submitFailed: true });
      if (backgroundQueue) props.current.onQueueError(message);
    }
  };
  const invalidateCapture = useCallback(() => { captureGeneration.current++; }, []);
  const setVoicePending = useCallback((value: boolean) => { if (current.current.voicePending !== value) patch({ voicePending: value }); }, []);
  const message = draft && firstMessage(draft);
  const autocloseOnly = Boolean(message?.command && !message.text);
  const hasContent = Boolean(message?.text.trim());
  const hasDraftChanges = Boolean(draft && draftChanged(draft, initialSettings.current));
  const repositories = source?.repositories ?? selectedProject?.repositories;
  const invalidDocker = draft?.settings.execution === 'docker' && (repositories ? repositories.length !== 1
    || repositories[0].role !== 'primary' || repositories[0].hostId !== machine?.machine.id : !draft.settings.checkoutId);
  const primary = repositories ? repositories.some((binding) => binding.role === 'primary') : Boolean(draft?.settings.checkoutId);
  const blocker = message?.command && attempt.current?.session ? 'Open the created session to change auto-close.'
    : autocloseOnly ? undefined : machine?.machine.state !== 'online' ? 'The target machine is offline. Refresh when it reconnects.'
    : existingWorktreeId && (!existingWorktree || existingWorktree.unavailableReason || machine.snapshotFresh === false) ? 'This project worktree is unavailable. Refresh the machine before starting.'
    : hasContent && !primary ? 'Choose a primary repository before starting a message.'
    : draft?.reportIds.length && (reports.loading || !reports.available) ? 'Remove the reports or choose CodeAI’s own project on the home machine.'
    : draft?.settings.execution === 'docker' && machine?.machine.kind === 'local' && options.executions?.docker.enabled === false ? 'Docker is unavailable on this machine.'
    : !health?.available ? health?.message || 'Choose an available provider.'
    : draft && !modes.includes(draft.settings.mode) ? 'Choose a supported mode.'
    : invalidDocker ? 'Docker requires exactly one primary repository on this machine.'
    : draft?.settings.checkoutMode === 'worktree' && !checkoutChoice.available ? checkoutChoice.reason
    : draft ? nativeClaudeIsolationIssue({ provider: draft.settings.provider, execution: draft.settings.execution,
      level: machine?.securityLevel, mode: draft.settings.mode, choice: draft.settings.instructions }) : undefined;
  const unavailable = state.busy || state.preparing || state.voicePending || !draft;
  const canOpenWorkspace = !unavailable && !state.frozen && machine?.machine.state === 'online';
  const blocked = unavailable || (state.workspaceLaunch ? machine?.machine.state !== 'online'
    : (!autocloseOnly && (!hasContent || machine?.machine.state !== 'online')) || (!state.frozen && Boolean(blocker)));
  return { ...state, opener, availabilityError, blocker, hasDraftChanges, isOpen: state.open, dockerOffered: Boolean(options.executions?.docker.enabled), availability, machines: options.machines, machine, providers, modes, health, reports, selectedProject, projectChoices, checkoutChoice, existingWorktree,
    hasContent, autocloseOnly, canSubmit: !blocked, canOpenWorkspace, settingsLocked: state.frozen || state.busy || Boolean(attempt.current?.session),
    turnSettingsLocked: state.frozen || state.busy,
    createdSession: attempt.current?.session, refreshAvailability, open, openForProject, openConfigured, openForObserver, openCodeAi, close: () => { captureGeneration.current++; if (current.current.preparing && !current.current.draft && !current.current.busy) { generation.current++; patch({ preparing: false }); } patch({ open: false }); }, clear,
    setText: (text: string) => edit({ text }), setSettings, setVoicePending, addFiles,
    removeFile: (index: number) => edit({ files: current.current.draft?.files.filter((_, i) => i !== index) ?? [] }),
    removeImage: (id: string) => edit({ images: current.current.draft?.images.filter((image) => image.id !== id) ?? [] }),
    attachReport, removeReport: (id: string) => edit({ reportIds: current.current.draft?.reportIds.filter((value) => value !== id) ?? [] }),
    captureToken, attachCapture, invalidateCapture, submit,
    openWorkspace: (imageId?: string) => submit({ workspace: { imageId } }),
    openCreated: () => { if (attempt.current?.session && current.current.draft) props.current.onOpen(attempt.current.session, current.current.draft.settings); },
    openOutcome: () => { if (current.current.outcome) props.current.onOpen(current.current.outcome.session, current.current.outcome.settings); },
  };
}
export type SessionLauncher = ReturnType<typeof useSessionLauncher>;
