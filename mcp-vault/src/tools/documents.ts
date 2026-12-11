import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registerTools, text, tool } from "../../../mcp-shared/src/tools.js";
import { apiRequest } from "../utils/api.js";
import { callerName, getCallerIdentity } from "../../../mcp-shared/src/tars-api.js";

interface VaultDocument {
  id: string;
  title: string;
  content: string;
  folder_id: string | null;
  author: string;
  agent_id: string | null;
  tags: string;
  created_at: string;
  updated_at: string;
}

interface VaultFolder {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
}

/** The fewest characters of a folder's id taken for the whole: the 8 vault_list_folders prints. */
const SHORT_ID_LENGTH = 8;

/** Two names alike, case and surrounding spaces aside. */
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A folder's path from the top, its parents' names joined by "/"; a loop in the parents (a database edited by hand) ends it. */
function pathOf(folder: VaultFolder, byId: Map<string, VaultFolder>): string {
  const names: string[] = [];
  const seen = new Set<string>();
  for (let at: VaultFolder | undefined = folder; at && !seen.has(at.id); at = at.parent_id ? byId.get(at.parent_id) : undefined) {
    seen.add(at.id);
    names.unshift(at.name);
  }
  return names.join("/");
}

/**
 * The folder vault_create_document files into, from what it is given:
 * - a folder's id, whole or the 8 characters vault_list_folders prints;
 * - a path from the top ("Beta/Audits"), each folder found by name under the one above, the last made there when
 *   missing; a folder above the last that is not there is refused;
 * - a bare name, which stands for a top folder: the one folder of that name when it is at the top, a new top folder
 *   when no folder has it.
 * A bare name several folders carry, or one only a folder below the top carries, is refused with each candidate's
 * path and id rather than filed into one of them: it once put a project's document in another project's folder.
 */
async function resolveFolder(given: string): Promise<{ id: string; path: string }> {
  const { folders } = await apiRequest("GET", "/api/vault/folders") as { folders: VaultFolder[] };
  const byId = new Map(folders.map(f => [f.id, f]));
  const listed = (candidates: VaultFolder[]) => candidates.map(f => `"${pathOf(f, byId)}" (id ${f.id})`).join(", ");
  const found = (f: VaultFolder) => ({ id: f.id, path: pathOf(f, byId) });
  const make = async (name: string, parent: VaultFolder | null) => {
    const created = await apiRequest("POST", "/api/vault/folders", { name, ...(parent ? { parent_id: parent.id } : {}) }) as { folder: VaultFolder };
    return { id: created.folder.id, path: parent ? `${pathOf(parent, byId)}/${name}` : name };
  };
  const wanted = given.trim();
  const names = wanted.split("/").map(s => s.trim()).filter(Boolean);
  if (names.length === 0) throw new Error("name the folder: its path from the top (as \"Project/Reports\"), its id, or a top folder's name");

  const whole = byId.get(wanted);
  if (whole) return found(whole);

  if (wanted.includes("/")) {
    let parent: VaultFolder | null = null;
    for (let i = 0; i < names.length; i++) {
      const at = names.slice(0, i + 1).join("/");
      const here = folders.filter(f => (f.parent_id ?? null) === (parent?.id ?? null) && same(f.name, names[i]));
      if (here.length > 1) throw new Error(`${here.length} folders are "${at}": ${listed(here)}. Name the one you mean by its id.`);
      if (here.length === 0) {
        if (i === names.length - 1) return make(names[i], parent);
        const tops = folders.filter(f => !f.parent_id).map(f => f.name).join(", ") || "none";
        throw new Error(`There is no folder "${at}" in the Vault, and every folder of a path but the last must exist. The top folders: ${tops}.`);
      }
      parent = here[0];
    }
    return found(parent!);
  }

  const named = folders.filter(f => same(f.name, wanted));
  if (named.length === 1 && !named[0].parent_id) return found(named[0]);
  if (named.length > 0) {
    const nested = named.find(f => f.parent_id) ?? named[0];
    throw new Error(`"${wanted}" is ${named.length > 1 ? `the name of ${named.length} folders` : "not a top folder"}: ${listed(named)}. A bare name stands for a top folder: name the folder by its path from the top, as "${pathOf(nested, byId)}", or by its id.`);
  }
  if (wanted.length >= SHORT_ID_LENGTH) {
    const byPrefix = folders.filter(f => f.id.startsWith(wanted));
    if (byPrefix.length === 1) return found(byPrefix[0]);
    if (byPrefix.length > 1) throw new Error(`${byPrefix.length} folders have an id starting "${wanted}": ${listed(byPrefix)}. Give more of the id.`);
  }
  return make(wanted, null);
}

export function registerDocumentTools(server: McpServer): void {
  registerTools(server, [
    tool({
      name: "vault_create_document",
      description: "Create a new document in the Vault. Use this to write reports, analyses, research findings, or any structured knowledge. You MUST name its folder: by its path from the top ('Project/Audits'), by its id (from vault_list_folders), or, for a top folder, by its name alone. A path's last folder, or a top folder no folder is named after yet, is created. A bare name several folders carry, or one only a folder below the top carries, is refused with the candidates: give a path or an id.",
      schema: {
        title: z.string().describe("Document title"),
        content: z.string().describe("Document content (supports Markdown)"),
        folder: z.string().describe("The folder: its path from the top (e.g. 'Project/Audits', 'Project/Weekly Reports'), its id (whole, or the 8 characters vault_list_folders prints), or a top folder's name (e.g. 'Competitor Analysis'). A path's last folder is created under the one above when missing; a name no folder has becomes a new top folder."),
        tags: z.array(z.string()).optional().describe("Tags for categorization (e.g. ['report', 'weekly', 'competitor'])"),
      },
      failure: "creating document",
      async run({ title, content, folder, tags }) {
        // The caller's, from its shared call or its environment (tars-api.ts).
        const author = callerName() || "agent";
        const agent_id = getCallerIdentity().agentId || undefined;

        // The folder it names, found or made; a name it would have to guess is refused (resolveFolder).
        const target = await resolveFolder(folder);

        const result = await apiRequest("POST", "/api/vault/documents", {
          title,
          content,
          folder_id: target.id,
          author,
          agent_id,
          tags,
        }) as { success: boolean; document: VaultDocument };

        return text(`Document created successfully!\nID: ${result.document.id}\nTitle: ${result.document.title}\nFolder: ${target.path}\nTags: ${tags?.join(", ") || "None"}`);
      },
    }),

    tool({
      name: "vault_update_document",
      description: "Update an existing document in the Vault.",
      schema: {
        document_id: z.string().describe("The document ID to update: the whole id, or the 8 characters vault_list_documents and vault_search print"),
        title: z.string().optional().describe("New title"),
        content: z.string().optional().describe("New content (replaces entire content)"),
        tags: z.array(z.string()).optional().describe("New tags (replaces existing tags)"),
        folder_id: z.string().optional().describe("Move to a different folder: its ID, whole or the 8 characters vault_list_folders prints"),
      },
      failure: "updating document",
      async run({ document_id, title, content, tags, folder_id }) {
        const body: Record<string, unknown> = {};
        if (title !== undefined) body.title = title;
        if (content !== undefined) body.content = content;
        if (tags !== undefined) body.tags = tags;
        if (folder_id !== undefined) body.folder_id = folder_id;

        const result = await apiRequest("PUT", `/api/vault/documents/${document_id}`, body) as { success: boolean; document: VaultDocument };

        return text(`Document updated successfully!\nID: ${result.document.id}\nTitle: ${result.document.title}`);
      },
    }),

    tool({
      name: "vault_get_document",
      description: "Read a document from the Vault.",
      schema: {
        document_id: z.string().describe("The document ID to read: the whole id, or the 8 characters vault_list_documents and vault_search print"),
      },
      failure: "reading document",
      async run({ document_id }) {
        const result = await apiRequest("GET", `/api/vault/documents/${document_id}`) as {
          document: VaultDocument;
          attachments: Array<{ id: string; filename: string; mimetype: string; size: number }>;
        };

        const doc = result.document;
        const tags = JSON.parse(doc.tags || "[]");
        const attachmentList = result.attachments.length > 0
          ? `\nAttachments:\n${result.attachments.map(a => `  - ${a.filename} (${a.mimetype}, ${a.size} bytes)`).join("\n")}`
          : "";

        return text(`Title: ${doc.title}\nID: ${doc.id}\nAuthor: ${doc.author}\nFolder: ${doc.folder_id || "Root"}\nTags: ${tags.join(", ") || "None"}\nCreated: ${doc.created_at}\nUpdated: ${doc.updated_at}${attachmentList}\n\n---\n\n${doc.content}`);
      },
    }),

    tool({
      name: "vault_list_documents",
      description: "List documents in the Vault. Optionally filter by folder or tags.",
      schema: {
        folder_id: z.string().optional().describe("Filter by folder ID: whole, or the 8 characters vault_list_folders prints"),
        tags: z.array(z.string()).optional().describe("Filter by tags (matches any)"),
      },
      failure: "listing documents",
      async run({ folder_id, tags }) {
        let path = "/api/vault/documents";
        const params: string[] = [];
        if (folder_id) params.push(`folder_id=${encodeURIComponent(folder_id)}`);
        if (tags && tags.length > 0) params.push(`tags=${encodeURIComponent(tags.join(","))}`);
        if (params.length > 0) path += `?${params.join("&")}`;

        const result = await apiRequest("GET", path) as { documents: VaultDocument[] };

        if (result.documents.length === 0) {
          return text("No documents found.");
        }

        const summary = result.documents.map(d => {
          const docTags = JSON.parse(d.tags || "[]");
          return `- [${d.id.slice(0, 8)}] ${d.title} (by ${d.author}, ${d.updated_at.slice(0, 10)}${docTags.length > 0 ? `, tags: ${docTags.join(", ")}` : ""})`;
        }).join("\n");

        return text(`Found ${result.documents.length} document(s):\n${summary}`);
      },
    }),

    tool({
      name: "vault_delete_document",
      description: "Delete a document from the Vault.",
      schema: {
        document_id: z.string().describe("The document ID to delete: the whole id, or the 8 characters vault_list_documents and vault_search print"),
      },
      failure: "deleting document",
      async run({ document_id }) {
        await apiRequest("DELETE", `/api/vault/documents/${document_id}`);
        return text(`Document ${document_id} deleted successfully.`);
      },
    }),

    tool({
      name: "vault_attach_file",
      description: "Attach a file to a Vault document.",
      schema: {
        document_id: z.string().describe("The document ID to attach the file to: the whole id, or the 8 characters vault_list_documents and vault_search print"),
        file_path: z.string().describe("Absolute path to the file to attach"),
      },
      failure: "attaching file",
      async run({ document_id, file_path }) {
        const result = await apiRequest("POST", `/api/vault/documents/${document_id}/attach`, {
          file_path,
        }) as { success: boolean; attachment: { id: string; filename: string; mimetype: string; size: number } };

        return text(`File attached successfully!\nAttachment ID: ${result.attachment.id}\nFilename: ${result.attachment.filename}\nType: ${result.attachment.mimetype}\nSize: ${result.attachment.size} bytes`);
      },
    }),
  ]);
}
