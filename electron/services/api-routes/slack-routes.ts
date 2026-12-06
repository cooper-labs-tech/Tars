import { RouteApp, RouteContext } from './types';
import { chatHeadOf } from '../chat-senders';
import { answerError } from '../../utils/answer-error';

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
      sendJson(answerError('slack', err, 'Tars could not send the message to Slack.'), 500);
    }
  });
}
