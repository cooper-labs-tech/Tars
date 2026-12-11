import { test } from '@playwright/test';

/**
 * BAC-664, option A, part 2: a restart to install an update loses nothing. Draft: the ways it can fail, written
 * before any code (Workflow Rule 3). Each case becomes a test that drives the real app through launchSandboxed
 * (e2e/fixture.mjs): agents on the recording fake CLI, a draft typed in a terminal and in a room's composer, then
 * the app's own "quit to install" path (update-checker.ts quitAndInstall, its before-quit), and a second launch on the
 * same sandbox HOME and user data. The artefact: the trace, both launches' screenshots, and a JSON of every agent's
 * session id, status and draft before and after.
 *
 * What the Audit found (reports/hot-reload/AUDIT.md, section 3, "The drafts"): today a restart keeps neither the
 * composer's draft (RoomView, React state only) nor a line typed and not sent in a terminal (it lives in the CLI's
 * process). crash-resume.ts resumes working agents after an abrupt stop only. So part 2 makes these survive.
 *
 * U1. An agent that was working is not started again on its own conversation after the restart (a new session, or
 *     none), or is resumed with the note of an abrupt stop although Tars was quit on purpose.
 * U2. An agent that was idle or waiting comes back working, or on another conversation, or loses its card's state.
 * U3. A line typed in an agent's terminal and not sent is gone after the restart, or comes back where Tars was not
 *     sure of it (input-draft.ts gave up on it), or is sent instead of being put back.
 * U4. A room composer's draft is gone after the restart, or comes back in another room.
 * U5. A delegated task in progress is lost, or reported done, or run twice.
 * U6. The quit for the update leaves a terminal process behind, or the second launch is refused by the first's
 *     lock or port 31415.
 * U7. A restart that is not for an update (the user's own quit) changes behaviour because of this work.
 */
test.describe('a restart to install an update keeps every agent and every draft (draft, BAC-664 part 2)', () => {
  test.fixme('U1. a working agent resumes on its own conversation, without the abrupt stop note', async () => {});
  test.fixme('U2. an idle or waiting agent comes back as it was, on its conversation', async () => {});
  test.fixme('U3. an unsent line in a terminal is put back, never sent, and only where Tars was sure of it', async () => {});
  test.fixme("U4. a room composer's draft is back in its own room", async () => {});
  test.fixme('U5. a delegated task in progress is neither lost, nor reported done, nor run twice', async () => {});
  test.fixme('U6. no terminal survives the quit, and the second launch starts', async () => {});
  test.fixme("U7. the user's own quit behaves as before", async () => {});
});
