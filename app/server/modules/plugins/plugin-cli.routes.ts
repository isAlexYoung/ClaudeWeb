import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import express from 'express';

import { AppError } from '@/shared/utils.js';

/**
 * `claudeweb plugins …` on the server's own machine talks to the running server
 * here. It is reachable only over loopback and only with the token the server
 * writes at start to a file only its own account can read
 * (`~/.claudeweb/cli-token`, mode 0600), so a command run as that account works
 * and nobody else's does.
 */

export const CLI_TOKEN_HEADER = 'x-claudeweb-cli-token';

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export type PluginCliSummary = {
  name: string;
  displayName: string;
  version: string;
  enabled: boolean;
  dev: boolean;
  devPath: string | null;
};

type PluginCliDependencies = {
  /** The token the CLI must send; null until it was written. */
  token(): string | null;
  list(): PluginCliSummary[];
  registerDev(directory: unknown): Promise<{ plugin: Record<string, unknown> & { name: string } }>;
  /** Reloads a dev plugin's manifest, backend and frontend; false when it is not a dev plugin. */
  reloadDev(pluginName: string): Promise<boolean>;
};

/** Writes a fresh random token readable only by this account; returns it. */
export function writeCliToken(filePath: string): string {
  const token = crypto.randomBytes(32).toString('base64url');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // Replace rather than rewrite, so an old file with wider permissions never holds the new token.
  fs.rmSync(filePath, { force: true });
  fs.writeFileSync(filePath, `${token}\n`, { mode: 0o600, flag: 'wx' });
  return token;
}

function sameToken(sent: unknown, expected: string | null): boolean {
  if (typeof sent !== 'string' || !expected) return false;
  const a = Buffer.from(sent);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createPluginCliRouter(dependencies: PluginCliDependencies): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: '16kb' }));

  router.use((req, res, next) => {
    if (!LOOPBACK_ADDRESSES.has(req.socket.remoteAddress ?? '')) {
      res.status(403).json({ success: false, error: { code: 'CLI_LOCAL_ONLY', message: 'Only reachable from this machine' } });
      return;
    }
    if (!sameToken(req.headers[CLI_TOKEN_HEADER], dependencies.token())) {
      res.status(401).json({ success: false, error: { code: 'CLI_TOKEN_INVALID', message: 'Missing or wrong CLI token' } });
      return;
    }
    next();
  });

  const respond = (handler: (req: express.Request) => Promise<unknown> | unknown) => async (req: express.Request, res: express.Response) => {
    try {
      res.json(await handler(req));
    } catch (error) {
      const status = error instanceof AppError ? error.statusCode : 500;
      res.status(status).json({
        success: false,
        error: {
          code: error instanceof AppError ? error.code : 'INTERNAL_ERROR',
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  };

  router.get('/plugins', respond(() => ({ success: true, plugins: dependencies.list() })));

  router.post('/plugins/dev', respond(async (req) => {
    const { plugin } = await dependencies.registerDev(req.body?.path);
    return { success: true, plugin: { name: plugin.name, version: plugin.version ?? null, devPath: plugin.devPath ?? null } };
  }));

  router.post('/plugins/:name/reload', respond(async (req) => {
    const name = String(req.params.name);
    if (!(await dependencies.reloadDev(name))) {
      throw new AppError(`"${name}" is not a development plugin`, { code: 'PLUGIN_NOT_DEV', statusCode: 404 });
    }
    return { success: true, name };
  }));

  return router;
}
