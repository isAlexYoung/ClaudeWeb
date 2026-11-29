// seedClaudeEnvironmentMemory: used by the server entrypoint at startup to tell Claude, through its
// user memory (~/.claude/CLAUDE.md), that it runs on a Linux server and can reach the user's
// computer through CMCP.
export { seedClaudeEnvironmentMemory } from './claude-memory.service.js';
