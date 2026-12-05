/**
 * electron-builder's afterPack hook (package.json build.afterPack, loaded by a dynamic import): writes the third-party list
 * (scripts/third-party/licences.mjs) into the packed app's resources folder, licenses/third-party.txt, before the app
 * is signed. It runs where what was packed can be read: the main process's packages are the ones app.asar holds.
 *
 * - The renderer: the graph scripts/build-renderer.mjs wrote with the export (build/third-party/renderer-graph.jsonl),
 *   checked against the chunks out/ ships. A pack of an export built without it is refused.
 * - The MCP servers: each mcp-* bundle's esbuild metafile (dist/meta.json).
 * - The fonts: out/'s stylesheets and woff2 files.
 * - scripts/third-party/reviewed.json: the decisions taken on copyleft or unknown licences.
 * A refusal throws, and electron-builder stops the pack with its message.
 */
import fs from 'node:fs';
import path from 'node:path';
import asar from '@electron/asar';
import * as tp from './licences.mjs';

const RENDERER_GRAPH = path.join('build', 'third-party', 'renderer-graph.jsonl');

/** Every file app.asar (or an unpacked app folder) holds, as paths from its root. */
function packedFiles(resources) {
  const asarFile = path.join(resources, 'app.asar');
  if (fs.existsSync(asarFile)) return asar.listPackage(asarFile, { isPack: false });
  const app = path.join(resources, 'app');
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  return walk(app).map(f => `/${path.relative(app, f).split(path.sep).join('/')}`);
}

/** Whether a folder of the repository is an MCP server Tars bundles: an mcp-* folder whose package has a build. */
export function isBundledMcp(dir) {
  const file = path.join(dir, 'package.json');
  return /^mcp-/.test(path.basename(dir)) && fs.existsSync(file) && !!JSON.parse(fs.readFileSync(file, 'utf8')).scripts?.build;
}

export default async function afterPack(context) {
  const root = context.packager.projectDir;
  const target = tp.listPath({ appOutDir: context.appOutDir, electronPlatformName: context.electronPlatformName, productFilename: context.packager.appInfo.productFilename });
  const resources = path.dirname(path.dirname(target));

  const graphFile = path.join(root, RENDERER_GRAPH);
  if (!fs.existsSync(graphFile)) throw new tp.ThirdPartyRefused(`${RENDERER_GRAPH} is not there: the renderer was not built with its module graph (npm run build:renderer)`);
  const chunks = path.join(root, 'out', '_next', 'static', 'chunks');
  const shipped = fs.existsSync(chunks) ? fs.readdirSync(chunks).filter(f => f.endsWith('.js')).sort() : [];

  const parts = [
    { label: 'the renderer', dirs: tp.packagesFromGraph(fs.readFileSync(graphFile, 'utf8'), shipped) },
    { label: 'the main process', dirs: tp.packagesFromAsar(packedFiles(resources)) },
  ];
  for (const mcp of fs.readdirSync(root).filter(d => isBundledMcp(path.join(root, d))).sort()) {
    const meta = path.join(root, mcp, tp.MCP_METAFILE);
    if (!fs.existsSync(meta)) throw new tp.ThirdPartyRefused(`${mcp}/${tp.MCP_METAFILE} is not there: ${mcp} was not built by its build script`);
    parts.push({ label: mcp, dirs: tp.packagesFromMetafile(JSON.parse(fs.readFileSync(meta, 'utf8')), mcp) });
  }
  const reviewed = JSON.parse(fs.readFileSync(new URL('./reviewed.json', import.meta.url), 'utf8')).reviewed;
  const text = tp.thirdPartyList({ root, parts, fonts: tp.fontsFromExport(path.join(root, 'out')), reviewed, licencesDir: path.join(root, 'licenses') });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  console.log(`  • third-party list written: ${path.relative(context.appOutDir, target)} (${tp.sectionTitles(text).length} sections)`);
}
