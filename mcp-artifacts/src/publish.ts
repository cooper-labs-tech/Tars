import { createHash } from "crypto";
import type { LocalFile } from "./files.js";

/**
 * How a version goes to Tars (the routes of electron/services/api-routes/artifacts-routes.ts): an upload is opened,
 * each file is sent in parts of at most 2.5 MB (the local API caps a body at 4 MB, and base64 adds a third), then a
 * manifest of each file's size and sha256 is committed on a base version. Tars checks the manifest against what it
 * received. A refusal stops the publish where it stands, with Tars's own words: nothing is committed after it, and
 * the upload expires on its own.
 */

export type ArtifactsApi = (endpoint: string, method: "GET" | "POST", body?: Record<string, unknown>) => Promise<Record<string, unknown>>;

const PART_BYTES = Math.round(2.5 * 1024 * 1024);

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

async function send(api: ArtifactsApi, uploadId: string, files: LocalFile[]): Promise<void> {
  for (const file of files) {
    // An empty file is one empty part: Tars must have received it to commit it.
    let offset = 0;
    do {
      const part = file.data.subarray(offset, offset + PART_BYTES);
      await api(`/api/artifacts/uploads/${uploadId}/files`, "POST", { path: file.path, offset, data: part.toString("base64") });
      offset += part.length;
    } while (offset < file.data.length);
  }
}

async function commit(api: ArtifactsApi, uploadId: string, baseVersion: number, files: LocalFile[], entry?: string, message?: string) {
  const answer = await api(`/api/artifacts/uploads/${uploadId}/commit`, "POST", {
    baseVersion,
    files: files.map(f => ({ path: f.path, size: f.data.length, sha256: sha256(f.data) })),
    ...(entry ? { entry } : {}),
    ...(message ? { message } : {}),
  });
  return { artifactId: answer.artifactId as string, version: answer.version as number };
}

export async function publishArtifact(api: ArtifactsApi, what: { kind: string; title: string; files: LocalFile[]; entry?: string; message?: string }) {
  const opened = await api("/api/artifacts", "POST", { kind: what.kind, title: what.title });
  await send(api, String(opened.uploadId), what.files);
  return commit(api, String(opened.uploadId), 0, what.files, what.entry, what.message);
}

export async function updateArtifact(api: ArtifactsApi, what: { id: string; baseVersion: number; files: LocalFile[]; entry?: string; message?: string }) {
  const opened = await api(`/api/artifacts/${what.id}/uploads`, "POST");
  await send(api, String(opened.uploadId), what.files);
  return commit(api, String(opened.uploadId), what.baseVersion, what.files, what.entry, what.message);
}
