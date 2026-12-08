#!/usr/bin/env node
/**
 * MCP server for artifacts (A1 of the artifacts plan): what an agent publishes for the user to see in Tars's window,
 * with every version kept. An artifact belongs to the agent that published it: only it updates it; every agent of
 * its project reads it. Each tool is a call to Tars's local API with this agent's own token (mcp-shared/src/
 * tars-api.ts), which says who publishes; the server keeps nothing between calls, so one process serves every agent
 * when Tars starts it so (shared-host.ts), and a CLI that cannot reach it that way runs its own copy on stdio.
 *
 * This version publishes pages: an HTML file, or a folder with its CSS, JS and images. A page runs in a sandbox
 * with no network: it fetches nothing, not even its own files, and loads no CDN, so bundle what it uses and put
 * its data inline or in a <script src> of its own.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { serveShared, SHARED_TRANSPORT_OPTIONS } from "../../mcp-shared/src/shared-host.js";
import { apiRequest } from "../../mcp-shared/src/tars-api.js";
import { registerTools, text, tool } from "../../mcp-shared/src/tools.js";
import { z } from "zod";
import { gatherFiles } from "./files.js";
import { publishArtifact, updateArtifact, type ArtifactsApi } from "./publish.js";

const api: ArtifactsApi = async (endpoint, method, body) => (await apiRequest(endpoint, method, body)) as Record<string, unknown>;

const PAGE_RULES = "A page is an HTML file, or a folder with its CSS, JS and images (index.html is its entry unless you name one). "
  + "It runs in a sandbox with no network: it fetches nothing, not even its own files, and loads no CDN, so bundle what it uses and put its data inline.";

type Artifact = { id: string; kind: string; title: string; publisherName: string; publisherId: string; head: number; updated: string; sharing: string };
type Version = { version: number; author: string; message: string | null; entry: string; files: number; bytes: number; created: string };

const line = (a: Artifact) => `${a.id}  ${a.kind}  "${a.title}"  by ${a.publisherName} (${a.publisherId})  head v${a.head}  updated ${a.updated}`;

function createServer(): McpServer {
  const server = new McpServer({ name: "tars-artifacts", version: "1.0.0" });
  registerTools(server, [
    tool({
      name: "artifact_publish",
      description: `Publish an artifact the user sees in Tars's window, as version 1. ${PAGE_RULES} Give path (absolute, a file or a folder, read by this server) or content (one text file).`,
      schema: {
        kind: z.enum(["page"]).describe("What it is: page"),
        title: z.string().describe("Its title, at most 200 characters"),
        path: z.string().optional().describe("An absolute path to a file or a folder to publish"),
        content: z.string().optional().describe("The text of a single file to publish, instead of path"),
        content_name: z.string().optional().describe("The name of that file (default index.html)"),
        entry: z.string().optional().describe("The HTML file the page opens on, when it is not index.html"),
        message: z.string().optional().describe("What this version is, in a few words"),
      },
      failure: "publishing the artifact",
      run: async (args) => {
        const files = gatherFiles({ path: args.path, content: args.content, contentName: args.content_name });
        const done = await publishArtifact(api, { kind: args.kind, title: args.title, files, entry: args.entry, message: args.message });
        return text(`Published ${done.artifactId}, version ${done.version} (${files.length} file${files.length === 1 ? "" : "s"}). `
          + `The user sees it in Tars's window. To change it, call artifact_update with base_version ${done.version}.`);
      },
    }),
    tool({
      name: "artifact_update",
      description: `Publish a new version of an artifact you published. The whole version is sent: every file of it, as with artifact_publish. base_version is the head you read (artifact_read): if someone moved it since, the update is refused and says who. ${PAGE_RULES}`,
      schema: {
        id: z.string().describe("The artifact's id (art-...)"),
        base_version: z.number().int().min(1).describe("The version this one follows: the head you read"),
        path: z.string().optional().describe("An absolute path to a file or a folder"),
        content: z.string().optional().describe("The text of a single file, instead of path"),
        content_name: z.string().optional().describe("The name of that file (default index.html)"),
        entry: z.string().optional().describe("The HTML file the page opens on, when it is not index.html"),
        message: z.string().optional().describe("What changed, in a few words"),
      },
      failure: "updating the artifact",
      run: async (args) => {
        const files = gatherFiles({ path: args.path, content: args.content, contentName: args.content_name });
        const done = await updateArtifact(api, { id: args.id, baseVersion: args.base_version, files, entry: args.entry, message: args.message });
        return text(`Published ${done.artifactId}, version ${done.version}. Its next update takes base_version ${done.version}.`);
      },
    }),
    tool({
      name: "artifact_read",
      description: "Read an artifact of your project: its publisher, its head version (pass it as base_version to artifact_update), a version's files, and one file's text when you name it.",
      schema: {
        id: z.string().describe("The artifact's id (art-...)"),
        version: z.number().int().min(1).optional().describe("Which version (default: the head)"),
        file: z.string().optional().describe("A file of that version to read, by its path in the artifact"),
      },
      failure: "reading the artifact",
      run: async (args) => {
        const q = args.version ? `?version=${args.version}` : "";
        const read = await api(`/api/artifacts/${encodeURIComponent(args.id)}${q}`, "GET") as unknown as { artifact: Artifact; version: Version; files: Array<{ path: string; size: number; mime: string }> };
        const lines = [
          line(read.artifact),
          `sharing: ${read.artifact.sharing === "only-you" ? "only the user, in Tars's window" : read.artifact.sharing}`,
          `version ${read.version.version} by the ${read.version.author}${read.version.message ? `: ${read.version.message}` : ""}, entry ${read.version.entry}, ${read.version.bytes} bytes`,
          ...read.files.map(f => `  ${f.path}  ${f.size} bytes  ${f.mime}`),
        ];
        if (args.file) {
          const file = await api(`/api/artifacts/${encodeURIComponent(args.id)}/file?version=${read.version.version}&path=${encodeURIComponent(args.file)}`, "GET") as unknown as { path: string; mime: string; size: number; text?: string; binary?: boolean };
          lines.push("", file.text !== undefined ? `--- ${file.path} ---\n${file.text}` : `${file.path} is binary (${file.mime}, ${file.size} bytes): not shown.`);
        }
        return text(lines.join("\n"));
      },
    }),
    tool({
      name: "artifact_list",
      description: "List artifacts: yours (mine), your project's (project), or those of the chat you run (chat).",
      schema: {
        scope: z.enum(["mine", "project", "chat"]).optional().describe("Whose (default: project)"),
      },
      failure: "listing artifacts",
      run: async (args) => {
        const listed = await api(`/api/artifacts?scope=${args.scope ?? "project"}`, "GET") as unknown as { artifacts: Artifact[] };
        return text(listed.artifacts.length ? listed.artifacts.map(line).join("\n") : "No artifact.");
      },
    }),
    tool({
      name: "artifact_history",
      description: "The versions of an artifact of your project: number, author, message, size, time.",
      schema: {
        id: z.string().describe("The artifact's id (art-...)"),
      },
      failure: "reading the artifact's history",
      run: async (args) => {
        const read = await api(`/api/artifacts/${encodeURIComponent(args.id)}/history`, "GET") as unknown as { artifact: Artifact; versions: Version[] };
        return text([line(read.artifact), ...read.versions.map(v => `  v${v.version}  ${v.created}  by the ${v.author}  ${v.files} files, ${v.bytes} bytes${v.message ? `  ${v.message}` : ""}`)].join("\n"));
      },
    }),
  ]);
  return server;
}

// Shared by every agent when Tars starts it so (shared-host.ts), with a server per call; else this agent's own, on stdio.
async function main() {
  if (await serveShared("tars-artifacts", {
    createServer,
    createTransport: () => new StreamableHTTPServerTransport(SHARED_TRANSPORT_OPTIONS),
  })) return;
  const transport = new StdioServerTransport();
  await createServer().connect(transport);
  console.error("MCP artifacts server running on stdio");
}

main().catch(console.error);
