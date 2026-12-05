// Quote service, page half: offers the "quotes" service (declared in `provides`) to
// plugins running in the page. ClaudeWeb keeps a plugin that provides services
// running, and withdraws the service when the plugin stops.
// The quotes live in the backend (server.cjs); `host.rpc` reaches it.

/** @typedef {import('@claudeweb/plugin-sdk').PluginHostApi} PluginHostApi */

/** @param {PluginHostApi} host */
export function activate(host) {
  host.services?.provide('quotes', {
    version: '1.1.0',
    /** @returns {Promise<{ text: string, author: string }>} */
    random: () => host.rpc('GET', '/random'),
    /** @returns {Promise<Array<{ text: string, author: string }>>} */
    all: () => host.rpc('GET', '/all'),
  });
}
