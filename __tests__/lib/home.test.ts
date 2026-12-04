import { describe, it, expect } from 'vitest';
import {
  agentLine, ageOf, callCaption, countWord, dateLine, homeAgents, homeLabel, homeProject, homeView, stateOf, subOf,
  withheldLines,
  type HomeAgent,
} from '../../src/lib/home';

/**
 * What Home says (direction B, PR 3), written before the code. Frames: `B · Home`
 * (busy, one asks), `B · Home, nothing asks`, `B · Home, no agent at work`,
 * `B · Home, no agent yet`, design/modern-a.pen (#758).
 *
 * Which project (homeProject, homeAgents). How it can fail:
 * 1. Home mixes the agents of two projects, or lists a chat's runner (kind
 *    'chat'), which the sidebar shows as a chat, not as an agent;
 * 2. Home jumps to another project while it is on screen because another
 *    agent repainted (lastActivity moves on every repaint);
 * 3. it keeps a project that has no agent left, or picks none while agents exist;
 * 4. an ask waits in a project and Home opens on a quieter one; or, with no
 *    ask, on a project where nothing works while another one is at work.
 *
 * The header (homeView, countWord, dateLine, homeLabel). How it can fail:
 * 5. the title counts an idle or asleep agent as at work, or forgets one that
 *    waits on the person; says "1 agents" or "One agents";
 * 6. the subtitle says nothing asks while one waits on the person, or "the
 *    rest can wait" when there is no rest;
 * 7. the date line is not the project's, says a project when there is none, or
 *    is not lower case, or names the wrong weekday (4 December 2026 is a Friday);
 * 8. with no agent, the page says "add a project" to someone who has projects.
 *
 * The one in front, the ask, the others (homeView). How it can fail:
 * 9. the terminal in front is an idle agent's while another works, or is not
 *    the orchestrator when it works;
 * 10. the agent in front is listed again among the others;
 * 11. the banner shows a question Tars no longer holds (the agent runs again),
 *     or the newest of two questions instead of the one waiting longest;
 * 12. the others are listed in an order that moves with every repaint.
 *
 * Each agent's line and word (agentLine, stateOf, subOf, ageOf). How it can fail:
 * 13. an asleep agent reads idle, or its line does not say how it wakes;
 * 14. an agent at work shows its last task's checkpoint over the task it has
 *     just been given;
 * 15. an idle agent's last work has no age, or a wrong one ("0h ago", "24h ago"
 *     for yesterday), or a time that does not parse prints "NaN";
 * 16. a claude agent is named by its provider rather than its model, or
 *     another CLI by a model it does not show.
 *
 * After the Audit of #766 (S1, N1, N3; frames `B · Home, a long call` and
 * `B · Home, a call withheld`, and the busy frames by name):
 * 17. a time reads "09:40" where the frames write "9:40";
 * 18. the asking agent's row repeats the banner ("Asks to run a command.")
 *     where the agent said in its own words what it wants;
 * 19. a call longer than its block does not say so, so the person allows what
 *     they never scrolled to; or a short one says it;
 * 20. a withheld call shows Decline alone and nothing says why, when the state
 *     mod gave no reason.
 *
 * After the Audit's delta on #766 (S2):
 * 21. the caption counts line breaks, but the block wraps: a call of one line
 *     and 1,200 characters scrolls with nothing saying so. Whether the block
 *     overflows, as measured, decides; the count only says how many lines;
 * 22. a single line is said "1 lines".
 */

const NOW = new Date(2026, 11, 4, 11, 0, 0); // Friday 4 December 2026, 11:00 local
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

let n = 0;
function agent(over: Partial<HomeAgent> = {}): HomeAgent {
  n += 1;
  return {
    id: `a${n}`,
    name: `Agent ${n}`,
    status: 'idle',
    projectPath: '/code/atlas-api',
    lastActivity: minutesAgo(60),
    ...over,
  } as HomeAgent;
}

const ask = (askedMinutesAgo: number, subject = 'npm run e2e -- --grep inbox') => ({
  tool: 'Bash', askedAt: minutesAgo(askedMinutesAgo), until: minutesAgo(-10), subject, fields: { command: subject },
});

describe('homeAgents', () => {
  it('1. a project\'s own agents, never another project\'s nor a chat\'s runner', () => {
    const main = agent({ name: 'Main', role: 'orchestrator' });
    const other = agent({ projectPath: '/code/harbor-billing' });
    const runner = agent({ kind: 'chat' });
    expect(homeAgents([main, other, runner], '/code/atlas-api').map(a => a.id)).toEqual([main.id]);
  });

  it('12. the orchestrator first, then by name, asleep last, whatever the activity', () => {
    const qa = agent({ name: 'QA', status: 'asleep', lastActivity: minutesAgo(1) });
    const fe = agent({ name: 'Frontend', lastActivity: minutesAgo(2) });
    const be = agent({ name: 'Backend', lastActivity: minutesAgo(500) });
    const main = agent({ name: 'Main', role: 'orchestrator', lastActivity: minutesAgo(900) });
    expect(homeAgents([qa, fe, be, main], '/code/atlas-api').map(a => a.name)).toEqual(['Main', 'Backend', 'Frontend', 'QA']);
  });
});

describe('homeProject', () => {
  it('3. none without agents; a chat\'s runner alone is not a project\'s agent', () => {
    expect(homeProject([], null)).toBeNull();
    expect(homeProject([agent({ kind: 'chat' })], null)).toBeNull();
  });

  it('2. keeps the project on screen while it has an agent, whatever moves elsewhere', () => {
    const quiet = agent({ projectPath: '/code/atlas-api', lastActivity: minutesAgo(600) });
    const busy = agent({ projectPath: '/code/harbor-billing', status: 'running', lastActivity: minutesAgo(0) });
    expect(homeProject([quiet, busy], '/code/atlas-api')).toBe('/code/atlas-api');
  });

  it('3. leaves a project that has no agent left', () => {
    const a = agent({ projectPath: '/code/harbor-billing' });
    expect(homeProject([a], '/code/atlas-api')).toBe('/code/harbor-billing');
  });

  it('4. opens where a question waits longest, then where an agent works, then the latest', () => {
    const working = agent({ projectPath: '/code/studio-site', status: 'running', lastActivity: minutesAgo(0) });
    const asksOld = agent({ projectPath: '/code/harbor-billing', status: 'waiting', permissionAsk: ask(9) });
    const asksNew = agent({ projectPath: '/code/atlas-api', status: 'waiting', permissionAsk: ask(2) });
    expect(homeProject([working, asksNew, asksOld], null)).toBe('/code/harbor-billing');

    const idleRecent = agent({ projectPath: '/code/atlas-api', lastActivity: minutesAgo(1) });
    const workingOld = agent({ projectPath: '/code/harbor-billing', status: 'running', lastActivity: minutesAgo(50) });
    expect(homeProject([idleRecent, workingOld], null)).toBe('/code/harbor-billing');

    const older = agent({ projectPath: '/code/atlas-api', lastActivity: minutesAgo(90) });
    const newer = agent({ projectPath: '/code/harbor-billing', lastActivity: minutesAgo(5) });
    expect(homeProject([older, newer], null)).toBe('/code/harbor-billing');
  });
});

describe('countWord', () => {
  it('5. words to nine, then figures', () => {
    expect([1, 2, 3, 9, 10, 12].map(countWord)).toEqual(['One', 'Two', 'Three', 'Nine', '10', '12']);
  });
});

describe('dateLine and homeLabel', () => {
  it('7. the project\'s name and the day, lower case, Friday 4 December 2026', () => {
    expect(dateLine('atlas-api', NOW)).toBe('atlas-api · friday 4 december');
  });

  it('7, 8. no project yet only when there is none', () => {
    expect(homeLabel(null, 0)).toBe('no project yet');
    expect(homeLabel(null, 2)).toBe('no agent yet');
    expect(homeLabel('/Users/x/code/atlas-api', 2)).toBe('atlas-api');
  });
});

describe('homeView', () => {
  it('8. no agent: the frame\'s words with no project, and none of "add a project" once there is one', () => {
    expect(homeView([], 0)).toMatchObject({
      state: 'empty', title: 'No agent yet.', subtitle: 'Add a project, then give it an orchestrator: its chat opens here.',
      focus: null, ask: null, others: [],
    });
    expect(homeView([], 1).subtitle).toBe('Give a project an orchestrator: its chat opens here.');
  });

  it('5. no agent at work: idle, asleep, stopped and done are not at work; all are listed', () => {
    const list = [agent({ status: 'idle' }), agent({ status: 'asleep' }), agent({ status: 'stopped' }), agent({ status: 'completed' })];
    const view = homeView(list, 1);
    expect(view).toMatchObject({ state: 'idle', title: 'No agent at work.', subtitle: 'They wait for a task: give one in a chat.', focus: null, ask: null });
    expect(view.others).toEqual(list.map(a => a.id));
  });

  it('5, 6. one at work, nothing asks', () => {
    const v = homeView([agent({ status: 'running' }), agent()], 1);
    expect(v.title).toBe('One agent at work.');
    expect(v.subtitle).toBe('Nothing asks you anything.');
  });

  it('5, 6. an agent that waits on the person is at work and asks; the rest can wait only if there is a rest', () => {
    const main = agent({ name: 'Main', role: 'orchestrator', status: 'running' });
    const be = agent({ name: 'Backend', status: 'running' });
    const fe = agent({ name: 'Frontend', status: 'waiting', permissionAsk: ask(1) });
    const qa = agent({ name: 'QA' });
    const v = homeView([main, be, fe, qa], 1);
    expect(v.title).toBe('Three agents at work.');
    expect(v.subtitle).toBe('One asks you something. The rest can wait.');

    expect(homeView([fe], 1).subtitle).toBe('One asks you something.');
    const fe2 = agent({ status: 'waiting' });
    expect(homeView([fe, fe2], 1).subtitle).toBe('Two ask you something.');
  });

  it('9, 10. the orchestrator in front when it works, never again among the others', () => {
    const main = agent({ name: 'Main', role: 'orchestrator', status: 'running' });
    const be = agent({ name: 'Backend', status: 'running' });
    const qa = agent({ name: 'QA' });
    const v = homeView([main, be, qa], 1);
    expect(v.focus).toBe(main.id);
    expect(v.others).toEqual([be.id, qa.id]);
  });

  it('9. an idle orchestrator is not in front: the first at work is', () => {
    const main = agent({ name: 'Main', role: 'orchestrator' });
    const be = agent({ name: 'Backend', status: 'running' });
    const v = homeView([main, be], 1);
    expect(v.focus).toBe(be.id);
    expect(v.others).toEqual([main.id]);
  });

  it('11. the banner is the question waiting longest, and only one Tars still holds', () => {
    const late = agent({ status: 'waiting', permissionAsk: ask(1) });
    const first = agent({ status: 'waiting', permissionAsk: ask(6) });
    const runsAgain = agent({ status: 'running', permissionAsk: ask(30) });
    expect(homeView([late, first, runsAgain], 1).ask).toBe(first.id);
    expect(homeView([runsAgain], 1).ask).toBeNull();
  });
});

describe('stateOf', () => {
  it('13. each status has its word and tone; asleep is hollow', () => {
    expect(stateOf(agent({ status: 'running' }))).toEqual({ word: 'working', tone: 'running', hollow: false });
    expect(stateOf(agent({ status: 'waiting' }))).toEqual({ word: 'asks you', tone: 'waiting', hollow: false });
    expect(stateOf(agent({ status: 'asleep' }))).toEqual({ word: 'asleep', tone: 'idle', hollow: true });
    expect(stateOf(agent({ status: 'error' }))).toEqual({ word: 'error', tone: 'error', hollow: false });
    expect(stateOf(agent({ status: 'stopped' }))).toEqual({ word: 'stopped', tone: 'idle', hollow: false });
    expect(stateOf(agent({ status: 'idle' }))).toEqual({ word: 'idle', tone: 'idle', hollow: false });
    expect(stateOf(agent({ status: 'completed' }))).toEqual({ word: 'idle', tone: 'idle', hollow: false });
  });
});

describe('agentLine', () => {
  it('13. asleep: since when, and how it wakes', () => {
    expect(agentLine(agent({ status: 'asleep', asleepSince: new Date(2026, 11, 4, 9, 40).toISOString() }), NOW))
      .toBe('Asleep since 9:40. It wakes when it is given a task.');
    expect(agentLine(agent({ status: 'asleep', asleepSince: new Date(2026, 11, 4, 14, 5).toISOString() }), NOW))
      .toBe('Asleep since 14:05. It wakes when it is given a task.');
    expect(agentLine(agent({ status: 'asleep' }), NOW)).toBe('Asleep. It wakes when it is given a task.');
  });

  it('14. at work: the newer of its own line and the task it was given', () => {
    const checkpoint = { line: 'Rate-limits the export route. 14 tests passed.', at: minutesAgo(2) };
    const task = { ref: 't-1', from: 'Main', startedAt: minutesAgo(20), firstLine: 'Rate-limit the export route' };
    expect(agentLine(agent({ status: 'running', checkpoint, taskBanner: { task, waiting: [] } }), NOW)).toBe(checkpoint.line);
    const newTask = { ...task, startedAt: minutesAgo(1), firstLine: 'Write the release notes' };
    expect(agentLine(agent({ status: 'running', checkpoint, taskBanner: { task: newTask, waiting: [] } }), NOW)).toBe('Write the release notes');
    expect(agentLine(agent({ status: 'running', currentTask: 'Fix the inbox' }), NOW)).toBe('Fix the inbox');
    expect(agentLine(agent({ status: 'running' }), NOW)).toBe('At work.');
  });

  it('18. asks: in its own words when it said them since its task began', () => {
    const task = { ref: 't-1', from: 'Main', startedAt: minutesAgo(20), firstLine: 'The empty inbox' };
    const said = { line: 'Wants to run the inbox e2e before it reports.', at: minutesAgo(2) };
    expect(agentLine(agent({ status: 'waiting', permissionAsk: ask(1), checkpoint: said, taskBanner: { task, waiting: [] } }), NOW)).toBe(said.line);
    const stale = { line: 'Shipped the last task.', at: minutesAgo(60) };
    expect(agentLine(agent({ status: 'waiting', permissionAsk: ask(1), checkpoint: stale, taskBanner: { task, waiting: [] } }), NOW)).toBe('Asks to run a command.');
  });

  it('asks: what it asks to do, or that its terminal holds the question', () => {
    expect(agentLine(agent({ status: 'waiting', permissionAsk: ask(1) }), NOW)).toBe('Asks to run a command.');
    expect(agentLine(agent({ status: 'waiting', permissionAsk: { ...ask(1), tool: 'Write', subject: 'src/x.ts' } }), NOW)).toBe('Asks to use Write.');
    expect(agentLine(agent({ status: 'waiting' }), NOW)).toBe('Waits on you in its terminal.');
  });

  it('15. idle: its last line with its age, or that it waits', () => {
    expect(agentLine(agent({ checkpoint: { line: 'Release notes for 2.0.7.', at: minutesAgo(120) } }), NOW))
      .toBe('Last: release notes for 2.0.7, 2h ago.');
    expect(agentLine(agent({ checkpoint: { line: 'QA passed on #759', at: minutesAgo(5) } }), NOW))
      .toBe('Last: QA passed on #759, 5m ago.');
    expect(agentLine(agent(), NOW)).toBe('Waits for a task.');
    expect(agentLine(agent({ checkpoint: { line: 'x', at: 'not a date' } }), NOW)).toBe('Last: x.');
  });

  it('error and stopped say so', () => {
    expect(agentLine(agent({ status: 'error' }), NOW)).toBe('Stopped on an error.');
    expect(agentLine(agent({ status: 'stopped', stoppedBy: 'you' }), NOW)).toBe('Stopped by you.');
    expect(agentLine(agent({ status: 'stopped' }), NOW)).toBe('Stopped.');
  });
});

describe('ageOf', () => {
  it('15. now, minutes, hours, yesterday, days; nothing for a date that does not parse', () => {
    expect(ageOf(minutesAgo(0), NOW)).toBe('just now');
    expect(ageOf(minutesAgo(12), NOW)).toBe('12m ago');
    expect(ageOf(minutesAgo(60), NOW)).toBe('1h ago');
    expect(ageOf(new Date(2026, 11, 3, 23, 30).toISOString(), NOW)).toBe('11h ago');
    expect(ageOf(new Date(2026, 11, 3, 9, 0).toISOString(), NOW)).toBe('yesterday');
    expect(ageOf(new Date(2026, 11, 1, 9, 0).toISOString(), NOW)).toBe('3d ago');
    expect(ageOf('nope', NOW)).toBe('');
  });
});

describe('callCaption', () => {
  it('19, 21. said exactly when the block overflows, whatever the count of lines', () => {
    expect(callCaption(1, false)).toBe('');
    expect(callCaption(8, false)).toBe('');
    expect(callCaption(9, true)).toBe('9 lines. The call scrolls here; the answers stay.');
    expect(callCaption(38, true)).toBe('38 lines. The call scrolls here; the answers stay.');
    expect(callCaption(3, true)).toBe('3 lines. The call scrolls here; the answers stay.');
  });

  it('22. one line, said in the singular', () => {
    expect(callCaption(1, true)).toBe('1 line. The call scrolls here; the answers stay.');
  });
});

describe('withheldLines', () => {
  it('20. why it was withheld, or that it was, and why there is no Allow once', () => {
    const sentence = 'Tars was not shown what it would write, so it cannot be allowed here: decline it, or answer in its terminal.';
    expect(withheldLines({ withheld: true, withheldWhy: 'content: 3,014 characters, past the 2,000 the window shows' }))
      .toEqual(['content: 3,014 characters, past the 2,000 the window shows', sentence]);
    expect(withheldLines({ withheld: true })).toEqual(['content withheld', sentence]);
    expect(withheldLines({})).toEqual([]);
  });
});

describe('subOf', () => {
  it('16. a claude agent by its model, another CLI by its name', () => {
    expect(subOf(agent({ provider: 'claude', model: 'opus 5' }))).toBe('opus 5');
    expect(subOf(agent({ model: 'sonnet 5' }))).toBe('sonnet 5');
    expect(subOf(agent({ provider: 'codex', model: 'gpt-5.3' }))).toBe('codex');
    expect(subOf(agent({}))).toBe('claude');
  });
});
