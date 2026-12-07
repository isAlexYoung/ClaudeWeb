import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const BLOCK_START = '<!-- claudeweb:environment -->';
const BLOCK_END = '<!-- /claudeweb:environment -->';

/**
 * What every Claude session on a ClaudeWeb server should know about where it runs. Written once
 * into the user-level memory (~/.claude/CLAUDE.md), so the CLI in the web terminal knows it too.
 * That file is the user's own memory, so the note speaks as the user ("my computer"), not about them.
 */
export const ENVIRONMENT_MEMORY = [
  '## Where you are running',
  '',
  '- You run on my Linux server, through ClaudeWeb (a web interface for Claude Code). I talk to you from a browser on my own computer or phone.',
  '- Your shell, files, terminal and built-in browser are on this server, not on my computer.',
  '- You can connect to my local computer through CMCP (built on MCP) and read and write files there, once I have connected it. Its tools appear among your MCP tools; check them before saying you cannot reach my computer.',
  '- I sometimes open this server from several computers. When reading or writing local files, use the MCP connector for the intended computer. If several connectors are available and you cannot tell which one I mean, ask me. If only one local-computer connector is available, you can use it without asking me to choose.',
  '- In my ClaudeWeb, MCP is off by default in Chat mode and on by default in Code mode.',
].join('\n');

type SeedState = { seeded: true; at: string };

type Options = {
  homeDirectory?: string;
  /** Where ClaudeWeb remembers that the block was added (so removing it is respected). */
  stateFile?: string;
  now?: () => Date;
};

export type SeedResult = 'added' | 'updated' | 'unchanged' | 'kept-removed';

function block(): string {
  return `${BLOCK_START}\n${ENVIRONMENT_MEMORY}\n${BLOCK_END}`;
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Used by the server at startup: adds ClaudeWeb's environment note to Claude's user memory the
 * first time, keeps that note current on later starts, and leaves the rest of the file alone. If
 * the user deletes the note, it is not added back.
 */
export async function seedClaudeEnvironmentMemory(options: Options = {}): Promise<SeedResult> {
  const home = options.homeDirectory ?? os.homedir();
  const memoryFile = path.join(home, '.claude', 'CLAUDE.md');
  const stateFile = options.stateFile ?? path.join(home, '.claude-code-ui', 'claude-memory.json');
  const current = await readText(memoryFile);
  const seeded = (await readText(stateFile)) !== null;

  const start = current?.indexOf(BLOCK_START) ?? -1;
  const end = start >= 0 ? current!.indexOf(BLOCK_END, start) : -1;
  let result: SeedResult;
  if (start >= 0 && end >= 0) {
    const existing = current!.slice(start, end + BLOCK_END.length);
    if (existing === block()) {
      result = 'unchanged';
    } else {
      await fs.writeFile(memoryFile, current!.slice(0, start) + block() + current!.slice(end + BLOCK_END.length), 'utf8');
      result = 'updated';
    }
  } else if (seeded) {
    return 'kept-removed';
  } else {
    await fs.mkdir(path.dirname(memoryFile), { recursive: true });
    const before = current && current.trim() ? `${current.replace(/\s*$/, '')}\n\n` : '';
    await fs.writeFile(memoryFile, `${before}${block()}\n`, 'utf8');
    result = 'added';
  }
  if (!seeded) {
    const state: SeedState = { seeded: true, at: (options.now ?? (() => new Date()))().toISOString() };
    await fs.mkdir(path.dirname(stateFile), { recursive: true });
    await fs.writeFile(stateFile, `${JSON.stringify(state)}\n`, 'utf8');
  }
  return result;
}
