/**
 * The IPC contract a window is built against (BAC-682, the Audit's B3): computed, never written by hand. The SHA-256 of
 * the sorted, distinct channel names the preload uses with ipcRenderer (invoke, send, sendSync, on, once). A channel
 * added or removed changes it; a comment, an order or a repeat does not. A pack names the contract it was built
 * against, and the main process refuses a pack of another one: a new window never calls a bridge that is not there.
 */
import crypto from 'node:crypto';

const CHANNEL = /ipcRenderer\s*\.\s*(?:invoke|send|sendSync|on|once)\s*\(\s*(['"`])([^'"`$\\]+)\1/g;

export function ipcContract(preloadSource: string): string {
  const withoutComments = preloadSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const channels = [...new Set([...withoutComments.matchAll(CHANNEL)].map(m => m[2]))].sort();
  return crypto.createHash('sha256').update(channels.join('\n'), 'utf8').digest('hex');
}
