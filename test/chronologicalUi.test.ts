import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ApprovalArea } from '@/features/conversation/ApprovalArea';
import { TurnActivity } from '@/features/conversation/TurnActivity';
import { createTurn, updateActivity, finishTurn } from '@/shared/turnActivity';

describe('chronological conversation presentation', () => {
  it.each([
    ['running', 'Running'], ['succeeded', 'Succeeded'], ['failed', 'Failed'],
    ['denied', 'Denied'], ['cancelled', 'Cancelled'], ['unknown', 'Outcome unknown'],
  ] as const)('names the %s tool result without relying on color', (status, label) => {
    const turn = updateActivity(createTurn('run', 'message', 'a', ''), 1,
      { kind: 'tool', key: 't', tool: 'Shell', summary: 'npm test', status });
    const html = renderToStaticMarkup(createElement(TurnActivity, { turn, agentName: 'Codex', permissions: [], onReview: () => {}, renderFinal: () => null }));
    if (status === 'running') {
      expect(html).toContain('role="progressbar"');
      expect(html).toContain('aria-label="Running"');
      expect(html).not.toContain('tool-result-dot');
    } else expect(html).toContain(`role="img" aria-label="${label}" title="${label}"`);
    expect(html).toContain('aria-expanded="false"');
  });

  it('omits vague retention warnings and keeps unsaved feedback visible', () => {
    const props = { agentName: 'Codex', permissions: [], onReview: () => {}, renderFinal: () => null };
    const turn = { ...createTurn('run', 'message', 'a', ''), incomplete: true };
    const saved = renderToStaticMarkup(createElement(TurnActivity, { ...props, turn }));
    expect(saved).not.toContain('Some activity was not retained');
    expect(saved).not.toContain('Activity history details');
    expect(saved).not.toContain('Some activity details were shortened');
    expect(saved).not.toContain('history-info');
    const unsaved = renderToStaticMarkup(createElement(TurnActivity, { ...props, turn: { ...turn, lifecycle: 'failed', history: 'unsaved' } }));
    expect(unsaved).toContain('Activity could not be saved; history may be incomplete');
  });

  it('does not toggle a saving notice during routine live writes', () => {
    const props = { agentName: 'Codex', permissions: [], onReview: () => {}, renderFinal: () => null };
    // Every live update is unsaved until its batched write lands about a second later.
    for (const lifecycle of ['queued', 'running'] as const) {
      const live = updateActivity({ ...createTurn('run', 'message', 'a', ''), lifecycle }, 1, { kind: 'assistant', key: 'a', text: 'Working' });
      expect(live.history).toBe('unsaved');
      const html = renderToStaticMarkup(createElement(TurnActivity, { ...props, turn: live }));
      expect(html).not.toContain('history-state');
    }
  });

  it('retains specific omission reasons without a general warning', () => {
    const turn = updateActivity(createTurn('run', 'message', 'a', ''), 1,
      { kind: 'gap', key: 'gap', reason: 'Older completed activity was omitted.' });
    const html = renderToStaticMarkup(createElement(TurnActivity, { turn: { ...turn, history: 'saved' },
      agentName: 'Codex', permissions: [], onReview: () => {}, renderFinal: () => null }));
    expect(html).toContain('Older completed activity was omitted. (1)');
    expect(html).not.toContain('Activity history details');
  });

  it('keeps unknown review unallowable without removing Deny or Review', () => {
    const html = renderToStaticMarkup(createElement(ApprovalArea, { requests: [{ requestId: 'p', participantId: 'a', tool: 'Run', detail: 'shortened' }], agents: [], onDecide: () => {}, onStop: () => {} }));
    expect(html).toContain('Full review unavailable');
    expect(html).toMatch(/disabled=""[^>]*>Allow once/);
    expect(html).toContain('>Deny</button>');
    expect(html).toContain('>Review</button>');
  });

  it('renders retained outcomes in order with inert output and explicit omissions', () => {
    let turn = createTurn('run', 'message', 'a', '2026-10-13T00:00:00.000Z');
    turn = updateActivity(turn, 1, { kind: 'assistant', key: 'a', text: '**Before**' });
    turn = updateActivity(turn, 1, { kind: 'tool', key: 't', tool: 'Run', summary: 'false', status: 'failed', error: '<script>bad()</script>', output: 'detail', omittedBytes: 50 });
    turn = finishTurn(turn, 'failed');
    const html = renderToStaticMarkup(createElement(TurnActivity, { turn, agentName: 'Claude', permissions: [], onReview: () => {}, renderFinal: () => null }));
    expect(html.indexOf('<strong>Before</strong>')).toBeLessThan(html.indexOf('false'));
    expect(html).toContain('&lt;script&gt;bad()&lt;/script&gt;');
    expect(html).not.toContain('<script>bad()');
    expect(html).toContain('50 bytes omitted');
    expect(html).toContain('Failed');
  });
});
