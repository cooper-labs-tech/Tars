import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registerTools, text, tool } from "../../../mcp-shared/src/tools.js";
import { apiRequest } from "../utils/api.js";

interface VaultFolder {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
}

/** What Tars reports a folder's deletion did (services/vault-folder-delete.ts). */
interface Deletion {
  folders?: number;
  documentsDeleted?: number;
  documentsMoved?: number;
}

const counted = (n: number, one: string): string => (n === 0 ? `no ${one}` : `${n} ${one}${n === 1 ? "" : "s"}`);

/** The deletion as Tars reports it; nothing about the folder's contents when Tars does not say (a Tars older than this server). */
function deletionSaid(folderId: string, recursive: boolean, done: Deletion): string {
  if (typeof done.folders !== "number") return `Folder ${folderId} deleted.`;
  const said = `Folder ${folderId} deleted, with ${counted(done.folders - 1, "folder")} under it`;
  const holder = done.folders > 1 ? "they" : "it";
  if (recursive) {
    const deleted = done.documentsDeleted ?? 0;
    return deleted === 0 ? `${said}; ${holder} held no document.` : `${said}, and the ${counted(deleted, "document")} ${holder} held, with their attachments.`;
  }
  const moved = done.documentsMoved ?? 0;
  return moved === 0
    ? `${said}; ${holder} held no document.`
    : `${said}. The ${counted(moved, "document")} ${holder} held ${moved === 1 ? "was" : "were"} moved to the root; recursive: true deletes them instead.`;
}

export function registerFolderTools(server: McpServer): void {
  registerTools(server, [
    tool({
      name: "vault_create_folder",
      description: "Create a folder in the Vault for organizing documents.",
      schema: {
        name: z.string().describe("Folder name"),
        parent_id: z.string().optional().describe("Parent folder ID for nesting: whole, or the 8 characters vault_list_folders prints"),
      },
      failure: "creating folder",
      async run({ name, parent_id }) {
        const result = await apiRequest("POST", "/api/vault/folders", {
          name,
          parent_id,
        }) as { success: boolean; folder: VaultFolder };

        return text(`Folder created successfully!\nID: ${result.folder.id}\nName: ${result.folder.name}\nParent: ${result.folder.parent_id || "Root"}`);
      },
    }),

    tool({
      name: "vault_list_folders",
      description: "List all folders in the Vault.",
      schema: {},
      failure: "listing folders",
      async run() {
        const result = await apiRequest("GET", "/api/vault/folders") as { folders: VaultFolder[] };

        if (result.folders.length === 0) {
          return text("No folders found.");
        }

        // Build tree structure
        const rootFolders = result.folders.filter(f => !f.parent_id);
        const childMap = new Map<string, VaultFolder[]>();
        for (const folder of result.folders) {
          if (folder.parent_id) {
            const children = childMap.get(folder.parent_id) || [];
            children.push(folder);
            childMap.set(folder.parent_id, children);
          }
        }

        function renderTree(folders: VaultFolder[], indent = ""): string {
          return folders.map(f => {
            const children = childMap.get(f.id) || [];
            let line = `${indent}- ${f.name} [${f.id.slice(0, 8)}]`;
            if (children.length > 0) {
              line += "\n" + renderTree(children, indent + "  ");
            }
            return line;
          }).join("\n");
        }

        return text(`Vault folders:\n${renderTree(rootFolders)}`);
      },
    }),

    tool({
      name: "vault_delete_folder",
      description: "Delete a folder from the Vault, and every folder under it. Their documents are moved to the root, or deleted with their attachments when recursive is true. The answer says how many folders and documents.",
      schema: {
        folder_id: z.string().describe("The folder ID to delete: whole, or the 8 characters vault_list_folders prints"),
        recursive: z.boolean().optional().describe("If true, also delete the documents of the folder and of every folder under it, with their attachments; otherwise they are moved to the root"),
      },
      failure: "deleting folder",
      async run({ folder_id, recursive }) {
        let path = `/api/vault/folders/${folder_id}`;
        if (recursive) {
          path += "?recursive=true";
        }
        const done = await apiRequest("DELETE", path) as Deletion;

        return text(deletionSaid(folder_id, recursive === true, done));
      },
    }),
  ]);
}
