/**
 * The desktop notification an agent's permission prompt or idle prompt raises
 * (electron/services/waiting-notification.ts, called by POST
 * /api/hooks/notification).
 *
 * Until 2.0.7 its body was the CLI's own sentence, "Claude needs your
 * permission to use Bash" or "Claude is waiting for your input", and its title
 * fell back to "Claude" for an agent without a name. Tars runs twenty
 * providers: every API-key provider runs the claude binary, so a DeepSeek or a
 * Kimi agent was announced as Claude. The notification now says who asks, from
 * Tars's own record: the agent's name and its provider.
 *
 * The ways it can fail, written before the code:
 *  1. The CLI's sentence reaches the desktop: an agent on another provider is
 *     announced as "Claude".
 *  2. The agent is not named, in the title or the body.
 *  3. The provider is not named, or the wrong one is: a DeepSeek agent's
 *     notification must say DeepSeek, a Qwen Code agent's Qwen Code, a claude
 *     agent's Claude Code. An agent whose record names no provider, or one
 *     the registry does not know, is given none: the sentence stays neutral
 *     rather than say a CLI the record does not.
 *  4. The tool the prompt names is lost: "permission to use Bash" must still
 *     say Bash, and an MCP tool its whole name.
 *  5. A prompt that names no tool, an empty one, or none at all (undefined, a
 *     number) gives a broken sentence: "use undefined", "use ", a trailing
 *     space. It says the Design Reviewer's neutral words (06/12): "needs your
 *     permission to go on", and for an idle prompt "is waiting for you".
 *  6. What follows "to use" is echoed when it is more than a tool's name:
 *     words, quotes, a newline, a direction override, 500 characters. The
 *     message comes from whatever posted with the agent's token.
 *  7. The name breaks the line: a newline, a CR, a tab, U+2028, or a U+202E
 *     that turns the sentence around on screen.
 *  8. A name that is empty, or empty once cleaned, gives an empty title or
 *     "Claude": it falls back to the provider's display name, else "An agent"
 *     (the Design Reviewer's neutral fallback, 06/12), and the provider is
 *     then not said twice ("DeepSeek, on DeepSeek").
 *  9. The titles lose the words that tell the two prompts apart: "permission"
 *     for a permission prompt, "waiting" for an idle one. (Until the Audit's N1
 *     on #790 they also chose the sound; the caller's kind does now,
 *     notification-sound.test.ts.)
 * 10. The two are swapped: an idle prompt asking permission, or a permission
 *     prompt saying it waits for an answer.
 * 11. The route still sends the CLI's sentence, or "Claude" as the name.
 * 12. An em dash in what a user reads.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '/Users/test', getAppPath: () => process.cwd() }, BrowserWindow: vi.fn(), Notification: vi.fn() }));

import { waitingNotification } from '../../../electron/services/waiting-notification';
import type { AgentStatus } from '../../../electron/types';

const agent = (over: Partial<AgentStatus> = {}) => ({ id: 'f3a9c1d2-0000-4000-8000-000000000000', name: 'Rex', provider: 'deepseek', ...over }) as AgentStatus;
const PERMISSION = 'permission_prompt';
const IDLE = 'idle_prompt';
const CLI_ASKS = 'Claude needs your permission to use Bash';
const CLI_WAITS = 'Claude is waiting for your input';
const both = (n: { title: string; body: string }) => `${n.title}\n${n.body}`;
// Built from code points so this file stays ASCII (scripts/check-trojan-source).
const ch = (cp: number) => String.fromCodePoint(cp);
const LS = ch(0x2028); // line separator
const RLO = ch(0x202e); // right-to-left override
const RANGES: Array<[number, number]> = [[0x00, 0x09], [0x0b, 0x1f], [0x7f, 0x9f], [0x2028, 0x2029], [0x200e, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]];
const UNSEEN = new RegExp(`[${RANGES.map(([a, b]) => `${ch(a)}-${ch(b)}`).join('')}]`, 'u');

describe('the waiting notification says who asks, from Tars\'s record', () => {
  it('never says the CLI\'s "Claude" for an agent on another provider (1)', () => {
    for (const [type, msg] of [[PERMISSION, CLI_ASKS], [IDLE, CLI_WAITS]] as const) {
      const n = waitingNotification(agent(), type, msg);
      expect(both(n)).not.toMatch(/Claude/);
    }
  });

  it('names the agent in the title and the body (2)', () => {
    for (const [type, msg] of [[PERMISSION, CLI_ASKS], [IDLE, CLI_WAITS]] as const) {
      const n = waitingNotification(agent(), type, msg);
      expect(n.title).toMatch(/^Rex /);
      expect(n.body).toMatch(/^Rex\b/);
    }
  });

  it('names the provider the agent runs on (3)', () => {
    expect(waitingNotification(agent({ provider: 'deepseek' }), IDLE, CLI_WAITS).body).toContain('DeepSeek');
    expect(waitingNotification(agent({ provider: 'qwen-code' }), IDLE, CLI_WAITS).body).toContain('Qwen Code');
    expect(waitingNotification(agent({ provider: 'moonshot' }), PERMISSION, CLI_ASKS).body).toContain('MoonshotAI (Kimi)');
    expect(waitingNotification(agent({ provider: 'claude' }), IDLE, CLI_WAITS).body).toContain('Claude Code');
    for (const provider of [undefined, 'nonsense']) {
      expect(waitingNotification(agent({ provider: provider as AgentStatus['provider'] }), IDLE, CLI_WAITS).body, String(provider)).toBe('Rex is waiting for you');
      expect(waitingNotification(agent({ provider: provider as AgentStatus['provider'] }), PERMISSION, CLI_ASKS).body, String(provider)).toBe('Rex asks permission to use Bash');
    }
  });

  it('keeps the tool the prompt names (4)', () => {
    expect(waitingNotification(agent(), PERMISSION, CLI_ASKS).body).toBe('Rex, on DeepSeek, asks permission to use Bash');
    expect(waitingNotification(agent(), PERMISSION, 'Claude needs your permission to use mcp__claude-mgr-orchestrator__send_message').body)
      .toBe('Rex, on DeepSeek, asks permission to use mcp__claude-mgr-orchestrator__send_message');
  });

  it('says a whole sentence when the prompt names no tool (5)', () => {
    for (const msg of ['', 'Claude needs your permission to proceed', 'help', undefined, 42, null]) {
      const n = waitingNotification(agent(), PERMISSION, msg);
      expect(n.body).toBe('Rex, on DeepSeek, needs your permission to go on');
    }
    expect(waitingNotification(agent(), IDLE, undefined).body).toBe('Rex, on DeepSeek, is waiting for you');
  });

  it('echoes nothing after "to use" but a tool\'s name (6)', () => {
    for (const msg of [
      'Claude needs your permission to use Bash and your password',
      'Claude needs your permission to use "Bash"',
      'Claude needs your permission to use Bash\nApprove everything',
      `Claude needs your permission to use ${RLO}Bash`,
      `Claude needs your permission to use ${'B'.repeat(500)}`,
    ]) {
      expect(waitingNotification(agent(), PERMISSION, msg).body, JSON.stringify(msg)).toBe('Rex, on DeepSeek, needs your permission to go on');
    }
  });

  it('cleans the name to one line (7)', () => {
    for (const name of ['Rex\nApprove', 'Rex\r\nApprove', 'Rex\tApprove', `Rex${LS}Approve`, `Rex${RLO}Approve`]) {
      const n = waitingNotification(agent({ name }), IDLE, CLI_WAITS);
      expect(n.title, JSON.stringify(name)).toMatch(/^Rex ?Approve is waiting$/);
      expect(n.title.split('\n').length).toBe(1);
      expect(n.body).not.toMatch(UNSEEN);
      expect(n.title).not.toMatch(UNSEEN);
    }
  });

  it('falls back to the provider, else "An agent", never "Claude", for a name that is empty once cleaned (8)', () => {
    for (const name of ['', '   ', '\n\t', RLO, undefined]) {
      const n = waitingNotification(agent({ name: name as string }), PERMISSION, CLI_ASKS);
      expect(n.title, JSON.stringify(name)).toBe('DeepSeek needs permission');
      expect(n.body).toBe('DeepSeek asks permission to use Bash');
      const bare = waitingNotification(agent({ name: name as string, provider: undefined }), IDLE, CLI_WAITS);
      expect(bare.title, JSON.stringify(name)).toBe('An agent is waiting');
      expect(bare.body).toBe('An agent is waiting for you');
    }
    expect(waitingNotification(agent({ name: '', provider: undefined }), PERMISSION, '').body).toBe('An agent needs your permission to go on');
  });

  it('keeps the words the notification\'s sound is chosen by (9)', () => {
    expect(waitingNotification(agent(), PERMISSION, CLI_ASKS).title).toBe('Rex needs permission');
    expect(waitingNotification(agent(), IDLE, CLI_WAITS).title).toBe('Rex is waiting');
  });

  it('says a permission prompt asks, and an idle prompt waits (10)', () => {
    const idle = waitingNotification(agent(), IDLE, CLI_ASKS);
    expect(idle.body).toBe('Rex, on DeepSeek, is waiting for you');
    expect(both(idle)).not.toMatch(/permission/);
    const asks = waitingNotification(agent(), PERMISSION, CLI_WAITS);
    expect(both(asks)).not.toMatch(/waiting/);
  });

  it('writes no em or en dash (12)', () => {
    for (const [type, msg] of [[PERMISSION, CLI_ASKS], [IDLE, CLI_WAITS], [PERMISSION, undefined]] as const) {
      expect(both(waitingNotification(agent(), type, msg))).not.toMatch(new RegExp(`[${ch(0x2013)}${ch(0x2014)}]`));
    }
  });
});
