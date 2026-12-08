import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/**
 * What the server reads of what the agent names (§2.2 of the artifacts plan): one file, a folder, or a text given
 * as is. The server reads it itself, so a folder goes to Tars without base64 in the model's context.
 *
 * The server may be shared by every agent (mcp-shared), so it never reads a relative path: against its own folder,
 * not the agent's, it would name another file. It follows no symbolic link (one can lead anywhere on the disk), and
 * reads nothing of ~/.tars-private, which agents are never handed (an artifact is read by every agent of its
 * project). Neither is a wall against an agent with a shell, which reads those files itself (SECURITY.md §1): it
 * keeps a mistake from publishing them.
 *
 * A folder's dot entries (.git, .DS_Store) are left out. A folder past a version's limits (500 files, 25 MB) is
 * refused here, before a part is sent.
 */

export interface LocalFile {
  path: string;
  data: Buffer;
}

const MAX_FILES = 500;
const MAX_BYTES = 25 * 1024 * 1024;

function isUnderOrSame(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function gatherFiles(
  input: { path?: string; content?: string; contentName?: string },
  options: { home?: string } = {},
): LocalFile[] {
  const hasPath = typeof input.path === "string" && input.path !== "";
  const hasContent = typeof input.content === "string";
  if (hasPath === hasContent) throw new Error("Give either path (a file or a folder) or content (one text file), not both.");
  if (hasContent) return [{ path: input.contentName || "index.html", data: Buffer.from(input.content!, "utf8") }];

  const given = input.path!;
  if (!path.isAbsolute(given)) throw new Error(`${given} is not an absolute path: name the file or the folder from the root.`);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(given);
  } catch {
    throw new Error(`${given} does not exist.`);
  }
  if (stat.isSymbolicLink()) throw new Error(`${given} is a symbolic link: name the file or the folder it leads to.`);

  const privateDir = path.join(options.home ?? os.homedir(), ".tars-private");
  const real = fs.realpathSync(given);
  const realPrivate = fs.existsSync(privateDir) ? fs.realpathSync(privateDir) : privateDir;
  if (isUnderOrSame(real, realPrivate) || isUnderOrSame(realPrivate, real)) {
    throw new Error(`${given} is or holds ~/.tars-private, which agents are never handed: publish a folder of its own.`);
  }

  if (stat.isFile()) return [{ path: path.basename(given), data: fs.readFileSync(given) }];
  if (!stat.isDirectory()) throw new Error(`${given} is neither a file nor a folder.`);

  const found: Array<{ rel: string; full: string; size: number }> = [];
  let bytes = 0;
  const walk = (dir: string, rel: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error(`${full} is a symbolic link: the folder is not published (a link can lead anywhere).`);
      if (entry.isDirectory()) { walk(full, relPath); continue; }
      if (!entry.isFile()) continue;
      const size = fs.statSync(full).size;
      found.push({ rel: relPath, full, size });
      bytes += size;
      if (found.length > MAX_FILES) throw new Error(`${given} holds more than ${MAX_FILES} files, a version's limit.`);
      if (bytes > MAX_BYTES) throw new Error(`${given} holds more than 25 MB, a version's limit.`);
    }
  };
  walk(given, "");
  if (found.length === 0) throw new Error(`${given} holds no file to publish.`);
  return found.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)).map(f => ({ path: f.rel, data: fs.readFileSync(f.full) }));
}
