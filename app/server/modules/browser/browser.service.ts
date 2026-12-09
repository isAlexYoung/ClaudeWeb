import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { createGraphicalSessionService } from '@/modules/graphical-session/index.js';
import type { BuiltinBrowser } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/** Resolves the installed engines and persists the selection for the shared browser panel. */
export function createBrowserService({ homeDirectory, chromiumPath, firefoxPath, defaultBrowser, firefoxDefaultsFile }: {
  homeDirectory: string;
  chromiumPath?: string;
  firefoxPath?: string;
  defaultBrowser?: BuiltinBrowser;
  firefoxDefaultsFile?: string;
}) {
  const configDirectory = path.join(homeDirectory, '.config', 'claudeweb-browser');
  const preferenceFile = path.join(configDirectory, 'preferred-engine');

  function findChromium(): string | null {
    if (chromiumPath) return fs.existsSync(chromiumPath) ? chromiumPath : null;
    const cache = path.join(homeDirectory, '.cache', 'ms-playwright');
    let names: string[];
    try { names = fs.readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)); } catch { return null; }
    names.sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
    for (const name of names) {
      for (const folder of ['chrome-linux64', 'chrome-linux']) {
        const candidate = path.join(cache, name, folder, 'chrome');
        if (fs.existsSync(candidate)) return candidate;
      }
    }
    return null;
  }

  function executables(): Record<BuiltinBrowser, string | null> {
    return { firefox: firefoxPath && fs.existsSync(firefoxPath) ? firefoxPath : null, chromium: findChromium() };
  }

  function preference() {
    let saved: string | undefined;
    try {
      saved = fs.readFileSync(preferenceFile, 'utf8').trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const paths = executables();
    // Upgrades keep Chromium as their initial choice. Fresh installs declare Firefox as the default.
    const selected = saved === 'firefox' || saved === 'chromium' ? saved : defaultBrowser ?? (paths.chromium ? 'chromium' : 'firefox');
    return { selected, paths };
  }

  const graphicalSession = createGraphicalSessionService({
    homeDirectory,
    getBrowser: () => {
      const { selected, paths } = preference();
      return { engine: selected, executable: paths[selected] };
    },
    resetFirefoxTabs: () => {
      if (!firefoxDefaultsFile) return false;
      try {
        return JSON.parse(fs.readFileSync(firefoxDefaultsFile, 'utf8'))?.freshTabs === true;
      } catch {
        // Legacy installations have no managed defaults.
        return false;
      }
    },
  });

  function settings() {
    const { selected, paths } = preference();
    return { selected, installed: { firefox: Boolean(paths.firefox), chromium: Boolean(paths.chromium) } };
  }

  return {
    ...graphicalSession,
    settings,
    select(engine: BuiltinBrowser) {
      if (!executables()[engine]) {
        throw new AppError('This browser is not installed.', { code: 'BROWSER_NOT_INSTALLED', statusCode: 409 });
      }
      fs.mkdirSync(configDirectory, { recursive: true, mode: 0o700 });
      const temporary = path.join(configDirectory, `preferred-engine-${randomUUID()}`);
      try {
        fs.writeFileSync(temporary, `${engine}\n`, { mode: 0o600, flag: 'wx' });
        fs.renameSync(temporary, preferenceFile);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
      return settings();
    },
  };
}
