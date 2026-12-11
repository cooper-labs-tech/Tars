/**
 * The one way Tars writes a value as a POSIX shell word, and reads one back.
 *
 * A leaf module: the providers (through cli-provider.ts), the hooks wiring
 * (hook-command.ts), the status line and Qwen Code's hooks all quote with it.
 * Each did its own until 2.0.8, and the hooks did not quote at all: Claude Code
 * and Gemini CLI run a hook's command with /bin/sh -c, and the bare path of a
 * hooks folder under ".../Tars Sandbox.app/..." was cut at the space, so every
 * hook failed with "No such file or directory".
 */

/**
 * A value as one POSIX shell word: wrapped in single quotes, each `'` in it
 * written `'\''`. Inside single quotes nothing is special, so spaces, `$`,
 * backticks, double quotes and line breaks reach the program as they are.
 *
 * Every folder a command hands its CLI (`--add-dir`, `--include-directories`)
 * goes through this. They used to be written `'${DATA_DIR}'`, and DATA_DIR carries the home folder's own name:
 * a home such as `/Users/o'neil` closed the quote early and the command did
 * not run, and a name built to close it could add arguments of its own.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Outside quotes, what ends a word or makes the shell do more than read it. */
const SPECIAL_UNQUOTED = /[\s;&|<>()$`*?[\]{}"'\\]/;

/**
 * What `command` is, read as one shell word that expands nothing: the value
 * /bin/sh would pass as its only argument word, or undefined when it is not
 * exactly that (two words, an operator, an unclosed quote, a `$` or a backtick
 * outside single quotes, a glob, a leading `~` or `#`).
 *
 * How Tars recognises a command it wrote, or the user quoted, as the path it
 * names: `'<path>'` (shellQuote), `"<path>"`, `<path\ with\ escapes>`.
 */
export function shellWord(command: string): string | undefined {
  const s = command.trim();
  if (!s || s[0] === '~' || s[0] === '#') return undefined;
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) return undefined;
      out += s.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      i++;
      for (;;) {
        if (i >= s.length) return undefined;
        const d = s[i];
        if (d === '"') { i++; break; }
        if (d === '$' || d === '`') return undefined;
        if (d === '\\' && i + 1 < s.length && '$`"\\\n'.includes(s[i + 1])) {
          if (s[i + 1] !== '\n') out += s[i + 1];
          i += 2;
          continue;
        }
        out += d;
        i++;
      }
    } else if (c === '\\') {
      if (i + 1 >= s.length) return undefined;
      if (s[i + 1] !== '\n') out += s[i + 1];
      i += 2;
    } else if (SPECIAL_UNQUOTED.test(c)) {
      return undefined;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}
