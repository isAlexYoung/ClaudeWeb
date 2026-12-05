/**
 * Project scope of a plugin's agent contributions (`claudePlugin.scope`, or the
 * user's choice in Details > Contributions > Claude). The server decides what
 * loads; these helpers only mirror its rule for the status shown in the UI.
 */

/** Forward slashes, no trailing slash, and drive-letter paths folded to lower case (Windows ignores case). */
export function normalizeProjectPath(value: string): string {
  let normalized = value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[A-Za-z]:/.test(normalized)) normalized = normalized.toLowerCase();
  return normalized || '/';
}

export function sameProjectPath(a: string, b: string): boolean {
  return normalizeProjectPath(a) === normalizeProjectPath(b);
}

/** Whether `cwd` is one of `projects` or a folder inside one. */
export function isInsideProjects(cwd: string | null | undefined, projects: readonly string[]): boolean {
  if (!cwd) return false;
  const target = normalizeProjectPath(cwd);
  return projects.some((project) => {
    const base = normalizeProjectPath(project);
    return target === base || target.startsWith(base === '/' ? '/' : `${base}/`);
  });
}
