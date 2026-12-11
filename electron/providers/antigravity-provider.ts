import * as path from 'path';
import * as fs from 'fs';
import type { AppSettings } from '../types';
import { DATA_DIR } from '../constants';
import { handedSecondaryFolder } from '../utils/handed-folder';
import { addMcpServerToJson, removeMcpServerFromJson } from '../utils/mcp-json';
import {
  AGY_CONVERSATION_ID, AGY_MODEL_ID, agyCliDir, agyHooksPath, agyMcpConfigPath, agyMcpServers, agyModeArgs, saveAgyHooks,
} from '../services/antigravity';
import type {
  CLIProvider,
  InteractiveCommandParams,
  OneShotCommandParams,
  ProviderModel,
  HookConfig,
} from './cli-provider';
import { servedPathMatches, shellQuote } from './cli-provider';
import { agyAccountModels, agyModelRefusal, noteAgyModelRefused } from './agy-models';

/**
 * Google's Antigravity CLI (2.0.7): the binary `agy`, to run Google's models
 * (Gemini 4 among them) from an agent's terminal. Signed in with the user's
 * Google account, in the agent's terminal the first time: Tars never answers
 * its sign-in or its first-run screens (core/terminal-mirror.ts). What was
 * measured, and how, is in services/antigravity.ts.
 *
 * Not the Gemini CLI (provider `gemini`, binary `gemini`), which stays.
 */
export class AntigravityProvider implements CLIProvider {
  readonly id = 'antigravity' as const;
  readonly displayName = 'Antigravity CLI';
  readonly binaryName = 'agy';
  readonly configDir = agyCliDir();

  /**
   * The models agy 1.5.27 offered with a Gemini API key (its own list, measured), as the slugs `--model` takes, each
   * carrying its effort as agy names it: agy refuses to start on an effort its model lacks, so the level is chosen
   * here and never passed as `--effort`. None: agy's own choice (`/model`, saved by agy). A signed-in account may
   * offer others, which `/model` in its terminal shows.
   */
  getModels(): ProviderModel[] {
    return [
      { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)', description: 'Google' },
      { id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)', description: 'Google' },
      { id: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)', description: 'Google' },
      { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)', description: 'Google' },
      { id: 'gemini-4-argon-medium', name: 'Gemini 4 Argon (Medium)', description: 'Google' },
      { id: 'gemini-3.8-flash-medium', name: 'Gemini 3.8 Flash (Medium)', description: 'Fast' },
      { id: 'gemini-3.1-pro-high', name: 'Gemini 3.1 Pro (High)', description: 'Google' },
    ];
  }

  resolveBinaryPath(appSettings: AppSettings): string {
    return appSettings.cliPaths?.antigravity || 'agy';
  }

  /** The account's models, read before the command is built, which drops one the account does not run (agy-models.ts). */
  async prepareLaunch(binaryPath: string): Promise<void> {
    await agyAccountModels(binaryPath);
  }

  buildInteractiveCommand(params: InteractiveCommandParams): string {
    let command = shellQuote(params.binaryPath);
    if (params.model) {
      if (!AGY_MODEL_ID.test(params.model)) throw new Error('Invalid model name');
      // A model the account does not run makes agy exit at its start (measured on 1.5.28): agy's own choice instead.
      const refused = agyModelRefusal(params.model);
      if (refused) noteAgyModelRefused(params.agentId, refused);
      else command += ` --model ${shellQuote(params.model)}`;
    }
    // Its mode; never `--effort` (getModels).
    const mode = agyModeArgs(params.permissionMode);
    command += ` ${mode[0]}${mode.length > 1 ? ` ${shellQuote(mode[1])}` : ''}`;
    // The conversation to continue, already found on disk (utils/resume-session.ts). Not on a restart's fork: agy
    // continues a conversation under its own id, the one the restart just killed, whose every post Tars refuses
    // (hooks-routes.ts, the tombstone). Such a restart starts a new conversation.
    if (params.resumeSessionId && !params.forkSession && AGY_CONVERSATION_ID.test(params.resumeSessionId)) {
      command += ` --conversation ${shellQuote(params.resumeSessionId)}`;
    }
    // Never ~/.tars-private (utils/handed-folder.ts).
    const secondary = handedSecondaryFolder(params.secondaryProjectPath);
    if (secondary) command += ` --add-dir ${shellQuote(secondary)}`;
    for (const vp of params.obsidianVaultPaths ?? []) {
      if (handedSecondaryFolder(vp) && fs.existsSync(vp)) command += ` --add-dir ${shellQuote(vp)}`;
    }
    command += ` --add-dir ${shellQuote(DATA_DIR)}`;

    // No task, no prompt: a launch without one opens at its prompt.
    let finalPrompt = params.prompt?.trim() ? params.prompt : '';
    if (finalPrompt && params.skills && params.skills.length > 0 && !params.isSuperAgent) {
      finalPrompt = `[IMPORTANT: Use these skills for this session: ${params.skills.join(', ')}. Invoke them with /<skill-name> when relevant to the task.] ${params.prompt}`;
    }
    // -i/--prompt-interactive: the task, then the session stays. -p prints its answer and exits.
    if (finalPrompt) command += ` -i ${shellQuote(finalPrompt)}`;
    return command;
  }

  buildOneShotCommand(params: OneShotCommandParams): string {
    let command = shellQuote(params.binaryPath);
    if (params.model) {
      if (!AGY_MODEL_ID.test(params.model)) throw new Error('Invalid model name');
      command += ` --model ${shellQuote(params.model)}`;
    }
    return `${command} -p ${shellQuote(params.prompt)}`;
  }

  getPtyEnvVars(agentId: string, projectPath: string, skills: string[] | undefined): Record<string, string> {
    return {
      DOROTHY_SKILLS: (skills ?? []).join(','),
      DOROTHY_AGENT_ID: agentId,
      DOROTHY_PROJECT_PATH: projectPath,
      // The hooks and the MCP servers read the CLAUDE_ names; agy hands its
      // whole environment to both (measured), so this is the agent's identity there.
      CLAUDE_AGENT_ID: agentId,
      CLAUDE_PROJECT_PATH: projectPath,
      CLAUDE_PROVIDER: this.id,
    };
  }

  getEnvVarsToDelete(): string[] {
    return [];
  }

  getHookConfig(): HookConfig {
    return {
      supportsNativeHooks: true,
      configDir: this.configDir,
      settingsFile: agyHooksPath(),
    };
  }

  async configureHooks(hooksDir: string, platform: NodeJS.Platform = process.platform): Promise<void> {
    saveAgyHooks(hooksDir, platform);
  }

  getMcpConfigStrategy(): 'flag' | 'config-file' {
    return 'config-file';
  }

  /** In ~/.gemini/config/mcp_config.json, as `agy mcp add` writes them (measured), beside the user's own. */
  async registerMcpServer(name: string, command: string, args: string[]): Promise<void> {
    addMcpServerToJson(agyMcpConfigPath(), name, { command, args });
  }

  async removeMcpServer(name: string): Promise<void> {
    removeMcpServerFromJson(agyMcpConfigPath(), name);
  }

  isMcpServerRegistered(name: string, expectedServerPath: string): boolean {
    const args = agyMcpServers()[name]?.args;
    return Array.isArray(args) && servedPathMatches(args[args.length - 1], expectedServerPath);
  }

  /** agy's own skills folder (docs: ~/.gemini/antigravity-cli/skills/). */
  getSkillDirectories(): string[] {
    return [path.join(this.configDir, 'skills')];
  }

  getInstalledSkills(): string[] {
    const skills: string[] = [];
    for (const dir of this.getSkillDirectories()) {
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory() || entry.isSymbolicLink()) skills.push(entry.name);
        }
      } catch {
        // None.
      }
    }
    return skills;
  }

  supportsSkills(): boolean {
    return true;
  }

  getMemoryBasePath(): string {
    return this.configDir;
  }

  getAddDirFlag(): string {
    return '--add-dir';
  }
}
