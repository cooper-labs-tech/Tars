import { describe, it } from 'vitest';

/**
 * What Slack and Discord read when a bot command fails (electron/services/slack-bot.ts, discord-bot.ts), and what
 * send_discord answers the agent when Discord cannot be written to. A channel is read by everyone in it.
 *
 * How this can fail, written before the code:
 * 1. a start that fails says the error's own text in the channel: a spawn's command line, a path under the home, an
 *    errno, prefixed "Error:";
 * 2. Discord's usage that cannot be read says the error's text;
 * 3. a message the orchestrator cannot be given says the error's text;
 * 4. send_discord answers Discord's or the network's words (an API error naming the channel, a host), or its status
 *    is no longer 502;
 * 5. a start refused on purpose (no room for a chat's runner) loses its words, or says them after "Error:";
 * 6. the cause dropped, or the error not in the log.
 *
 * The bots and their command handling are the real ones; the start, the delivery, the usage read and Discord's client
 * throw what a test plants.
 */

describe('what a channel reads when a bot command fails', () => {
  it.todo('a start, the usage and a message to the orchestrator, on each planted error, in Slack and Discord (1 to 3, 6)');
  it.todo('4. send_discord, on each planted error: the sentence, the clause, 502');
  it.todo('5. a start refused on purpose keeps its words, in Slack and Discord');
});
