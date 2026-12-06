import { RouteApp, RouteContext } from './types';
import { chatHeadOf } from '../chat-senders';
import { answerError, because, type ErrorCode } from '../../utils/answer-error';

/**
 * Why Slack refused a post, by the error token its client puts in `data.error`: [its tokens, Tars's words, the code].
 * The token is Slack's fixed vocabulary, never shown: the clause is Tars's, so the agent that called send_slack can tell
 * the user what to fix. A token not listed gets no clause.
 */
const SLACK_REFUSALS: ReadonlyArray<readonly [readonly string[], string, ErrorCode]> = [
  [['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired'], 'the bot\'s token was refused, so check it in Settings > Slack', 'denied'],
  [['not_in_channel', 'is_archived', 'restricted_action'], 'the bot may not post in that channel', 'denied'],
  [['channel_not_found'], 'there is no such channel', 'missing'],
  [['internal_error', 'fatal_error', 'service_unavailable'], because('server-error'), 'server-error'],
];

/** Whether Slack refused with one of `tokens`. */
function isSlackToken(err: unknown, tokens: readonly string[]): boolean {
  const said = (err as { data?: { error?: unknown } } | null)?.data?.error;
  return typeof said === 'string' && tokens.includes(said);
}

export function registerSlackRoutes(app: RouteApp, ctx: RouteContext): void {
  // POST /api/slack/send
  app.post('/api/slack/send', async (req, sendJson) => {
    const { message } = req.body as { message: string };
    if (!message) {
      sendJson({ error: 'message is required' }, 400);
      return;
    }

    const slackApp = ctx.getSlackApp();
    // The settings as they are now, not the server's startup snapshot.
    const settings = ctx.getAppSettings();
    if (!slackApp || !settings.slackChannelId) {
      sendJson({ error: 'Slack not configured or no channel ID' }, 400);
      return;
    }

    try {
      const postParams: { channel: string; text: string; mrkdwn: boolean; thread_ts?: string } = {
        channel: ctx.slackResponseChannel || settings.slackChannelId,
        // Headed by the chat it comes from: Slack's way to name it (PR F).
        text: `${chatHeadOf(req.callerAgentId)}:crown: ${message}`,
        mrkdwn: true,
      };
      if (ctx.slackResponseThreadTs) {
        postParams.thread_ts = ctx.slackResponseThreadTs;
      }
      await slackApp.client.chat.postMessage(postParams);
      sendJson({ success: true });
    } catch (err) {
      const refused = SLACK_REFUSALS.find(([tokens]) => isSlackToken(err, tokens));
      if (refused) {
        // Slack's refusal is no fault of Tars's: warn level, as answerStatus logs a service's.
        console.warn('[slack] Tars could not send the message to Slack.', err);
        sendJson({ error: `Tars could not send the message to Slack: ${refused[1]}.`, code: refused[2] }, 500);
        return;
      }
      sendJson(answerError('slack', err, 'Tars could not send the message to Slack.'), 500);
    }
  });
}
