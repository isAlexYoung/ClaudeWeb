import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';

import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';

const managedCli = '/home/claudeweb/.local/bin/claude';
const requireFromServer = createRequire(import.meta.url);

/**
 * Use the same CLI for model discovery and execution. Native installs put
 * the version in the symlink target, so upgrades need no subprocess probe.
 * Leave custom commands and login/update operations on the user's CLI.
 */
export function resolveClaudeSdkExecutable(
  executable = resolveClaudeCodeExecutablePath(),
  platform: NodeJS.Platform = process.platform,
  realpath: (file: string) => string = realpathSync,
  bundled = () => requireFromServer.resolve('@anthropic-ai/claude-agent-sdk-linux-x64/claude'),
): string | undefined {
  if (platform !== 'linux' || executable !== managedCli) return executable;
  try {
    const version = /^\/home\/claudeweb\/\.local\/share\/claude\/versions\/(\d+)\.(\d+)\.(\d+)$/.exec(realpath(executable));
    if (!version) return executable;
    const [, major, minor, patch] = version.map(Number);
    // Claude Code 2.1.354 introduced the 5.6 aliases.
    if (major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 354)))) return executable;
    return bundled();
  } catch {
    // Source installs can omit the SDK's platform-specific optional dependency.
    return executable;
  }
}
