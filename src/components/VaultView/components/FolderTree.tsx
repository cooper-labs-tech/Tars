'use client';

import { useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Folder,
  FolderPlus,
  ChevronRight,
  ChevronDown,
  Trash2,
  FileText,
  Plus,
} from 'lucide-react';
import { Field, Label, PlainInput } from '@/components/ui';
import type { VaultFolderElectron, VaultDocumentElectron } from '@/types/electron';

function parseTags(tagsStr: string): string[] {
  try { return JSON.parse(tagsStr || '[]'); } catch { return []; }
}

function DocTags({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <span className="relative flex items-center gap-0.5 shrink-0 group/tags">
      <span className="px-1 text-[9px] rounded bg-secondary text-muted-foreground">
        {tags[0]}
      </span>
      {tags.length > 1 && (
        <span className="text-[9px] text-muted-foreground">+{tags.length - 1}</span>
      )}
      {tags.length > 1 && (
        <span className="absolute right-0 top-full mt-1 z-50 hidden group-hover/tags:flex flex-col gap-0.5 p-1.5 bg-popover border border-border rounded min-w-max">
          {tags.map(tag => (
            <span key={tag} className="px-1.5 py-0.5 text-[9px] rounded bg-secondary text-muted-foreground whitespace-nowrap">
              {tag}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

// Count unread docs in a folder and all its descendants
function countUnreadInFolder(
  folderId: string,
  allFolders: VaultFolderElectron[],
  documents: VaultDocumentElectron[],
  readDocIds: Set<string>
): number {
  let count = documents.filter(d => d.folder_id === folderId && !readDocIds.has(d.id)).length;
  const children = allFolders.filter(f => f.parent_id === folderId);
  for (const child of children) {
    count += countUnreadInFolder(child.id, allFolders, documents, readDocIds);
  }
  return count;
}

interface FolderTreeProps {
  folders: VaultFolderElectron[];
  documents: VaultDocumentElectron[];
  selectedFolderId: string | null;
  selectedDocId: string | null;
  readDocIds: Set<string>;
  onSelectFolder: (folderId: string | null) => void;
  onSelectDocument: (id: string) => void;
  onCreateFolder: (name: string, parentId?: string) => void;
  onDeleteFolder: (id: string) => void;
}

interface FolderNodeProps {
  folder: VaultFolderElectron;
  childFolders: VaultFolderElectron[];
  allFolders: VaultFolderElectron[];
  documents: VaultDocumentElectron[];
  selectedFolderId: string | null;
  selectedDocId: string | null;
  readDocIds: Set<string>;
  onSelectFolder: (folderId: string | null) => void;
  onSelectDocument: (id: string) => void;
  onCreateFolder: (name: string, parentId?: string) => void;
  onDeleteFolder: (id: string) => void;
  depth: number;
}

function FolderNode({ folder, childFolders, allFolders, documents, selectedFolderId, selectedDocId, readDocIds, onSelectFolder, onSelectDocument, onCreateFolder, onDeleteFolder, depth }: FolderNodeProps) {
  const [expanded, setExpanded] = useState(false);
  const [showNewSubfolder, setShowNewSubfolder] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Delete folder comes back with the focus once a delete is cancelled: it
  // unmounts while confirm and cancel ask, and the focus went with it.
  const [deleteCancelled, setDeleteCancelled] = useState(false);
  const [newSubfolderName, setNewSubfolderName] = useState('');
  const isSelected = selectedFolderId === folder.id;
  const folderDocs = documents.filter(d => d.folder_id === folder.id);
  const hasChildren = childFolders.length > 0;
  const hasContent = hasChildren || folderDocs.length > 0 || showNewSubfolder;
  const unreadCount = useMemo(
    () => countUnreadInFolder(folder.id, allFolders, documents, readDocIds),
    [folder.id, allFolders, documents, readDocIds]
  );

  const handleCreateSubfolder = () => {
    if (newSubfolderName.trim()) {
      onCreateFolder(newSubfolderName.trim(), folder.id);
      setNewSubfolderName('');
      setShowNewSubfolder(false);
    }
  };

  return (
    <div>
      {/* The folder and its actions side by side, in one row: the folder is a
          button that selects and opens it, the actions sit beside it. The row
          was one div role="button" holding the actions, controls in a control
          that a screen reader reads as one (board 14 of the design review,
          item 3), and Enter only selected the folder. The actions show on
          hover as before, and while the keyboard's focus is in the row, where
          Tab reached them invisible (item 1). */}
      <div
        className={`group/row flex items-center rounded text-sm transition-colors ${
          isSelected
            ? 'bg-primary/10 text-foreground font-medium'
            : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50'
        }`}
      >
        <button
          type="button"
          onClick={() => { onSelectFolder(folder.id); setExpanded(prev => !prev); }}
          aria-expanded={hasContent ? expanded : undefined}
          className="flex-1 min-w-0 flex items-center gap-1.5 py-1.5 pr-1.5 text-left cursor-pointer select-none"
          style={{ paddingLeft: `${8 + depth * 16}px` }}
        >
          <span
            onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }}
            className="shrink-0 hover:text-foreground p-0.5"
          >
            {expanded && hasContent
              ? <ChevronDown className="w-3 h-3" />
              : <ChevronRight className="w-3 h-3" />
            }
          </span>
          <Folder className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-primary' : ''}`} />
          <span className="truncate flex-1">{folder.name}</span>
          {unreadCount > 0 && (
            <span className="shrink-0 min-w-[18px] h-[18px] flex items-center justify-center text-[10px] font-medium bg-primary text-primary-foreground px-1">
              {unreadCount}
            </span>
          )}
        </button>
        <span className="opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 flex items-center gap-0.5 shrink-0 pr-2">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setExpanded(true);
              setShowNewSubfolder(true);
            }}
            className="p-0.5 hover:text-foreground transition-opacity"
            title="New subfolder"
          >
            <Plus className="w-3 h-3" />
          </button>
          {/* Two clicks, like deleting a single document one panel over. This
              one fired on the first click and cascades: the folder's subfolders
              go with it and the documents inside are orphaned. The heavier of
              the two actions had the lighter gate. While it asks, the focus
              waits on cancel: Delete folder is gone from under it, and on
              confirm a second Enter would delete everything unasked. */}
          {confirmDelete ? (
            <>
              <button
                onClick={(e) => { e.stopPropagation(); setConfirmDelete(false); onDeleteFolder(folder.id); }}
                className="px-1 font-mono text-[10px] text-danger hover:underline"
                title={`Delete "${folder.name}" and everything under it`}
              >
                confirm
              </button>
              <button
                autoFocus
                onClick={(e) => { e.stopPropagation(); setConfirmDelete(false); setDeleteCancelled(true); }}
                className="px-1 font-mono text-[10px] text-muted-foreground hover:text-foreground"
              >
                cancel
              </button>
            </>
          ) : (
            <button
              autoFocus={deleteCancelled}
              onClick={(e) => { e.stopPropagation(); setConfirmDelete(true); }}
              className="p-0.5 hover:text-danger transition-opacity"
              title="Delete folder"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </span>
      </div>

      <AnimatePresence>
        {expanded && hasContent && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.15 }}
          >
            {/* Child folders */}
            {childFolders.map(child => {
              const grandchildren = allFolders.filter(f => f.parent_id === child.id);
              return (
                <FolderNode
                  key={child.id}
                  folder={child}
                  childFolders={grandchildren}
                  allFolders={allFolders}
                  documents={documents}
                  selectedFolderId={selectedFolderId}
                  selectedDocId={selectedDocId}
                  readDocIds={readDocIds}
                  onSelectFolder={onSelectFolder}
                  onSelectDocument={onSelectDocument}
                  onCreateFolder={onCreateFolder}
                  onDeleteFolder={onDeleteFolder}
                  depth={depth + 1}
                />
              );
            })}

            {/* Documents in this folder */}
            {folderDocs.map(doc => {
              const tags = parseTags(doc.tags);
              const isUnread = !readDocIds.has(doc.id);
              return (
                <button
                  key={doc.id}
                  onClick={() => onSelectDocument(doc.id)}
                  className={`w-full flex items-center gap-1.5 py-1 text-left text-xs transition-colors ${
                    selectedDocId === doc.id
                      ? 'text-foreground font-medium'
                      : isUnread
                        ? 'text-foreground font-medium'
                        : 'text-muted-foreground hover:text-foreground'
                  }`}
                  style={{ paddingLeft: `${8 + (depth + 1) * 16}px` }}
                  title={doc.title}
                >
                  {isUnread && (
                    <span className="w-1.5 h-1.5 bg-primary shrink-0" />
                  )}
                  <FileText className={`w-3 h-3 shrink-0 ${selectedDocId === doc.id ? 'text-primary' : ''}`} />
                  <span className="truncate flex-1 min-w-0">{doc.title}</span>
                  <DocTags tags={tags} />
                </button>
              );
            })}

            {/* Inline subfolder creation */}
            {showNewSubfolder && (
              <Field className="pr-2 py-1">
                <div style={{ paddingLeft: `${8 + (depth + 1) * 16}px` }}>
                  <Label visuallyHidden>Subfolder name</Label>
                  <PlainInput
                    type="text"
                    value={newSubfolderName}
                    onChange={(e) => setNewSubfolderName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleCreateSubfolder();
                      if (e.key === 'Escape') { setShowNewSubfolder(false); setNewSubfolderName(''); }
                    }}
                    onBlur={() => {
                      if (!newSubfolderName.trim()) {
                        setShowNewSubfolder(false);
                        setNewSubfolderName('');
                      }
                    }}
                    placeholder="Subfolder name..."
                    className="w-full px-2 py-1 text-xs bg-secondary border border-border rounded focus:outline-none focus:ring-1 focus:ring-primary"
                    autoFocus
                  />
                </div>
              </Field>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function FolderTree({ folders, documents, selectedFolderId, selectedDocId, readDocIds, onSelectFolder, onSelectDocument, onCreateFolder, onDeleteFolder }: FolderTreeProps) {
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const rootFolders = folders.filter(f => !f.parent_id);
  const rootDocs = useMemo(
    () => documents.filter(d => !d.folder_id),
    [documents]
  );
  const totalUnread = useMemo(
    () => documents.filter(d => !readDocIds.has(d.id)).length,
    [documents, readDocIds]
  );

  const handleCreateFolder = () => {
    if (newFolderName.trim()) {
      onCreateFolder(newFolderName.trim());
      setNewFolderName('');
      setShowNewFolder(false);
    }
  };

  return (
    <div className="p-1.5">
      {/* All Documents */}
      <button
        onClick={() => onSelectFolder(null)}
        className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors ${
          selectedFolderId === null
            ? 'bg-primary/10 text-foreground font-medium rounded'
            : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded'
        }`}
      >
        <FileText className={`w-3.5 h-3.5 ${selectedFolderId === null ? 'text-primary' : ''}`} />
        <span className="flex-1">All Documents</span>
        {totalUnread > 0 && (
          <span className="shrink-0 min-w-[18px] h-[18px] flex items-center justify-center text-[10px] font-medium bg-primary text-primary-foreground px-1">
            {totalUnread}
          </span>
        )}
      </button>

      {/* Folder tree */}
      {rootFolders.map(folder => {
        const children = folders.filter(f => f.parent_id === folder.id);
        return (
          <FolderNode
            key={folder.id}
            folder={folder}
            childFolders={children}
            allFolders={folders}
            documents={documents}
            selectedFolderId={selectedFolderId}
            selectedDocId={selectedDocId}
            readDocIds={readDocIds}
            onSelectFolder={onSelectFolder}
            onSelectDocument={onSelectDocument}
            onCreateFolder={onCreateFolder}
            onDeleteFolder={onDeleteFolder}
            depth={0}
          />
        );
      })}

      {/* Root-level documents (no folder) */}
      {rootDocs.map(doc => {
        const tags = parseTags(doc.tags);
        const isUnread = !readDocIds.has(doc.id);
        return (
          <button
            key={doc.id}
            onClick={() => onSelectDocument(doc.id)}
            className={`w-full flex items-center gap-1.5 px-3 py-1 text-left text-xs transition-colors ${
              selectedDocId === doc.id
                ? 'text-foreground font-medium'
                : isUnread
                  ? 'text-foreground font-medium'
                  : 'text-muted-foreground hover:text-foreground'
            }`}
            title={doc.title}
          >
            {isUnread && (
              <span className="w-1.5 h-1.5 bg-primary shrink-0" />
            )}
            <FileText className={`w-3 h-3 shrink-0 ${selectedDocId === doc.id ? 'text-primary' : ''}`} />
            <span className="truncate flex-1 min-w-0">{doc.title}</span>
            <DocTags tags={tags} />
          </button>
        );
      })}

      {/* New root folder */}
      {showNewFolder ? (
        <Field className="px-2 pt-1">
          <Label visuallyHidden>Folder name</Label>
          <PlainInput
            type="text"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleCreateFolder();
              if (e.key === 'Escape') { setShowNewFolder(false); setNewFolderName(''); }
            }}
            onBlur={() => {
              if (!newFolderName.trim()) {
                setShowNewFolder(false);
                setNewFolderName('');
              }
            }}
            placeholder="Folder name..."
            className="w-full px-2 py-1 text-xs bg-secondary border border-border rounded focus:outline-none focus:ring-1 focus:ring-primary"
            autoFocus
          />
        </Field>
      ) : (
        <button
          onClick={() => setShowNewFolder(true)}
          className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-sm text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded transition-colors"
        >
          <FolderPlus className="w-3.5 h-3.5" />
          <span>New Folder</span>
        </button>
      )}
    </div>
  );
}
