import { handle } from '../core/ipc-handle';
import { answerError } from '../utils/answer-error';
import {
  listProjectMemories,
  readMemoryFileContent,
  writeMemoryFileContent,
  createMemoryFile,
  deleteMemoryFile,
} from '../services/memory-service';

export function registerMemoryHandlers(): void {
  handle('memory:list-projects', async (_event, extraProjectPaths?: string[]) => {
    try {
      const projects = await listProjectMemories(Array.isArray(extraProjectPaths) ? extraProjectPaths : []);
      return { projects, error: null };
    } catch (err) {
      return { projects: [], ...answerError('memory', err, 'Tars could not list the memory of your projects.') };
    }
  });

  handle('memory:read-file', async (_event, filePath: string) => {
    return readMemoryFileContent(filePath);
  });

  handle('memory:write-file', async (_event, filePath: string, content: string) => {
    return writeMemoryFileContent(filePath, content);
  });

  handle('memory:create-file', async (_event, memoryDir: string, fileName: string, content: string) => {
    return createMemoryFile(memoryDir, fileName, content);
  });

  handle('memory:delete-file', async (_event, filePath: string) => {
    return deleteMemoryFile(filePath);
  });
}
