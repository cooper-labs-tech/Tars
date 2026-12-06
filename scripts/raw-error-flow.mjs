#!/usr/bin/env node
/**
 * Where an error's own text leaves main (the plan: answer-error.ts, and the guard that reads this:
 * __tests__/electron/no-raw-error-answers.test.ts).
 *
 * A flow, not a pattern. Tainted: a catch binding, whatever its name; the first parameter of a `.catch(...)` callback,
 * of `.then(...)`'s second, of an `'error'` listener, or of a child process's or an fs callback, whatever its name and
 * destructured or not; a parameter named `err` or `error` that is not typed as text; anything named
 * `stderr` and any `.stderr`; and whatever is made from one of these (a property of it, a template or a `+` holding
 * it, `String()`, `JSON.stringify()`, a method called on it, a `new Error(...)` around it, an alias).
 *
 * A tainted value may reach only console.* (helpers called inside the line included), answerError (its error, never
 * its sentence), errorCode, reportHandledError, an instanceof, a comparison or a test (`.includes()`, `.test()`,
 * `is...()`, or a function called by its name whose answer is only tested), or the same value handed up (`throw err`,
 * `return err`, `reject(err)`, `callback(err)`, `emit('error', err)`, `Object.assign(err, ...)`). Anywhere else (a return, a throw, a stored property, a
 * call, the body of an arrow) is a use. So is a `new Refusal(...)` holding a tainted value or a path of Tars's own,
 * or a name made from one in its scope.
 * gitRefusal (core/chat-slots.ts) is allowed too: git's reason, each path cut to its last segment, without credentials,
 * or the cause in Tars's words. So is describeSecretFileError (utils/secret-file.ts): a file's failure in Tars's words.
 * And NoTerminalLeft's three helpers, markNoTerminal and noTerminalAnswer (core/no-terminal.ts) and apiAnswerForError
 * (core/pty-pool.ts): a full machine's sentence, Tars's own count, and nothing of any other error.
 * An allowed helper's own body, in the file named beside it in ALLOWED, is not read: it is where an error becomes
 * Tars's words, and its own tests say what it lets through. The same name in another file is read as any function.
 * One reviewed exception goes through the same way: codexTurnError (services/codex-sessions.ts), a codex turn's
 * error in the model API's own words, read from codex's session log. A rate limit or a model the account cannot use
 * is why the turn ended, and what the person must read; codex-sessions.test.ts pins it.
 *
 * Not followed (planted as known limits in the guard's test): an allSettled result's `.reason`, and a child's stdout
 * read on a failure path (`if (r.status !== 0) throw ... r.stdout`).
 *
 * A handler registered with ipcMain.handle itself is a use: what it throws reaches the window in its own words. So is
 * one registered under another name the file gives ipcMain: an alias, an import renamed or destructured, electron.ipcMain.
 * Not read (a known limit, planted in the guard's test): ipcMain handed to a function, which registers through its
 * parameter; reading it would need the call followed into the function.
 * Through handle() (core/ipc-handle.ts), a throw is answered by answerError, and the use is named by its channel.
 *
 * Not read: the boundaries that take an error whole, answer-error.ts, ipc-handle.ts and error-reports/ (which strips
 * the words).
 *
 * As a command: `node scripts/raw-error-flow.mjs` prints every use under electron/ with its file, line, channel or
 * function. `--shrink <allow.json>` lowers that list's counts to what the tree holds, and never adds to it.
 * `--init <allow.json>` wrote the first list, and refuses once it exists.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';

const LISTENS = new Set(['handle', 'handleOnce', 'on', 'once']);
/** The helpers a tainted value may be handed to, each with the file whose own body of it is not read: see the header. */
const ALLOWED = new Map([
  ['errorCode', 'electron/utils/answer-error.ts'],
  ['reportHandledError', 'electron/services/error-reports/handled.ts'],
  ['gitRefusal', 'electron/core/chat-slots.ts'],
  ['describeSecretFileError', 'electron/utils/secret-file.ts'],
  ['markNoTerminal', 'electron/core/no-terminal.ts'],
  ['noTerminalAnswer', 'electron/core/no-terminal.ts'],
  ['apiAnswerForError', 'electron/core/pty-pool.ts'],
  // The reviewed exception: see the header.
  ['codexTurnError', 'electron/services/codex-sessions.ts'],
]);
/** What registers a handler whose throw rejects the window's call (ipcMain.on's listeners answer nothing). */
const INVOKES = new Set(['handle', 'handleOnce']);
const PREDICATES = new Set(['test', 'includes', 'startsWith', 'endsWith', 'has', 'some', 'every', 'indexOf', 'lastIndexOf', 'Boolean', 'Number']);
const RETHROWS = new Set(['reject', 'callback', 'cb', 'done', 'next']);
/** Calls whose last argument is a node-style callback, the error first: a child process's, and fs's but its watchers. */
const NODE_CALLBACKS = new Set(['exec', 'execFile']);
const NODE_CALLBACK_MODULES = new Set(['fs', 'child_process', 'cp']);
const NOT_NODE_CALLBACKS = new Set(['watch', 'watchFile', 'unwatchFile', 'exists']);
const PURE = new Set(['String', 'JSON.stringify', 'Array.from', 'Buffer.from', 'Object.assign']);
const COMPARES = new Set([
  ts.SyntaxKind.InstanceOfKeyword, ts.SyntaxKind.InKeyword,
  ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanEqualsToken,
]);
const CARRIES = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]);
const TESTS_BOTH = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken]);
/** A parameter named err or error typed as one of these carries an error; typed `string` or `ChatErrorCode`, it does not. */
const ERROR_TYPE = /\b(?:Error|unknown|any)\b|Exception\b/;
/** Where an error is meant to go whole: answered by the helper, or reported without its words. */
export const BOUNDARIES = ['electron/utils/answer-error.ts', 'electron/core/ipc-handle.ts', 'electron/services/error-reports/'];
/** A path of Tars's own, which a Refusal must not hold: `AGENTS_FILE`, `DATA_DIR`, homedir(), app.getPath(). */
const TARS_PATH = /^[A-Z][A-Z0-9_]*_(FILE|DIR|PATH)$/;
const TARS_PATH_CALLS = new Set(['homedir', 'getPath']);

function bare(node) {
  let n = node;
  while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isTypeAssertionExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n)) n = n.expression;
  return n;
}

/** `foo`, `a.foo`, `a?.foo` → 'foo'; `JSON.stringify` → also 'JSON.stringify' in `dotted`. */
function calleeNames(callee) {
  const c = bare(callee);
  if (ts.isIdentifier(c)) return { name: c.text, dotted: c.text };
  if (ts.isPropertyAccessExpression(c)) {
    const head = bare(c.expression);
    return { name: c.name.text, dotted: ts.isIdentifier(head) ? `${head.text}.${c.name.text}` : null };
  }
  return { name: null, dotted: null };
}

/** Whether the value of `node` is only tested: a condition, a `!`, a comparison's side, or `&&`/`||` within one. */
function isTested(node) {
  let n = node;
  while (n.parent && (ts.isParenthesizedExpression(n.parent) || ts.isAsExpression(n.parent) || ts.isNonNullExpression(n.parent) || ts.isSatisfiesExpression(n.parent))) n = n.parent;
  const p = n.parent;
  if (!p) return false;
  if ((ts.isIfStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p)) && p.expression === n) return true;
  if ((ts.isForStatement(p) || ts.isConditionalExpression(p)) && p.condition === n) return true;
  if (ts.isPrefixUnaryExpression(p) && p.operator === ts.SyntaxKind.ExclamationToken) return true;
  if (ts.isBinaryExpression(p) && COMPARES.has(p.operatorToken.kind)) return true;
  return ts.isBinaryExpression(p) && TESTS_BOTH.has(p.operatorToken.kind) && isTested(p);
}

/** Whether `expr` is ipcMain: by its name or one of `mains`, or as a property (`electron.ipcMain`). */
function isIpcMainExpr(expr, mains) {
  const b = bare(expr);
  if (ts.isIdentifier(b)) return b.text === 'ipcMain' || mains.has(b.text);
  return ts.isPropertyAccessExpression(b) && b.name.text === 'ipcMain';
}

/**
 * The other names a file gives ipcMain: an import renamed (`{ ipcMain as main }`), a name destructured
 * (`{ ipcMain: bus } = ...`), an alias (`const ipc = ipcMain`, `= electron.ipcMain`, or of another alias).
 */
function ipcMainNames(source) {
  const mains = new Set();
  const visit = (node) => {
    if (ts.isImportSpecifier(node) && (node.propertyName ?? node.name).text === 'ipcMain') mains.add(node.name.text);
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name) && (node.propertyName ?? node.name).getText() === 'ipcMain') mains.add(node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isIpcMainExpr(node.initializer, mains)) mains.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return mains;
}

/** Whether `call` is ipcMain's own registration, of one of `kinds`, under any name `mains` gives it. */
function isIpcMain(call, kinds, mains) {
  const callee = call.expression;
  return ts.isPropertyAccessExpression(callee) && isIpcMainExpr(callee.expression, mains) && kinds.has(callee.name.text);
}

function channelOf(node, mains) {
  for (let n = node; n; n = n.parent) {
    if (!ts.isCallExpression(n)) continue;
    const wrapped = ts.isIdentifier(n.expression) && n.expression.text === 'handle';
    if (!wrapped && !isIpcMain(n, LISTENS, mains)) continue;
    const [first] = n.arguments;
    if (first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) return first.text;
  }
  return null;
}

function functionOf(node) {
  for (let n = node; n; n = n.parent) {
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name && ts.isIdentifier(n.name)) return n.name.text;
    if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && n.parent && (ts.isVariableDeclaration(n.parent) || ts.isPropertyAssignment(n.parent)) && ts.isIdentifier(n.parent.name)) return n.parent.name.text;
  }
  return null;
}

/** Whether a function's parameter at `index` carries an error: see the header. */
function carriesError(param, index, fn) {
  // By its place, whatever its name and destructured or not: a rejection handler's, an 'error' listener's, a node
  // callback's first parameter.
  const call = fn.parent;
  if (index === 0 && call && ts.isCallExpression(call) && call.arguments.includes(fn)) {
    const { name: method, dotted } = calleeNames(call.expression);
    if (method === 'catch' && call.arguments[0] === fn) return true;
    if (method === 'then' && call.arguments[1] === fn) return true;
    const [event] = call.arguments;
    if (['on', 'once', 'addListener', 'prependListener'].includes(method) && event && ts.isStringLiteral(event) && event.text === 'error') return true;
    const module = dotted && dotted !== method ? dotted.slice(0, dotted.indexOf('.')) : null;
    const nodeStyle = NODE_CALLBACKS.has(method) || (NODE_CALLBACK_MODULES.has(module) && !NOT_NODE_CALLBACKS.has(method));
    if (nodeStyle && call.arguments[call.arguments.length - 1] === fn) return true;
  }
  if (!ts.isIdentifier(param.name)) return false;
  const name = param.name.text;
  if (name === 'stderr') return true;
  if (name !== 'err' && name !== 'error') return false;
  return !param.type || ERROR_TYPE.test(param.type.getText());
}

/**
 * Every use of an error's text in `text` that leaves main: `{ file, line, text, where }`, `text` being the trimmed
 * source line of the tainted value, `where` the IPC channel, `fn:<name>` or `(top)`. Throws on a parse error.
 */
export function rawErrorUses(text, fileName) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const broken = source.parseDiagnostics ?? [];
  if (broken.length) throw new Error(`${fileName} could not be parsed: ${ts.flattenDiagnosticMessageText(broken[0].messageText, ' ')}`);
  const lines = text.split(/\r?\n/);
  const uses = [];
  const mains = ipcMainNames(source);
  /** Name → 'source' | 'alias' | false, per scope, innermost last. */
  const scopes = [new Map()];

  const lookup = (name) => {
    for (let i = scopes.length - 1; i >= 0; i -= 1) if (scopes[i].has(name)) return scopes[i].get(name);
    return false;
  };
  /** The error itself, handed up as it is: `err`, `Object.assign(err, ...)`. */
  const isSameError = (expr) => {
    const b = bare(expr);
    if (ts.isIdentifier(b)) return lookup(b.text) === 'source';
    return ts.isCallExpression(b) && calleeNames(b.expression).dotted === 'Object.assign' && b.arguments.length > 0 && isSameError(b.arguments[0]);
  };
  /** Above zero while visiting what a log line or an allowed call takes: nothing there is a use. */
  let quiet = 0;
  const quietly = (fn) => { quiet += 1; try { return fn(); } finally { quiet -= 1; } };
  /** Beside each name, per scope: whether it holds a path of Tars's own, which a Refusal must not name. */
  const PATH_OF = '\0path:';
  const holdsTarsPath = (node) => {
    let found = false;
    const look = (n) => {
      if (found) return;
      const named = n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.name === n;
      if (ts.isIdentifier(n) && (TARS_PATH.test(n.text) || (!named && lookup(PATH_OF + n.text) === true))) found = true;
      else if (ts.isCallExpression(n) && TARS_PATH_CALLS.has(calleeNames(n.expression).name)) found = true;
      else ts.forEachChild(n, look);
    };
    look(node);
    return found;
  };
  const declare = (nameNode, taint, tarsPath = false) => {
    if (ts.isIdentifier(nameNode)) {
      scopes[scopes.length - 1].set(nameNode.text, nameNode.text === 'stderr' ? 'source' : taint);
      scopes[scopes.length - 1].set(PATH_OF + nameNode.text, tarsPath);
      return;
    }
    for (const element of nameNode.elements) {
      if (ts.isOmittedExpression(element)) continue;
      if (element.initializer) visit(element.initializer);
      declare(element.name, taint, tarsPath);
    }
  };
  const taintName = (name) => {
    for (let i = scopes.length - 1; i >= 0; i -= 1) {
      if (scopes[i].has(name)) { if (!scopes[i].get(name)) scopes[i].set(name, 'alias'); return; }
    }
    scopes[0].set(name, 'alias');
  };
  const inScope = (fn) => { scopes.push(new Map()); try { fn(); } finally { scopes.pop(); } };

  /** The first tainted reference under `node`, to key the use by its line. */
  const firstTainted = (node) => {
    let found = null;
    const look = (n) => {
      if (found) return;
      const p = n.parent;
      const isName = p && ((ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n));
      if (ts.isIdentifier(n) && !isName && lookup(n.text)) { found = n; return; }
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'stderr') { found = n; return; }
      ts.forEachChild(n, look);
    };
    look(node);
    return found ?? node;
  };
  const note = (node) => {
    if (quiet > 0) return;
    const at = firstTainted(node);
    const line = source.getLineAndCharacterOfPosition(at.getStart(source)).line;
    const fn = functionOf(node);
    uses.push({ file: fileName, line: line + 1, text: lines[line].trim(), where: channelOf(node, mains) ?? (fn ? `fn:${fn}` : '(top)') });
  };
  const any = (nodes) => nodes.map(visit).some(Boolean);

  /** Where a value leaves: a return, a throw, a yield, an arrow's body. Each branch of a `?:` leaves on its own. */
  function sink(expr) {
    const b = bare(expr);
    if (ts.isConditionalExpression(b)) {
      visit(b.condition);
      sink(b.whenTrue);
      sink(b.whenFalse);
    } else if (isSameError(b)) {
      if (ts.isCallExpression(b)) b.arguments.slice(1).forEach(visit);
    } else if (visit(b)) note(b);
  }

  function visitFunction(fn) {
    // An allowed helper's own body, in its own file, is where an error becomes Tars's words: its tests read it.
    const own = ALLOWED.get(functionOf(fn)) === fileName;
    const body = () => inScope(() => {
      fn.parameters.forEach((param, index) => {
        if (param.initializer) visit(param.initializer);
        declare(param.name, carriesError(param, index, fn) ? 'source' : false);
      });
      if (!fn.body) return;
      if (ts.isBlock(fn.body)) fn.body.statements.forEach(visit);
      else sink(fn.body);
    });
    if (own) quietly(body);
    else body();
    return false;
  }

  function visitCall(node) {
    if (isIpcMain(node, INVOKES, mains) && quiet === 0) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
      const fn = functionOf(node);
      uses.push({ file: fileName, line: line + 1, text: lines[line].trim(), where: channelOf(node, mains) ?? (fn ? `fn:${fn}` : '(top)') });
    }
    const { name, dotted } = calleeNames(node.expression);
    const callee = bare(node.expression);
    let receiver = false;
    if (ts.isPropertyAccessExpression(callee)) receiver = visit(callee.expression);
    else if (!ts.isIdentifier(callee)) receiver = visit(callee);
    const args = node.arguments;

    if (dotted?.startsWith('console.') || ALLOWED.has(name)) { quietly(() => args.forEach(visit)); return false; }
    if (name === 'answerError') {
      quietly(() => args.slice(0, 2).forEach(visit));
      args.slice(2).forEach(arg => { if (visit(arg)) note(arg); });
      return false;
    }
    if (PREDICATES.has(name) || /^is[A-Z]/.test(name ?? '')) { args.forEach(visit); return false; }
    if (receiver && ts.isPropertyAccessExpression(callee)) { args.forEach(visit); return !isTested(node); }
    const taints = args.map(visit);
    if (!taints.some(Boolean)) return false;
    // A helper's answer only tested (missing(err), code(err)) shows nothing; a method's call may send it on its way.
    if (isTested(node) && ts.isIdentifier(callee)) return false;
    if (PURE.has(dotted)) return true;
    const sameError = args.every((arg, i) => !taints[i] || isSameError(arg));
    const toErrorListeners = name === 'emit' && args.length > 0 && ts.isStringLiteralLike(args[0]) && args[0].text === 'error';
    if ((RETHROWS.has(name) || toErrorListeners) && sameError) return false;
    note(node);
    return false;
  }

  function visitNew(node) {
    const { name } = calleeNames(node.expression);
    const args = node.arguments ?? [];
    const taint = any(args);
    if (name !== 'Refusal') return taint;
    if (taint || args.some(holdsTarsPath)) note(node);
    return false;
  }

  function visitBinary(node) {
    const op = node.operatorToken.kind;
    if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment) {
      const taint = visit(node.right);
      const left = bare(node.left);
      if (ts.isIdentifier(left)) { if (taint) taintName(left.text); }
      else if (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) {
        visit(left.expression);
        if (ts.isElementAccessExpression(left)) visit(left.argumentExpression);
        if (taint) note(node.right);
      } else if (taint) {
        const names = (n) => { if (ts.isIdentifier(n)) taintName(n.text); else ts.forEachChild(n, names); };
        names(left);
      }
      return taint;
    }
    const l = visit(node.left);
    const r = visit(node.right);
    if (COMPARES.has(op)) return false;
    if (op === ts.SyntaxKind.CommaToken) return r;
    return CARRIES.has(op) ? l || r : false;
  }

  function visit(node) {
    if (!node || ts.isTypeNode(node)) return false;
    if (ts.isFunctionLike(node)) return visitFunction(node);
    switch (node.kind) {
      case ts.SyntaxKind.InterfaceDeclaration:
      case ts.SyntaxKind.TypeAliasDeclaration:
      case ts.SyntaxKind.ImportDeclaration:
      case ts.SyntaxKind.ImportEqualsDeclaration:
        return false;
      case ts.SyntaxKind.SourceFile:
        node.statements.forEach(visit);
        return false;
      case ts.SyntaxKind.Block:
      case ts.SyntaxKind.ModuleBlock:
      case ts.SyntaxKind.CaseBlock:
      case ts.SyntaxKind.ForStatement:
      case ts.SyntaxKind.ForOfStatement:
      case ts.SyntaxKind.ForInStatement:
        inScope(() => ts.forEachChild(node, visit));
        return false;
      case ts.SyntaxKind.VariableDeclaration:
        declare(node.name, visit(node.initializer) ? 'alias' : false, Boolean(node.initializer) && holdsTarsPath(node.initializer));
        return false;
      case ts.SyntaxKind.CatchClause:
        inScope(() => {
          if (node.variableDeclaration) declare(node.variableDeclaration.name, 'source');
          node.block.statements.forEach(visit);
        });
        return false;
      case ts.SyntaxKind.ReturnStatement:
      case ts.SyntaxKind.YieldExpression:
      case ts.SyntaxKind.ThrowStatement:
        if (node.expression) sink(node.expression);
        return false;
      case ts.SyntaxKind.Identifier:
        return Boolean(lookup(node.text));
      case ts.SyntaxKind.PropertyAccessExpression:
        return visit(node.expression) || node.name.text === 'stderr';
      case ts.SyntaxKind.ElementAccessExpression: {
        const taint = visit(node.expression);
        visit(node.argumentExpression);
        return taint;
      }
      case ts.SyntaxKind.CallExpression:
        return visitCall(node);
      case ts.SyntaxKind.NewExpression:
        return visitNew(node);
      case ts.SyntaxKind.BinaryExpression:
        return visitBinary(node);
      case ts.SyntaxKind.ConditionalExpression:
        visit(node.condition);
        return [visit(node.whenTrue), visit(node.whenFalse)].some(Boolean);
      case ts.SyntaxKind.PrefixUnaryExpression:
      case ts.SyntaxKind.PostfixUnaryExpression:
      case ts.SyntaxKind.TypeOfExpression:
      case ts.SyntaxKind.VoidExpression:
      case ts.SyntaxKind.DeleteExpression:
        visit(node.operand ?? node.expression);
        return false;
      case ts.SyntaxKind.PropertyAssignment:
        if (ts.isComputedPropertyName(node.name)) visit(node.name.expression);
        return visit(node.initializer);
      case ts.SyntaxKind.ShorthandPropertyAssignment:
        return Boolean(lookup(node.name.text));
      case ts.SyntaxKind.PropertyDeclaration:
        if (node.initializer && visit(node.initializer)) note(node.initializer);
        return false;
      case ts.SyntaxKind.EnumDeclaration:
        return false;
      default: {
        let taint = false;
        ts.forEachChild(node, child => { if (visit(child)) taint = true; });
        return taint;
      }
    }
  }

  visit(source);
  return uses;
}

const SKIP_DIRS = new Set(['dist', 'node_modules', '__tests__']);

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : filesUnder(full);
    return /\.(ts|mts|cts)$/.test(entry.name) && !/\.(d|test|spec)\.[mc]?ts$/.test(entry.name) ? [full] : [];
  });
}

/** Every use under `dirs` (relative to `root`), and how many files were read. Throws on a folder it cannot read. */
export function scanTree(root, dirs) {
  const uses = [];
  let files = 0;
  for (const dir of dirs) {
    for (const file of filesUnder(join(root, dir))) {
      const rel = relative(root, file).split('\\').join('/');
      if (BOUNDARIES.some(boundary => rel === boundary || (boundary.endsWith('/') && rel.startsWith(boundary)))) continue;
      files += 1;
      uses.push(...rawErrorUses(readFileSync(file, 'utf-8'), rel));
    }
  }
  return { uses, files };
}

export const allowKey = (use) => `${use.file} | ${use.text}`;

function main(argv) {
  const root = resolve(fileURLToPath(import.meta.url), '..', '..');
  const { uses, files } = scanTree(root, ['electron']);
  const counts = {};
  for (const use of uses) counts[allowKey(use)] = (counts[allowKey(use)] ?? 0) + 1;
  const init = argv.indexOf('--init');
  if (init !== -1) {
    const target = resolve(argv[init + 1] ?? '');
    if (existsSync(target)) { console.error(`${target} is there already: --init writes a first list only, --shrink lowers one`); return 2; }
    writeFileSync(target, `${JSON.stringify(Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))), null, 2)}\n`);
    console.log(`${Object.keys(counts).length} entries, ${uses.length} uses, ${files} files read`);
    return 0;
  }
  const shrink = argv.indexOf('--shrink');
  if (shrink === -1) {
    for (const use of uses) console.log(`${use.file}:${use.line}\t${use.where}\t${use.text}`);
    console.log(`${uses.length} uses in ${new Set(uses.map(u => u.file)).size} of ${files} files`);
    return 0;
  }
  const allowFile = resolve(argv[shrink + 1] ?? '');
  if (!existsSync(allowFile)) { console.error(`--shrink needs the allow list to lower: ${allowFile} is not there`); return 2; }
  const allowed = JSON.parse(readFileSync(allowFile, 'utf-8'));
  const lowered = {};
  for (const [key, n] of Object.entries(allowed)) if (counts[key]) lowered[key] = Math.min(n, counts[key]);
  writeFileSync(allowFile, `${JSON.stringify(lowered, null, 2)}\n`);
  const unlisted = Object.keys(counts).filter(key => (counts[key] ?? 0) > (lowered[key] ?? 0));
  console.log(`${Object.keys(allowed).length} entries, ${Object.keys(lowered).length} kept`);
  if (unlisted.length) console.error(`not listed, and never added by --shrink:\n${unlisted.join('\n')}`);
  return unlisted.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
