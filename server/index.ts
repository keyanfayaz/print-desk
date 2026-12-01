import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { materials, priorities, maxFileSize, studioPrinterModels } from '../shared/contracts.ts';
import { Problem } from './files.ts';
import { WorkshopStore } from './store.ts';
import { openQueuedPlate, reviewQueuedPlate, studioAvailable } from './studio.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = resolve(root, 'dist');
const port = Number(process.env.PRINT_DESK_PORT ?? 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PRINT_DESK_PORT.');
const database = resolve(process.env.PRINT_DESK_DB ?? resolve(root, 'data/workshop.sqlite'));
const store = new WorkshopStore(database);
const staging = resolve(dirname(database), 'studio-handoff');
const dev = process.argv.includes('--dev');
const vite = dev ? await (await import('vite')).createServer({
  root,
  server: { middlewareMode: true, ws: false, fs: {
    strict: true, allow: [root], deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**',
      '**/data/**', '**/*.sqlite*', '**/samples/**', '**/server/**', '**/.npm-cache/**', '**/studio-handoff/**'],
  } },
  appType: 'spa',
}) : null;

const id = z.uuid();
const priority = z.enum(priorities);
const enqueue = z.object({ requestId: id, assetId: id, priority }).strict();
const reprioritize = z.object({ priority }).strict();
const start = z.object({ spoolId: id, plateClear: z.boolean() }).strict();
const complete = z.object({ actualGrams: z.number().min(0).max(10000).optional() }).strict();
const studioConfirmation = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/),
  printer: z.enum(studioPrinterModels), confirmed: z.boolean() }).strict();
const addSpool = z.object({
  name: z.string().trim().min(1).max(64),
  material: z.enum(materials),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  capacity: z.number().positive().max(10000),
  remaining: z.number().min(0),
}).strict().refine(spool => spool.remaining <= spool.capacity, 'Remaining weight must be at most the spool capacity.');

async function read(req: IncomingMessage, max: number) {
  if (Number(req.headers['content-length']) > max) throw new Problem(413, 'The upload exceeds the size limit.');
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    if (total > max) throw new Problem(413, 'The upload exceeds the size limit.');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

async function json<T>(req: IncomingMessage, schema: z.ZodType<T>) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new Problem(415, 'Use an application/json request body.');
  }
  const body = await read(req, 8192);
  let value: unknown;
  try { value = JSON.parse(body.toString()); }
  catch { throw new Problem(400, 'The request body is not valid JSON.'); }
  const result = schema.safeParse(value);
  if (!result.success) throw new Problem(422, 'Enter valid values for the requested action.');
  return result.data;
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
  const path = url.pathname.slice('/api/v1'.length);
  if (req.method === 'GET' && path === '/workshop') {
    return send(res, 200, store.snapshot());
  }
  if (req.method === 'POST' && path === '/assets') {
    if (req.headers['content-type'] !== 'application/octet-stream') throw new Problem(415, 'Upload the original model file.');
    const asset = store.importAsset(url.searchParams.get('filename') ?? '', await read(req, maxFileSize));
    return send(res, 201, asset);
  }
  const file = path.match(/^\/assets\/([0-9a-f-]+)\/(file|preview)$/i);
  if (req.method === 'GET' && file) {
    const preview = file[2] === 'preview';
    const asset = store.file(file[1], preview);
    res.writeHead(200, preview ? { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600' } :
      { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(asset.filename).replace(/'/g, '%27')}` });
    return res.end(asset.bytes);
  }
  const studio = path.match(/^\/queue\/([0-9a-f-]+)\/studio$/i);
  if (studio && id.safeParse(studio[1]).success) {
    if (req.method === 'GET') {
      const review = reviewQueuedPlate(store.queuedPlate(studio[1]));
      return send(res, 200, { ...review, studioAvailable: await studioAvailable() });
    }
    if (req.method === 'POST') {
      const input = await json(req, studioConfirmation);
      await openQueuedPlate(staging, studio[1], store.queuedPlate(studio[1]), input);
      return send(res, 200, { status: 'open-requested' });
    }
    throw new Problem(405, 'This method is unavailable for the endpoint.');
  }
  if (req.method === 'POST' && path === '/queue') {
    const input = await json(req, enqueue);
    store.enqueue(input.requestId, input.assetId, input.priority);
  } else if (req.method === 'POST' && path === '/spools') {
    store.addSpool(await json(req, addSpool));
  } else {
    const job = path.match(/^\/queue\/([0-9a-f-]+)(?:\/(start|complete))?$/i);
    if (!job) throw new Problem(404, 'This endpoint does not exist.');
    if (req.method === 'PATCH' && !job[2]) {
      store.changePriority(job[1], (await json(req, reprioritize)).priority);
    } else if (req.method === 'DELETE' && !job[2]) {
      store.remove(job[1]);
    } else if (req.method === 'POST' && job[2] === 'start') {
      const input = await json(req, start);
      store.start(job[1], input.spoolId, input.plateClear);
    } else if (req.method === 'POST' && job[2] === 'complete') {
      store.complete(job[1], (await json(req, complete)).actualGrams);
    } else {
      throw new Problem(405, 'This method is unavailable for the endpoint.');
    }
  }
  send(res, 200, store.snapshot());
}

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.webp': 'image/webp',
};

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const host = req.headers.host;
  if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`) return send(res, 403, { error: 'This prototype runs on localhost.' });
  const origin = `http://${host}`;
  if (req.headers['sec-fetch-site'] === 'cross-site' ||
      (!['GET', 'HEAD'].includes(req.method ?? '') && req.headers.origin && req.headers.origin !== origin)) {
    return send(res, 403, { error: 'This request did not come from the workshop app.' });
  }
  try {
    const url = new URL(req.url ?? '/', origin);
    if (url.origin !== origin) throw new Problem(400, 'Invalid request URL.');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new Problem(405, 'This method is unavailable.');
    if (vite) {
      return vite.middlewares(req, res, () => send(res, 404, { error: 'Not found.' }));
    }

    const pathname = decodeURIComponent(url.pathname);
    const path = resolve(dist, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!path.startsWith(dist + sep) || !contentTypes[extname(path)]) throw new Problem(404, 'Not found.');
    const file = await stat(path).catch(() => null);
    if (!file?.isFile()) throw new Problem(404, 'Not found.');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.writeHead(200, { 'Content-Type': contentTypes[extname(path)], 'Content-Length': file.size });
    if (req.method === 'HEAD') return res.end();
    const stream = createReadStream(path);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  } catch (error) {
    if (error instanceof Problem) return send(res, error.status, { error: error.message });
    if (error instanceof URIError) return send(res, 400, { error: 'Invalid request URL.' });
    console.error(error);
    send(res, 500, { error: 'The workshop could not complete this request.' });
  }
});
server.listen(port, '127.0.0.1', () => console.log(`Print Desk is open at http://127.0.0.1:${port}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(async () => {
      await vite?.close();
      store.close();
    });
  });
}
