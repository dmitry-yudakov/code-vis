import { observerCommand, observerContext } from '@/features/observer/observerModel';
import type { AppConfig } from '@/server/config';
import type { ObserverRequest, ObserverResult } from '@/shared/observer';
import type { ArenaSnapshot } from '@/shared/types';
import { askObserver, observerSnapshot } from './observerService';

const label = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function resolveFollowUp(arena: ArenaSnapshot, name: string, text: string): Pick<ObserverResult, 'answer' | 'proposal'> | undefined {
  const selector = label(name);
  const shortSelector = selector.replace(/ session$/, '');
  const matches = arena.machines.flatMap(machine => machine.sessions.flatMap(session => {
    const project = machine.projects.find(item => item.id === session.projectId)?.name;
    const title = label(session.title);
    if (session.id !== name && title !== selector && title !== shortSelector
      && (!project || (label(project) !== selector && label(project) !== shortSelector))) return [];
    return [{ machineId: machine.machine.id, sessionId: session.id, title: session.title,
      label: [machine.machine.label, project, session.title].filter(Boolean).join(' · ') }];
  }));
  if (matches.length === 1) {
    const [{ machineId, sessionId, title }] = matches;
    return { answer: `Review the follow-up for ${title}.`, proposal: { machineId, sessionId, text } };
  }
  if (!matches.length) return;
  const choices = matches.slice(0, 4).map(match => match.label).join('. ');
  return { answer: `Which session did you mean? ${choices}.` };
}

export async function answerObserverLive(text: string, history: ObserverRequest['history'],
  signal: AbortSignal, config: AppConfig): Promise<Pick<ObserverResult, 'answer' | 'proposal' | 'action'>> {
  const query = text.toLowerCase().replace(/[.!?]+$/g, '').replace(/’/g, "'").replace(/ right now$/, '');
  const attention = ['what needs me', 'what needs my attention', 'what needs attention'].includes(query);
  const running = ["what's running", 'what is running', 'which sessions are running'].includes(query);
  const overview = ['give me a briefing', 'how many active sessions are there', 'how many active sessions are there in codeai',
    'how many active sessions are there in code ai'].includes(query);
  if (attention || running || overview) {
    const { machines } = await observerSnapshot(signal);
    const { counts, rows, total } = observerContext(machines);
    const offline = machines.some(machine => machine.machine.state !== 'online') ? ' Some machines are offline.' : '';
    if (overview) {
      const summary = Object.entries(counts).map(([state, count]) => `${count} ${state.replace('needs-you', 'need you')}`).join(', ');
      return { answer: `There ${total === 1 ? 'is 1 active session' : `are ${total} active sessions`}${summary ? `: ${summary}` : ''}.${offline}` };
    }
    const matches = rows.filter(row => running ? row.state === 'running' : row.state === 'needs-you' || row.state === 'failed');
    const count = running ? counts.running ?? 0 : (counts['needs-you'] ?? 0) + (counts.failed ?? 0);
    const list = matches.slice(0, 4).map(row => `${row.title} in ${row.project} on ${row.machine}`).join(', ');
    const status = running ? 'running' : 'waiting for attention';
    return { answer: `${count ? `${count} ${count === 1 ? 'session is' : 'sessions are'} ${status}${list ? `: ${list}` : ''}.`
      : `No sessions are ${status}.`}${offline}` };
  }
  const followUp = /^(?:prepare|draft|send) (?:a )?follow[ -]?up (?:for|to) (?:the )?(.+?),? saying\s*:?\s+(.+)/is.exec(text)
    ?? /^tell (?:the )?(.+?) to (.+)/is.exec(text);
  if (followUp) {
    const resolved = resolveFollowUp(await observerSnapshot(signal), followUp[1], followUp[2].trim());
    if (resolved) return resolved;
  }
  const command = observerCommand(text);
  if (command && command !== 'more') return { answer: 'Review the current preview in CodeAI to confirm or discard it.' };
  return askObserver({ provider: 'codex', text, history, offset: 0 }, signal, config, true);
}
