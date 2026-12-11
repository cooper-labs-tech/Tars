import { describe, it, expect } from 'vitest';
import * as net from 'net';
import * as path from 'path';

/**
 * Who holds Tars's port when Tars cannot bind it (services/port-holder.ts): the window names that process, by its
 * pid and its name, so the owner can quit it and press Retry (the Audit's sign-off of the design review's chapter 1,
 * "the local API port is held": on a Mac with several users, the holder can be another user's process).
 *
 * How it can fail, written before the code:
 * H1. macOS `netstat -anv -p tcp`: the LISTEN row of the port is missed, or a row of another port that ends with the
 *     same digits (131415 against 31415), or an ESTABLISHED row, or a row whose foreign address has the port, is
 *     taken; `process:pid` read wrong when the name itself holds a colon.
 * H2. `lsof -Fpcu` (macOS's fallback, where netstat names nobody): its p, c and u fields read wrong, or a later
 *     process's fields mixed into the first's.
 * H3. Linux `/proc/net/tcp` and `tcp6`: the port's hex taken from the remote column, a row that is not LISTEN (0A)
 *     taken, the uid or the inode read from the wrong column.
 * H4. Linux: the pid found by an inode that is only a prefix of another (socket:[1234] against socket:[12345]).
 * H5. Linux: a uid named from /etc/passwd wrong, or a line with a shorter uid prefix taken.
 * H6. Windows `netstat -ano -p TCP`: a row where the port is the foreign one taken, the IPv6 `[::]:port` row missed,
 *     a non-LISTENING row taken; the pid read from the wrong column.
 * H7. Windows `tasklist /FO CSV /NH`: the image name read with its quotes, or "INFO: No tasks" read as a name.
 * H8. The sentence: says "another Tars" for a process that is not one, drops the pid or the name when known,
 *     invents either when unknown, or does not say that no agent starts or resumes, or how to get out (quit it,
 *     restart Tars; the window's banner adds Retry, electronAPI.localApi.retry).
 * H9. The lookup throws, or never ends, when a tool is missing or fails: it must answer null.
 * H10. For real, on this system: a socket this process holds is named with this process's pid.
 */

import {
  parseMacNetstat, parseLsofListen, parseProcNetTcp, pidOfSocketInode, userOfUid, parseWindowsNetstat,
  parseTasklistName, holderSentence, findPortHolder,
} from '../../../electron/services/port-holder';

const MAC_NETSTAT = [
  'Active Internet connections (including servers)',
  'Proto Recv-Q Send-Q  Local Address                                 Foreign Address                               (state)          rxbytes      txbytes  rhiwat  shiwat          process:pid    state  options',
  'tcp4       0      0  127.0.0.1.31415        127.0.0.1.50001        ESTABLISHED            0            0  131072  131072        curl:555  00100 00000106',
  'tcp4       0      0  127.0.0.1.50002        127.0.0.1.31415        ESTABLISHED            0            0  131072  131072        curl:556  00100 00000106',
  'tcp4       0      0  127.0.0.1.131415       *.*                    LISTEN                 0            0  131072  131072        other:777  00100 00000106',
  'tcp4       0      0  127.0.0.1.31415        *.*                    LISTEN                 0            0  131072  131072  my:odd:name:91899  00100 00000106',
].join('\n');

describe('H1. macOS netstat', () => {
  it('takes the LISTEN row of the port only, and the pid after the last colon', () => {
    expect(parseMacNetstat(MAC_NETSTAT, 31415)).toEqual({ pid: 91899, name: 'my:odd:name', user: null });
  });
  it('a wildcard listener (*.31415) counts', () => {
    const row = 'tcp46      0      0  *.31415                *.*                    LISTEN                 0            0  131072  131072        squat:42  00100 00000106';
    expect(parseMacNetstat(row, 31415)).toEqual({ pid: 42, name: 'squat', user: null });
  });
  it('nothing listening on the port: null', () => {
    expect(parseMacNetstat(MAC_NETSTAT, 31416)).toBeNull();
  });
});

describe('H2. lsof -Fpcu', () => {
  it('reads the first process set whole, never the next one', () => {
    expect(parseLsofListen('p91899\ncnode\nu501\nf12\np2\ncother\nu0\nf3\n')).toEqual({ pid: 91899, name: 'node', user: '501' });
  });
  it('empty output: null', () => {
    expect(parseLsofListen('')).toBeNull();
  });
});

// /proc/net/tcp: sl local_address rem_address st tx:rx tr:tm retrnsmt uid timeout inode
const PROC_TCP = [
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
  '   0: 0100007F:C350 0100007F:7AB7 01 00000000:00000000 00:00000000 00000000  1000        0 111 1 0000000000000000 20 4 30 10 -1',
  '   1: 0100007F:7AB7 0100007F:C351 01 00000000:00000000 00:00000000 00000000  1001        0 222 1 0000000000000000 20 4 30 10 -1',
  '   2: 0100007F:7AB7 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1002        0 12345 1 0000000000000000 100 0 0 10 0',
].join('\n');

describe('H3. Linux /proc/net/tcp', () => {
  it('takes the local port in LISTEN (0A), with its uid and inode', () => {
    expect(parseProcNetTcp(PROC_TCP, 31415)).toEqual({ uid: 1002, inode: 12345 });
  });
  it('a port only on the remote side, or not listening: null', () => {
    expect(parseProcNetTcp(PROC_TCP.split('\n').slice(0, 3).join('\n'), 31415)).toBeNull();
  });
  it('reads tcp6 rows too', () => {
    const v6 = '   0: 00000000000000000000000001000000:7AB7 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 999 1';
    expect(parseProcNetTcp(v6, 31415)).toEqual({ uid: 0, inode: 999 });
  });
});

describe('H4. Linux: the pid by the socket inode', () => {
  it('the exact inode, never a prefix of a longer one', () => {
    const fds = new Map<number, string[]>([[10, ['socket:[123456]']], [20, ['pipe:[1]', 'socket:[12345]']]]);
    expect(pidOfSocketInode(12345, fds)).toBe(20);
    expect(pidOfSocketInode(1234, fds)).toBeNull();
  });
});

describe('H5. Linux: the user of a uid', () => {
  it('the exact uid in /etc/passwd', () => {
    const passwd = 'root:x:0:0:root:/root:/bin/bash\nalice:x:1000:1000::/home/alice:/bin/bash\nbob:x:10002:10002::/home/bob:/bin/sh\n';
    expect(userOfUid(1000, passwd)).toBe('alice');
    expect(userOfUid(10002, passwd)).toBe('bob');
    expect(userOfUid(1002, passwd)).toBeNull();
  });
});

const WIN_NETSTAT = [
  '',
  'Active Connections',
  '',
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    127.0.0.1:50001        127.0.0.1:31415        ESTABLISHED     700',
  '  TCP    127.0.0.1:31415        127.0.0.1:50001        ESTABLISHED     701',
  '  TCP    127.0.0.1:131415       0.0.0.0:0              LISTENING       702',
  '  TCP    [::]:31415             [::]:0                 LISTENING       4242',
].join('\r\n');

describe('H6. Windows netstat -ano', () => {
  it('the LISTENING row with the port on the local side, IPv6 included', () => {
    expect(parseWindowsNetstat(WIN_NETSTAT, 31415)).toBe(4242);
  });
  it('none: null', () => {
    expect(parseWindowsNetstat(WIN_NETSTAT, 31416)).toBeNull();
  });
});

describe('H7. Windows tasklist', () => {
  it('the image name without its quotes', () => {
    expect(parseTasklistName('"node.exe","4242","Console","1","52,000 K"\r\n')).toBe('node.exe');
  });
  it('no task: null', () => {
    expect(parseTasklistName('INFO: No tasks are running which match the specified criteria.\r\n')).toBeNull();
  });
});

describe('H8. the sentence', () => {
  it('names the process and its pid, says no agent starts or resumes, and how to get out', () => {
    const s = holderSentence({ pid: 4242, name: 'node', user: null }, 31415);
    expect(s).toContain('31415');
    expect(s).toContain('node (pid 4242)');
    expect(s).toMatch(/no agent starts or resumes/);
    expect(s).toMatch(/Quit it/);
    expect(s).toMatch(/restart Tars/);
    expect(s).not.toMatch(/another Tars/i);
  });
  it('a user known and no pid (another user\'s process on Linux): says the user, invents no pid', () => {
    const s = holderSentence({ pid: null, name: null, user: 'bob' }, 31415);
    expect(s).toContain('a process of the user bob');
    expect(s).not.toMatch(/pid/);
  });
  it('nothing known: says so, invents nothing', () => {
    const s = holderSentence(null, 31415);
    expect(s).toMatch(/another process/);
    expect(s).not.toMatch(/pid|node/);
  });
  it('a Tars holding it is named as one', () => {
    expect(holderSentence({ pid: 7, name: 'Tars', user: null }, 31415)).toContain('another Tars (pid 7)');
  });
});

describe('H9. a missing or failing tool', () => {
  it('answers null, never throws', async () => {
    const failing = async () => { throw new Error('ENOENT'); };
    await expect(findPortHolder(31415, { platform: 'darwin', run: failing, read: failing })).resolves.toBeNull();
    await expect(findPortHolder(31415, { platform: 'linux', run: failing, read: failing, listFds: async () => new Map() })).resolves.toBeNull();
    await expect(findPortHolder(31415, { platform: 'win32', run: failing, read: failing })).resolves.toBeNull();
  });
});

describe('H10. for real, on this system', () => {
  it('a socket this process holds is named with this pid', async () => {
    const server = net.createServer();
    const port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)));
    try {
      const holder = await findPortHolder(port);
      expect(holder?.pid).toBe(process.pid);
      if (process.platform !== 'linux') expect(holder?.name ?? '').toMatch(new RegExp(path.basename(process.execPath, '.exe').slice(0, 4), 'i'));
    } finally {
      server.close();
    }
  }, 20_000);
});
