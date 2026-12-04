import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChatMessage } from '@/features/conversation/ChatMessage';
import { ExecutionLine, InstructionComposer } from '@/features/conversation/InstructionComposer';
import type { RecentCanvas } from '@/features/conversation/recentCanvases';
import type {
  AgentExecution, AgentMode, ChatMessage as ChatMessageRecord, DiagramArtifact, Participant,
} from '@/shared/types';

// Inspect menu contents independently of the portal; real overlay interaction is covered in Chrome.
vi.mock('@/features/shell/DesktopPopover', () => ({
  DesktopPopover: ({ className, label, summary, disabled, children }: {
    className: string; label: string; summary: React.ReactNode; disabled?: boolean;
    children(close: () => void): React.ReactNode;
  }) => createElement('details', { className },
    createElement('summary', { 'aria-label': label, 'aria-disabled': disabled || undefined }, summary),
    createElement('div', null, children(vi.fn()))),
}));

const artifact: DiagramArtifact = {
  id: 'diagram-8', sessionId: 't1', messageId: 'message-1', ordinal: 8, source: 'flowchart LR\n  A --> B',
  createdAt: '2026-09-25T11:00:00.000Z', status: 'ready', derivedFromDiagramIds: [], evidence: [],
};
const CANVASES: RecentCanvas[] = [
  { id: 'diagram-8', target: { kind: 'diagram', artifact }, marks: [], title: 'Diagram 8', detail: 'flowchart · on the canvas', active: true },
  {
    id: 'sketch-3', target: { kind: 'sketch', sketch: { id: 'sketch-3', sessionId: 't1', ordinal: 3, createdAt: artifact.createdAt, viewBox: [0, 0, 1_600, 1_000] } },
    marks: [], title: 'Sketch 3', detail: 'sketch · 1h ago', active: false,
  },
];

function render(options: {
  mode?: AgentMode;
  execution?: AgentExecution;
  unsupportedModes?: AgentMode[];
  running?: boolean;
  attachedIds?: string[];
  reports?: boolean;
} = {}) {
  const attachedIds = options.attachedIds ?? [];
  return renderToStaticMarkup(createElement(InstructionComposer, {
    draft: { getSnapshot: () => '', subscribe: () => () => {} },
    execution: options.execution,
    settingsControl: createElement('input', { type: 'checkbox' }),
    running: options.running ?? false,
    attached: CANVASES.filter((canvas) => attachedIds.includes(canvas.id)).map((canvas) => canvas.target),
    activeDiagramId: 'diagram-8',
    markCounts: {},
    mode: options.mode ?? 'plan',
    // As for Claude and for Docker, which never advertise Auto.
    unsupportedModes: options.unsupportedModes ?? ['auto'],
    modelSelection: {},
    theme: 'light',
    recentCanvases: CANVASES,
    continuation: { onContinue: vi.fn() },
    onChange: vi.fn(),
    onModeChange: vi.fn(),
    onModelSelectionChange: vi.fn(),
    onSend: vi.fn(),
    onCancel: vi.fn(),
    onRemoveAttachment: vi.fn(),
    onToggleAttachment: vi.fn(),
    onOpenHistory: vi.fn(),
    onNewSketch: vi.fn(),
    onOpenReports: options.reports ? vi.fn() : undefined,
  })).replace(/<style[^>]*>[\s\S]*?<\/style>/g, '');
}

function renderExecution(options: Partial<ComponentProps<typeof ExecutionLine>> = {}) {
  return renderToStaticMarkup(createElement(ExecutionLine, {
    execution: 'local', mode: 'plan', level: 'guarded', provider: 'claude', continuation: { onContinue: vi.fn() },
    ...options,
  })).replace(/<style[^>]*>[\s\S]*?<\/style>/g, '');
}

/** The `<details>` menu with this class, as its summary's name and text and its items' names, states, and details. */
function menu(markup: string, className: string) {
  const details = markup.match(new RegExp(`<details class="composer-menu ${className}[^"]*"[^>]*>([\\s\\S]*?)</details>`));
  if (!details) return undefined;
  const summary = details[1].match(/<summary([^>]*)>([\s\S]*?)<\/summary>/)!;
  const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&#x27;/g, '\'').replace(/&amp;/g, '&');
  const attribute = (html: string, name: string) => html.match(new RegExp(`${name}="([^"]*)"`))?.[1]?.replace(/&#x27;/g, '\'');
  return {
    className: details[0].match(/^<details class="([^"]*)"/)![1],
    label: attribute(summary[1], 'aria-label'),
    disabled: summary[1].includes('aria-disabled="true"'),
    text: text(summary[2]),
    items: [...details[1].matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map(([, attributes, content]) => ({
      role: attribute(attributes, 'role'),
      name: attribute(attributes, 'aria-label'),
      detail: text(content.match(/<small[^>]*>([\s\S]*?)<\/small>/)?.[1] ?? ''),
      checked: attributes.includes('aria-checked="true"'),
      disabled: /\sdisabled=""/.test(attributes),
      title: attribute(attributes, 'title'),
      /** Every text the item's aria-describedby points at, in order. */
      description: (attribute(attributes, 'aria-describedby') ?? '').split(' ').filter(Boolean)
        .map((id) => text(content.match(new RegExp(`id="${id}"[^>]*>([^<]*)<`))?.[1] ?? '')).join(' | '),
      thumbnail: content.includes('canvas-thumbnail'),
      trail: text(content.match(/<span class="menu-item-check">([\s\S]*)$/)?.[1] ?? ''),
    })),
    heading: text(details[1].match(/<span class="composer-menu-heading">([\s\S]*?)<\/span>/)?.[1] ?? ''),
  };
}

describe('composer mode picker', () => {
  it('replaces the three mode buttons with one picker named for its mode and hint', () => {
    const markup = render();
    expect(markup).not.toContain('mode-selector');
    const picker = menu(markup, 'mode-menu')!;
    expect(picker.text).toBe('Plan');
    expect(picker.label).toBe('Mode: Plan. Read-only · ends in a plan');
    expect(picker.items).toMatchObject([
      { role: 'radio', name: 'Ask', detail: 'Read-only · git history', checked: false, disabled: false, title: expect.stringMatching(/^Ask — read-only/) },
      { role: 'radio', name: 'Plan', detail: 'Read-only · ends in a plan', checked: true, disabled: false },
      { role: 'radio', name: 'Agent', detail: 'Edits files · asks first', checked: false, disabled: false, title: expect.stringMatching(/asks for approval/) },
    ]);
    expect(markup).toMatch(/role="radiogroup" aria-label="Agent mode"/);
    // The hint and the long explanation both reach assistive technology.
    expect(picker.items[1].description).toBe('Read-only · ends in a plan | Plan — same read-only capability as Ask, but the turn ends in an implementation plan you can execute.');
  });

  it('offers Auto after Agent only when the provider advertises it, with its hint and explanation', () => {
    const names = (unsupportedModes: AgentMode[]) => menu(render({ unsupportedModes }), 'mode-menu')!.items.map((item) => item.name);
    // Not advertised means not offered: unlike Agent, Auto is never shown as a disabled choice.
    expect(names(['auto'])).toEqual(['Ask', 'Plan', 'Agent']);
    expect(names(['agent', 'auto'])).toEqual(['Ask', 'Plan', 'Agent']);
    expect(names([])).toEqual(['Ask', 'Plan', 'Agent', 'Auto']);
    const picker = menu(render({ unsupportedModes: [], mode: 'auto' }), 'mode-menu')!;
    expect(picker.text).toBe('Auto');
    expect(picker.label).toBe('Mode: Auto. Edits in a sandbox · asks beyond it');
    expect(picker.className).toContain('mode-auto');
    expect(picker.items[3]).toMatchObject({
      role: 'radio', name: 'Auto', detail: 'Edits in a sandbox · asks beyond it', checked: true, disabled: false,
      title: 'Auto — edits the working tree and runs sandboxed commands without asking; anything outside the sandbox asks you. '
        + 'Network, commits, and writes outside the checkout always ask.',
    });
    // The execution line under the composer carries the same hint.
    expect(renderExecution({ mode: 'auto' })).toContain('Edits in a sandbox · asks beyond it');
  });

  it('keeps repeated mode badges out of user messages and answers', () => {
    const participants: Participant[] = [
      { id: 'human', kind: 'human', displayName: 'You' },
      { id: 'agent-1', kind: 'agent', displayName: 'Codex', provider: 'codex', role: 'coder', defaultMode: 'plan' },
    ];
    const chat = (message: ChatMessageRecord) => renderToStaticMarkup(createElement(ChatMessage, {
      message, theme: 'light', participants, onSelectDiagram: vi.fn(),
    }));
    const base = { id: 'm1', createdAt: '2026-09-30T10:00:00.000Z' };
    for (const mode of ['plan', 'agent', 'auto', 'edits', 'full'] as const) {
      expect(chat({ ...base, role: 'user', authorId: 'human', addressedParticipantId: 'agent-1', text: 'Add the test.', status: 'sent', diagramAttachments: [], mode, level: 'native' }))
        .not.toContain('mode-tag');
      expect(chat({ ...base, role: 'assistant', authorId: 'agent-1', status: 'complete', rawMarkdown: 'Done.', blocks: [{ kind: 'markdown', markdown: 'Done.' }], mode, level: 'native' }))
        .not.toContain('mode-tag');
    }
  });

  it('uses the Docker hints and explanations in a Docker session', () => {
    const picker = menu(render({ execution: 'docker', mode: 'agent' }), 'mode-menu')!;
    expect(picker.label).toBe('Mode: Agent. Docker · autonomous direct edits');
    expect(picker.items.map((item) => item.detail)).toEqual([
      'Docker · repository read-only', 'Docker · repository read-only', 'Docker · autonomous direct edits',
    ]);
    expect(picker.items[2].title).toBe('Agent edits the mounted repository and runs commands without individual approvals.');
    expect(picker.items[0].title).toMatch(/mounted read-only/);
  });

  it('fills with wait for Agent only', () => {
    expect(menu(render({ mode: 'agent' }), 'mode-menu')!.className).toContain('mode-agent');
    expect(menu(render({ mode: 'plan' }), 'mode-menu')!.className).not.toContain('mode-agent');
  });

  it('offers an unsupported mode as a disabled choice that says why', () => {
    const [ask, plan] = menu(render({ unsupportedModes: ['plan'] }), 'mode-menu')!.items;
    expect(ask.disabled).toBe(false);
    expect(plan).toMatchObject({
      disabled: true,
      detail: 'Plan is unavailable for this provider and execution. Check provider setup.',
      description: 'Plan is unavailable for this provider and execution. Check provider setup.',
    });
  });

  it('keeps supported modes selectable while a turn runs', () => {
    const picker = menu(render({ running: true }), 'mode-menu')!;
    expect(picker.disabled).toBe(false);
    expect(picker.items.every((item) => !item.disabled)).toBe(true);
    expect(menu(render(), 'mode-menu')!.disabled).toBe(false);
  });
});

describe('composer attach menu', () => {
  it('starts the action row, before the mode picker, the model menu, and Send', () => {
    const markup = render();
    const order = ['attach-menu', 'mode-menu', 'send-button'].map((name) => markup.indexOf(name));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('lists this session\'s recent canvases with thumbnails, checking the attached ones', () => {
    const attach = menu(render({ attachedIds: ['diagram-8'] }), 'attach-menu')!;
    expect(attach.label).toBe('Attach');
    expect(attach.heading).toBe('This session');
    expect(attach.items.slice(0, 2)).toMatchObject([
      { role: 'menuitemcheckbox', name: 'Diagram 8', detail: 'flowchart · on the canvas', checked: true, thumbnail: true, trail: 'Included' },
      { role: 'menuitemcheckbox', name: 'Sketch 3', detail: 'sketch · 1h ago', checked: false, thumbnail: true, trail: '' },
    ]);
    const attachedSketch = menu(render({ attachedIds: ['sketch-3'] }), 'attach-menu')!.items[1];
    expect(attachedSketch).toMatchObject({ checked: true, trail: '' });
  });

  it('opens History, starts a sketch, and offers a headset report only in CodeAI\'s own project', () => {
    const names = (markup: string) => menu(markup, 'attach-menu')!.items.slice(2).map((item) => item.name);
    expect(names(render())).toEqual(['All history…', 'New sketch']);
    expect(names(render({ reports: true }))).toEqual(['All history…', 'New sketch', 'Headset report…']);
  });

  it('keeps the next draft and attachments editable while a turn runs, with Stop available', () => {
    const markup = render({ running: true });
    expect(menu(markup, 'attach-menu')!.disabled).toBe(false);
    expect(menu(markup, 'attach-menu')!.items.find((item) => item.name === 'New sketch')?.disabled).toBe(true);
    expect(markup.match(/<textarea[^>]*aria-label="Instruction"[^>]*>/)?.[0]).not.toMatch(/disabled/);
    expect(markup).toContain('aria-label="Cancel"');
    expect(menu(render(), 'attach-menu')!.disabled).toBe(false);
  });
});

describe('composer execution line', () => {
  it('starts collapsed with the session settings', () => {
    const markup = render();
    expect(markup).toContain('aria-label="Session settings"');
    expect(markup).not.toContain('execution-line');
  });

  it('names the execution once, followed by the mode\'s hint', () => {
    const markup = renderExecution({ execution: 'docker', mode: 'agent' });
    const execution = menu(markup, 'execution-menu')!;
    expect(execution).toMatchObject({ label: 'Execution: Docker', text: 'Docker', disabled: false, heading: 'Docker session' });
    expect(markup).toMatch(/<span class="execution-hint">autonomous direct edits<\/span>/);
    expect(renderExecution()).toMatch(/<span class="execution-hint">Read-only · ends in a plan<\/span>/);
    expect(menu(renderExecution(), 'execution-menu')!.label).toBe('Execution: Local');
  });

  it('ends with whether the addressed agent gets the user\'s global instructions, once that is known', () => {
    const line = (markup: string) => markup.match(/<div class="execution-line">[\s\S]*?<\/details>([\s\S]*?)<\/div>$/)![1].replace(/<[^>]+>/g, '');
    expect(line(renderExecution({ instructions: 'global' }))).toBe('·Read-only · ends in a plan·global instructions');
    expect(line(renderExecution({ instructions: 'isolated' }))).toBe('·Read-only · ends in a plan·isolated');
    // An executor's own switch is not known on this machine, so nothing is claimed.
    expect(line(renderExecution())).toBe('·Read-only · ends in a plan');
    // On but with nothing to give: the clean installation a user must be able to see.
    expect(line(renderExecution({ instructions: 'unavailable' }))).toBe('·Read-only · ends in a plan·global instructions unavailable');
    expect(renderExecution({ instructions: 'unavailable' })).toContain('this machine has none it can give it');
    // Claude keeps the prompt a provider session started with, so both settings say when a change arrives.
    for (const instructions of ['global', 'isolated'] as const) {
      expect(renderExecution({ instructions })).toMatch(/title="This agent (gets|runs without) your global instructions\. A change reaches the next Docker Codex turn and a Claude agent&#x27;s next provider session\."/);
    }
  });

  it('continues in the other execution, or says why it cannot', () => {
    expect(menu(renderExecution(), 'execution-menu')!.items).toMatchObject([
      { role: 'menuitem', name: 'Continue in Docker…', disabled: false, detail: 'Opens a new session with an editable recap.' },
    ]);
    expect(menu(renderExecution({ continuation: { unavailable: 'Enable Docker in More → Machine settings to continue there.', onContinue: vi.fn() } }), 'execution-menu')!.items[0])
      .toMatchObject({ disabled: true, detail: 'Enable Docker in More → Machine settings to continue there.' });
    expect(menu(renderExecution({ execution: 'docker' }), 'execution-menu')!.items[0].name).toBe('Continue in Local…');
  });

  it('says a continuation is being created, where the hint was', () => {
    const markup = renderExecution({ continuation: { busy: true, onContinue: vi.fn() } });
    expect(menu(markup, 'execution-menu')!.items[0].disabled).toBe(true);
    expect(markup).toMatch(/<span class="execution-hint">Creating a Docker session…<\/span>/);
  });

  it('lets the user see why continuation is disabled during a turn', () => {
    const execution = menu(renderExecution({ continuation: { unavailable: 'Wait for this turn to finish.', onContinue: vi.fn() } }), 'execution-menu')!;
    expect(execution.disabled).toBe(false);
    expect(execution.items[0]).toMatchObject({ disabled: true, detail: 'Wait for this turn to finish.' });
  });
});

describe('MUI conversation controls', () => {
  it('uses a MUI instruction field inside the shared composer surface and library buttons', () => {
    const markup = render();
    expect(markup).toContain('MuiInput-root');
    expect(markup).toContain('instruction-composer');
    expect(markup).toContain('MuiButton-root');
  });
});
