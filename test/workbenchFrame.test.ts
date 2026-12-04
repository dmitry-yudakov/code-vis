import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ActivityBar } from '@/features/shell/ActivityBar';
import { LayoutToggles } from '@/features/shell/LayoutToggles';
import { RepositorySidebar } from '@/features/repository/RepositorySidebar';
import { PaneMaximizeButton } from '@/features/shell/PaneMaximizeButton';

function activityBar(props: Partial<ComponentProps<typeof ActivityBar>> = {}) {
  return renderToStaticMarkup(createElement(ActivityBar, {
    views: ['changes', 'history'],
    deputyOpen: false,
    onOpenDeputy: vi.fn(),
    unread: 0,
    onToggleView: vi.fn(),
    more: createElement('button', { type: 'button' }, 'Export session'),
    ...props,
  }));
}

/** Accessible names of the bar's controls, in order. */
function controlNames(markup: string): string[] {
  return [...markup.matchAll(/<(?:button|a|summary)\b[^>]*aria-label="([^"]+)"/g)].map((match) => match[1]);
}

describe('activity bar', () => {
  it('offers Files independently beside Repository and marks only the selected view', () => {
    const markup = activityBar({ views: ['files', 'changes', 'history'], shownView: 'files', changeCount: 3 });
    expect(controlNames(markup)).toEqual(['Files', 'Repository, 3 files', 'History', 'Deputy', 'Arena', 'Inbox', 'More']);
    expect(markup).toMatch(/aria-label="Files" aria-pressed="true"/);
    expect(markup).toMatch(/aria-label="Repository, 3 files" aria-pressed="false"/);
  });
  it('lists the session views, then Deputy, Arena, Inbox and More', () => {
    const markup = activityBar();
    expect(markup).toMatch(/^<nav class="activity-bar" aria-label="Views">/);
    expect(controlNames(markup)).toEqual(['Repository', 'History', 'Deputy', 'Arena', 'Inbox', 'More']);
    expect(activityBar({ deputyOpen: true })).toMatch(/aria-label="Deputy" aria-haspopup="dialog" aria-expanded="true"/);
    expect(markup).toContain('href="/arena"');
    expect(markup).toContain('href="/arena/inbox"');
    // Each control names itself for the pointer as well as for assistive technology.
    expect(markup.match(/<(?:button|a|summary)\b[^>]*title="/g)).toHaveLength(6);
  });

  it('offers Reports only where it is given, which is CodeAI\'s own project', () => {
    expect(controlNames(activityBar({ views: ['changes', 'history', 'reports'] })))
      .toEqual(['Repository', 'History', 'Reports', 'Deputy', 'Arena', 'Inbox', 'More']);
  });

  it('has no session views on the Arena page or the welcome screen', () => {
    expect(controlNames(activityBar({ views: [] }))).toEqual(['Deputy', 'Arena', 'Inbox', 'More']);
  });

  it('presses only the view the side panel shows', () => {
    const closed = activityBar();
    expect(closed).not.toContain('aria-pressed="true"');
    expect(closed.match(/aria-pressed="false"/g)).toHaveLength(2);
    const history = activityBar({ shownView: 'history' });
    expect(history).toMatch(/aria-label="History" aria-pressed="true"/);
    expect(history).toMatch(/aria-label="Repository" aria-pressed="false"/);
  });

  it('counts the changed files on Changes and the unread items on the Inbox', () => {
    const markup = activityBar({ changeCount: 7, unread: 2 });
    expect(controlNames(markup)).toEqual(['Repository, 7 files', 'History', 'Deputy', 'Arena', 'Inbox, 2 unread', 'More']);
    expect(markup).toMatch(/<span class="activity-badge"[^>]*>7<\/span>/);
    expect(markup).toMatch(/<span class="activity-badge attention"[^>]*>2<\/span>/);
    expect(controlNames(activityBar({ changeCount: 1 }))[0]).toBe('Repository, 1 file');
    expect(activityBar({ changeCount: 0 })).not.toContain('activity-badge');
  });

  it('keeps large badges compact while naming their exact counts', () => {
    const markup = activityBar({ changeCount: 10000, unread: 999, updateCount: 123 });
    expect(controlNames(markup)).toEqual(['Repository, 10000 files', 'History', 'Deputy', 'Arena', 'Inbox, 999 unread', 'More']);
    expect(markup).toMatch(/<span class="activity-badge"[^>]*>99\+<\/span>/);
    expect(markup).toMatch(/<span class="activity-badge attention"[^>]*>99\+<\/span>/);
    expect(markup).toContain('aria-description="123 Docker agent updates available"');
    expect(markup).toMatch(/<span class="activity-badge updates" aria-hidden="true">99\+<\/span>/);
  });

  it('marks the Arena section that is open', () => {
    expect(activityBar({ views: [], arenaSection: 'inbox' })).toMatch(/aria-current="page"[^>]*aria-label="Inbox"|aria-label="Inbox"[^>]*aria-current="page"/);
    expect(activityBar({ views: [], arenaSection: 'sessions' })).toMatch(/aria-current="page"[^>]*aria-label="Arena"|aria-label="Arena"[^>]*aria-current="page"/);
    expect(activityBar({ views: [], arenaSection: 'archived' })).not.toContain('aria-current');
    expect(activityBar()).not.toContain('aria-current');
  });

  it('keeps More closed until requested; its portalled content is exercised in Chrome', () => {
    expect(activityBar()).toMatch(/aria-label="More"[^>]*aria-expanded="false"/);
    expect(activityBar()).not.toContain('Export session');
  });

  it('keeps Arena on the compact session bar and puts side views and Inbox in More', () => {
    const markup = activityBar({ compact: true, workspace: createElement('button', null, 'Chat') });
    expect(markup).toContain('Chat');
    expect(markup).toContain('href="/arena"');
    expect(markup).not.toContain('href="/arena/inbox"');
    expect(controlNames(markup)).toEqual(['Arena', 'More']);
    expect(controlNames(activityBar({ compact: true, views: ['files', 'changes'] })))
      .toEqual(['Files', 'Inbox', 'Arena', 'More']);
  });

  it('prioritizes Inbox attention on compact More without overlapping an update badge', () => {
    const markup = activityBar({ compact: true, workspace: createElement('button', null, 'Chat'), unread: 3, updateCount: 2 });
    expect(markup).toContain('2 Docker agent updates available. Inbox, 3 unread');
    expect(markup).not.toContain('activity-badge updates');
    expect(markup).toContain('activity-badge attention');
  });
});

describe('pane maximize control', () => {
  it('names maximize and restore, prioritizes approvals, and keeps a direct review action', () => {
    const render = (maximized: boolean, approvals = 0, unread = 0) => renderToStaticMarkup(createElement(PaneMaximizeButton, {
      label: 'Canvas', maximized, approvals, unread, onToggle: vi.fn(), onOpenConversation: vi.fn(),
    }));
    expect(controlNames(render(false))).toEqual(['Maximize Canvas']);
    expect(controlNames(render(true))).toEqual(['Restore layout']);
    expect(controlNames(render(true, 2, 4))).toEqual(['Review 2 actions waiting for your approval', 'Restore layout']);
    expect(render(true, 2, 4)).toContain('aria-description="2 actions waiting for your approval"');
    expect(render(true, 0, 4)).toContain('aria-description="4 unread replies"');
  });
});

describe('side panel', () => {
  const panel = (tab: 'changes' | 'history' | 'reports', reports?: string) => renderToStaticMarkup(createElement(RepositorySidebar, {
    repositoryName: 'alpha',
    open: true,
    tab,
    history: createElement('p', null, 'History body'),
    reports: reports ? createElement('p', null, reports) : undefined,
    children: createElement('p', null, 'Changes body'),
  }));

  it('names its view in its header instead of offering tabs or a close button', () => {
    const changes = panel('changes');
    expect(changes).toMatch(/<h2 class="side-panel-title">Repository<\/h2>/);
    expect(changes).not.toContain('side-panel-tabs');
    expect(changes).not.toContain('Close side panel');
    expect(panel('history')).toMatch(/<h2 class="side-panel-title">History<\/h2>[\s\S]*History body/);
    expect(panel('reports', 'Reports body')).toMatch(/<h2 class="side-panel-title">Reports<\/h2>[\s\S]*Reports body/);
  });

  it('falls back to Changes where a remembered Reports view is unavailable', () => {
    expect(panel('reports')).toMatch(/<h2 class="side-panel-title">Repository<\/h2>[\s\S]*Changes body/);
  });

  it('shows file browsing with the repository selector and without a Git inspector', () => {
    const markup = renderToStaticMarkup(createElement(RepositorySidebar, {
      repositoryName: 'alpha', open: true, tab: 'files',
      manager: createElement('button', null, 'Choose repository'),
      files: createElement('p', null, 'File tree'),
      history: 'History body', children: 'Changes body',
    }));
    expect(markup).toContain('aria-label="Files"');
    expect(markup).toMatch(/<h2 class="side-panel-title">Files<\/h2>/);
    expect(markup).toContain('Choose repository');
    expect(markup).toContain('File tree');
    expect(markup).not.toContain('has-inspector');
    expect(markup).not.toContain('Git inspector');
  });
});

describe('layout icons', () => {
  const toggles = (props: Partial<ComponentProps<typeof LayoutToggles>> = {}) => renderToStaticMarkup(createElement(LayoutToggles, {
    canvasShown: true,
    canvasToggleable: true,
    conversationShown: true,
    approvals: 0,
    unread: 0,
    onToggleCanvas: vi.fn(),
    onToggleConversation: vi.fn(),
    ...props,
  }));

  it('offers an independent File view toggle beside Canvas and Conversation', () => {
    const markup = toggles({ filesShown: true, onToggleFiles: vi.fn() });
    expect(controlNames(markup)).toEqual(['File view', 'Canvas', 'Conversation']);
    expect(markup).toMatch(/aria-label="File view" aria-pressed="true"/);
  });

  it('offers Canvas and Conversation as pressed toggles with tooltips', () => {
    const markup = toggles();
    expect(markup).toMatch(/^<div class="layout-toggles" role="group" aria-label="Layout">/);
    expect(controlNames(markup)).toEqual(['Canvas', 'Conversation']);
    expect(markup.match(/aria-pressed="true"/g)).toHaveLength(2);
    expect(markup).toContain('title="Hide the canvas"');
    expect(markup).toContain('title="Close the conversation"');
    const hidden = toggles({ canvasShown: false });
    expect(hidden).toMatch(/aria-label="Canvas" aria-pressed="false" title="Show the canvas"/);
    const closed = toggles({ conversationShown: false });
    expect(closed).toMatch(/aria-label="Conversation" aria-pressed="false" title="Open the conversation"/);
  });

  it('does not offer Canvas where the panels overlay it', () => {
    expect(controlNames(toggles({ canvasToggleable: false }))).toEqual(['Conversation']);
  });

  it('keeps compact labels and keyboard order aligned with the bottom bar', () => {
    expect(controlNames(toggles({ compact: true }))).toEqual(['Chat', 'Canvas']);
    expect(controlNames(toggles({ compact: true, conversationShown: false, approvals: 1 })))
      .toEqual(['Chat, 1 action waiting for your approval', 'Canvas']);
  });

  it('badges a closed conversation with its approvals, else its unread replies', () => {
    const approval = toggles({ conversationShown: false, approvals: 1, unread: 3 });
    expect(controlNames(approval)).toEqual(['Canvas', 'Conversation, 1 action waiting for your approval']);
    expect(approval).toMatch(/<span class="layout-badge attention"[^>]*>1<\/span>/);
    expect(controlNames(toggles({ conversationShown: false, approvals: 2 }))[1]).toBe('Conversation, 2 actions waiting for your approval');
    const unread = toggles({ conversationShown: false, unread: 3 });
    expect(controlNames(unread)[1]).toBe('Conversation, 3 unread');
    expect(unread).toMatch(/<span class="layout-badge"[^>]*>3<\/span>/);
    // The open conversation already shows both.
    const open = toggles({ approvals: 1, unread: 3 });
    expect(controlNames(open)[1]).toBe('Conversation');
    expect(open).not.toContain('layout-badge');
  });
});
