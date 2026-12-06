import { describe, it } from 'vitest';

/**
 * What git's failure says where gitRefusal (electron/core/chat-slots.ts) reads it with the error's cause: a chat's
 * first send, which makes its runner's worktree (electron/services/chat-runners.ts), and an agent's removal, which
 * removes its worktree (electron/core/agent-remove.ts).
 *
 * How this can fail, written before the code:
 * 1. git is not installed, or the system will not start it: the chat answers "Its worktree could not be made: git
 *    refused it without saying why.", and the agent's removal "git could not remove it (git refused it without saying
 *    why)", where git never ran. Each must say the cause in words, never its code (ENOENT) nor the error's message.
 * 2. A chat's runner keeps git's raw stderr: a fetch that fails logs the remote's URL with its credentials
 *    (https://user:token@host), where git's reason, its paths cut and its credentials out, is what the log needs.
 * 3. Over-correction: git's own refusal (a folder already there, its path) no longer reaches the page, cut as before.
 */

describe("a chat's first send, whose worktree git cannot make", () => {
  it.todo('1. git not installed: the cause in words');
  it.todo("2. a fetch that fails: git's reason in the log, without the remote's credentials");
  it.todo("3. git's own refusal, cut, as before");
});

describe("an agent's removal, whose worktree git cannot remove", () => {
  it.todo('1. git not installed: the worktree kept, the cause in words');
});
