import { describe, it } from 'vitest';

/**
 * Why a file of Tars's own was unusable, in Tars's words (describeSecretFileError, electron/utils/secret-file.ts), and
 * chats.json's answers to the window that say it.
 *
 * The helper was made for the log: it answered the error's code (EACCES), 'not valid JSON' or the error's name, never
 * the file's text. Its answer now reaches the window too (chats.json's problem, a chat that could not be written), so
 * it says the cause as Tars names it everywhere (errorCode, because).
 *
 * How this can fail, written before the code:
 * 1. a code Tars has words for (EACCES, EPERM, ENOSPC, ENOENT, EBUSY) comes out as the code, not its words;
 * 2. a code Tars has no words for (EISDIR, EMFILE) comes out as the code, or as the error's name;
 * 3. a parser's refusal comes out with a byte of the file (its message quotes it: a cookie's name, a key's start), or
 *    as the parser's words ('not valid JSON', 'SyntaxError') rather than Tars's;
 * 4. the error's message (a path under the home) or its name (TypeError) reaches the text;
 * 5. what was thrown is no Error (a text holding a secret, null, undefined, an object with an exit status): the text
 *    comes out, or the helper throws;
 * 6. the cause sits under another error (`cause`), and is lost;
 * 7. the words do not fit where they go, in parentheses or after a colon: a capital, a closing period, a line break;
 * 8. chats.json as the window reads it: a file the system will not let Tars read, a file that is not a chats file and
 *    cannot be set aside, a write that fails: the problem and the write's reason hold the code, the message or a path,
 *    where they must say the cause in words; and the failed write's error is in no log, since the code it showed was
 *    its only trace. A file kept aside after a repair goes through the same helper.
 */

describe('why a file of Tars\'s own was unusable, in words', () => {
  it.todo('1. a code Tars has words for: its words');
  it.todo('2. a code Tars has no words for: words, never the code nor the name');
  it.todo('3. a parser\'s refusal: no byte of the file, nor the parser\'s words');
  it.todo('4, 5. no message, no name, no text thrown, and nothing thrown');
  it.todo('6. a cause one level down');
  it.todo('7. a clause: no capital, no period, one line');
});

describe('chats.json, as the window reads it', () => {
  it.todo('8. a file the system will not let Tars read');
  it.todo('8. a file that is not a chats file and cannot be set aside');
  it.todo('8. a write that fails, logged');
});
