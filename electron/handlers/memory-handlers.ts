import { ipcMain } from 'electron';
import {
  listProjectMemories,
  readMemoryFileContent,
  writeMemoryFileContent,
  createMemoryFile,
  deleteMemoryFile,
} from '../services/memory-service';

export function registerMemoryHandlers(): void {
  // The window shows `error`: Tars's own words, the error itself (the home's path) goes to the log only. `unreadable`
  // names the CLIs whose memory folder could not be read, the others' rows listed (the Audit's M1 and M2 on #807).
  ipcMain.handle('memory:list-projects', async (_event, extraProjectPaths?: string[]) => {
    const unreadable: string[] = [];
    try {
      const projects = await listProjectMemories(Array.isArray(extraProjectPaths) ? extraProjectPaths : [], unreadable);
      return { projects, error: null, unreadable };
    } catch (err) {
      console.error('[memory] could not list the projects\' memory:', err);
      return { projects: [], error: 'Tars could not read the projects\' memory folders.', unreadable };
    }
  });

  ipcMain.handle('memory:read-file', async (_event, filePath: string) => {
    return readMemoryFileContent(filePath);
  });

  ipcMain.handle('memory:write-file', async (_event, filePath: string, content: string) => {
    return writeMemoryFileContent(filePath, content);
  });

  ipcMain.handle('memory:create-file', async (_event, memoryDir: string, fileName: string, content: string) => {
    return createMemoryFile(memoryDir, fileName, content);
  });

  ipcMain.handle('memory:delete-file', async (_event, filePath: string) => {
    return deleteMemoryFile(filePath);
  });
}
