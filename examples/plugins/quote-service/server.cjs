// Quote service, backend half. Two kinds of request reach it:
//   GET  /random, /all                       from its own page (host.rpc)
//   POST /claudeweb-services/quotes/<method> from other plugins' backends, forwarded by
//        ClaudeWeb because the manifest `provides` "quotes" with "server": true.
//        Body: { service, method, args, caller }; reply: { result }.
// With @claudeweb/plugin-sdk, createServiceRequestHandler({ quotes: { random, all } })
// from '@claudeweb/plugin-sdk/server' does that routing.
'use strict';

const http = require('node:http');

const QUOTES = [
  { text: 'Programs must be written for people to read, and only incidentally for machines to execute.', author: 'Harold Abelson' },
  { text: 'Simplicity is prerequisite for reliability.', author: 'Edsger W. Dijkstra' },
  { text: 'Make it work, make it right, make it fast.', author: 'Kent Beck' },
  { text: 'The best way to get a project done faster is to start sooner.', author: 'Jim Highsmith' },
  { text: 'Deleted code is debugged code.', author: 'Jeff Sickel' },
  { text: 'First, solve the problem. Then, write the code.', author: 'John Johnson' },
];

const methods = {
  random: () => QUOTES[Math.floor(Math.random() * QUOTES.length)],
  all: () => QUOTES.slice(),
};

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function handle(req, res) {
  const path = (req.url || '').split('?')[0];
  const page = /^\/(random|all)$/.exec(path);
  if (page && req.method === 'GET') return reply(res, 200, methods[page[1]]());
  const service = /^\/claudeweb-services\/quotes\/([A-Za-z]+)$/.exec(path);
  if (service && req.method === 'POST') {
    const method = Object.prototype.hasOwnProperty.call(methods, service[1]) ? methods[service[1]] : null;
    if (!method) return reply(res, 404, { error: `quotes has no method ${service[1]}` });
    req.resume();
    req.on('end', () => {
      console.log(`quotes.${service[1]} for ${req.headers['x-claudeweb-caller'] || 'unknown'}`);
      reply(res, 200, { result: method() });
    });
    return undefined;
  }
  return reply(res, 404, { error: 'Not found' });
}

if (require.main === module) {
  const server = http.createServer(handle);
  server.listen(0, '127.0.0.1', () => {
    process.stdout.write(`${JSON.stringify({ ready: true, port: server.address().port })}\n`);
  });
}

module.exports = { handle, methods, QUOTES };
