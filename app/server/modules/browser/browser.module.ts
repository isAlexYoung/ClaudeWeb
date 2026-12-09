import os from 'node:os';

import { createBrowserRouter } from '@/modules/browser/browser.routes.js';
import { createBrowserService } from '@/modules/browser/browser.service.js';

/** Server and its WebSocket gateway share the service account's browser session. */
export const browserService = createBrowserService({
  homeDirectory: os.homedir(),
  chromiumPath: process.env.CLAUDEWEB_CHROMIUM || undefined,
  firefoxPath: process.env.CLAUDEWEB_FIREFOX || '/opt/claudeweb/browsers/firefox/firefox',
  firefoxDefaultsFile: '/etc/claudeweb/firefox-defaults.json',
  defaultBrowser: process.env.CLAUDEWEB_DEFAULT_BROWSER === 'firefox' ? 'firefox' : undefined,
});

/** Browser panel router assembled for the authenticated server mount at `/api/browser`. */
export const browserRoutes = createBrowserRouter(browserService);
