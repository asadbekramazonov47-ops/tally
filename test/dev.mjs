// Local preview server: real backend, throwaway database, fake Telegram. /sim lets a test press bot buttons.
import http from 'node:http';
import { world } from './harness.mjs';
const w = await world();
http.createServer(async (rq, rs) => {
  const chunks = []; for await (const c of rq) chunks.push(c); const body = Buffer.concat(chunks);
  if (rq.url === '/sim') { const { f, a } = JSON.parse(body); rs.writeHead(200, { 'access-control-allow-origin': '*' }); return rs.end(JSON.stringify(await w[f](...a))); }
  const r = await w.handle(new Request('http://x' + rq.url, { method: rq.method, headers: rq.headers, ...(rq.method === 'POST' && { body }) }));
  rs.writeHead(r.status, Object.fromEntries(r.headers)); rs.end(await r.text());
}).listen(8766, '127.0.0.1');
