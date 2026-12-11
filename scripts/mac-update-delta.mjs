#!/usr/bin/env node
/**
 * What a mac update from one build to another downloads, measured: the bytes a local feed serves to
 * electron-updater's own differential downloader, the code MacUpdater runs.
 *
 *   node scripts/mac-update-delta.mjs --from <release dir of the installed version> --to <release dir of the update> [--out <run dir>]
 *
 * Each folder is a build as electron-builder lays it out in release/: latest-mac.yml, the zip and the zip's block map.
 * The feed serves both folders over 127.0.0.1, with single ranges only, as GitHub does (GitHubProvider sets
 * isUseMultipleRangeRequest to false), and counts every byte it sends. The updater is given what MacUpdater gives it
 * after an update made in the app: the installed version's zip as its cached update.zip, and the two block maps at the
 * URLs Provider.getBlockMapFiles derives, the old one by replacing the new version with the old in the zip's URL. The
 * file it assembles is checked against the sha512 of the new latest-mac.yml, by the updater and again here.
 *
 * It writes delta.json (the values measured) into the run directory, prints it, and exits 1 if the update could not
 * be assembled as a difference. Nothing is published and nothing outside the run directory is written.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseLatestMac } from './release.mjs';

const require = createRequire(import.meta.url);

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!/^--(from|to|out)$/.test(argv[i]) || !argv[i + 1]) throw new Error(`usage: --from <dir> --to <dir> [--out <dir>] (at ${argv[i]})`);
    out[argv[i].slice(2)] = resolve(argv[i + 1]);
  }
  if (!out.from || !out.to) throw new Error('usage: --from <dir> --to <dir> [--out <dir>]');
  return out;
}

/** The zip a build's latest-mac.yml names, with its block map. */
function buildIn(dir) {
  const manifest = parseLatestMac(readFileSync(join(dir, 'latest-mac.yml'), 'utf8'));
  const zip = manifest.files.find(f => String(f.url).endsWith('.zip'));
  if (!zip) throw new Error(`${dir}/latest-mac.yml names no zip`);
  const file = join(dir, zip.url);
  if (!existsSync(`${file}.blockmap`)) throw new Error(`${zip.url}.blockmap is not in ${dir}`);
  return { version: manifest.version, name: zip.url, file, sha512: zip.sha512, size: Number(zip.size) };
}

/** A feed of both folders, single range only, counting what it sends per file. */
function feed(dirs) {
  const sent = new Map();
  const requests = [];
  const server = createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname.slice(1));
    const dir = dirs.find(d => !name.includes('/') && existsSync(join(d, name)));
    if (!dir) {
      res.writeHead(404).end();
      return;
    }
    const file = join(dir, name);
    const { size } = statSync(file);
    let start = 0;
    let end = size - 1;
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      if (!m) {
        // A multi-range request, which GitHub's feed is never sent: refused, so a test of it cannot pass by accident.
        res.writeHead(416).end();
        return;
      }
      start = Number(m[1]);
      end = Math.min(Number(m[2]), size - 1);
    }
    const length = end - start + 1;
    requests.push({ name, range: range ?? null, bytes: length });
    sent.set(name, (sent.get(name) ?? 0) + length);
    res.writeHead(range ? 206 : 200, {
      'content-length': length,
      'accept-ranges': 'bytes',
      ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
      'content-type': 'application/octet-stream',
    });
    createReadStream(file, { start, end }).pipe(res);
  });
  return new Promise(done => server.listen(0, '127.0.0.1', () => done({ server, sent, requests, port: server.address().port })));
}

function sha512Of(file) {
  return new Promise((done, fail) => {
    const hash = createHash('sha512');
    createReadStream(file).on('error', fail).on('data', c => hash.update(c)).on('end', () => done(hash.digest('base64')));
  });
}

export async function measure({ from, to, out }) {
  const old = buildIn(from);
  const next = buildIn(to);
  const run = out ?? mkdtempSync(join(tmpdir(), 'tars-mac-update-delta-'));
  mkdirSync(run, { recursive: true });

  const { NodeHttpExecutor } = require('builder-util/out/nodeHttpExecutor');
  const { CancellationToken } = require('builder-util-runtime');
  const { GenericDifferentialDownloader } = require('electron-updater/out/differentialDownloader/GenericDifferentialDownloader');
  const { Provider } = require('electron-updater/out/providers/Provider');

  const { server, sent, requests, port } = await feed([to, from]);
  const log = [];
  const logger = {
    info: m => log.push(`info ${m}`), warn: m => log.push(`warn ${m}`), error: m => log.push(`error ${m}`),
  };
  const zipUrl = new URL(`http://127.0.0.1:${port}/${encodeURIComponent(next.name)}`);
  const executor = new NodeHttpExecutor();
  const result = {
    from: { version: old.version, zip: old.name, size: statSync(old.file).size },
    to: { version: next.version, zip: next.name, size: next.size },
  };
  try {
    // The URLs MacUpdater asks for, from electron-updater's own Provider.
    const [oldMapUrl, newMapUrl] = Provider.prototype.getBlockMapFiles.call({}, zipUrl, old.version, next.version, null);
    const map = async url => JSON.parse(gunzipSync(await executor.downloadToBuffer(url, { headers: {}, cancellationToken: new CancellationToken() })).toString());
    const newMap = await map(newMapUrl);
    const oldMap = await map(oldMapUrl);
    const assembled = join(run, `assembled-${next.name}`);
    const started = Date.now();
    await new GenericDifferentialDownloader({ url: next.name, sha512: next.sha512, size: next.size }, executor, {
      newUrl: zipUrl,
      oldFile: old.file,
      logger,
      newFile: assembled,
      isUseMultipleRangeRequest: false,
      requestHeaders: {},
      cancellationToken: new CancellationToken(),
    }).download(oldMap, newMap);
    const zipBytes = sent.get(next.name) ?? 0;
    const mapBytes = (sent.get(`${next.name}.blockmap`) ?? 0) + (sent.get(`${old.name}.blockmap`) ?? 0);
    Object.assign(result, {
      differential: true,
      downloaded: { zipRanges: zipBytes, blockMaps: mapBytes, total: zipBytes + mapBytes },
      ratioOfFullZip: Number(((zipBytes + mapBytes) / next.size).toFixed(4)),
      zipRequests: requests.filter(r => r.name === next.name).length,
      seconds: (Date.now() - started) / 1000,
      sha512Matches: (await sha512Of(assembled)) === next.sha512,
    });
  } catch (err) {
    Object.assign(result, { differential: false, error: String(err?.message ?? err).split('\n')[0] });
  } finally {
    server.close();
  }
  result.updaterLog = log;
  writeFileSync(join(run, 'delta.json'), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(join(run, 'requests.json'), `${JSON.stringify(requests, null, 2)}\n`);
  return { run, result };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  measure(args(process.argv.slice(2))).then(({ run, result }) => {
    console.log(JSON.stringify(result, null, 2));
    console.log(`run directory: ${run} (${basename(run)})`);
    process.exit(result.differential && result.sha512Matches ? 0 : 1);
  }, err => {
    console.error(`mac-update-delta: ${err.message}`);
    process.exit(2);
  });
}
