// SPDX-License-Identifier: MIT
/**
 * A stand-in for the tower's static serving (packages/server/src/app.ts): one fixed origin whose
 * client dist can be swapped between page loads, so a test can deploy build B over a browser that
 * has build A's service worker. SPA fallback to index.html, no HTTP caching (fastify-static sends
 * max-age=0), and the API is absent: every /api call 404s, which is enough to load the shell.
 */
import { createServer, type Server } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import type { AddressInfo } from 'node:net';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
};

export interface DeployServer {
  origin: string;
  /** Serve this dist directory from now on. */
  deploy(dir: string): void;
  /** Every path requested, in order (for debugging a failure). */
  log: string[];
  close(): Promise<void>;
}

export async function startDeployServer(): Promise<DeployServer> {
  let root = '';
  const log: string[] = [];
  const server: Server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    log.push(`${req.method} ${path}`);
    res.setHeader('Cache-Control', 'no-cache');
    if (path.startsWith('/api/') || path === '/api' || path.startsWith('/ws')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"error":"no api in this test"}');
      return;
    }
    const rel = normalize(path).replace(/^(\.\.[/\\])+/, '');
    let file = join(root, rel);
    try {
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    } catch {
      if (extname(path)) {
        res.writeHead(404);
        res.end();
        return;
      }
      file = join(root, 'index.html'); // SPA fallback, as the tower's notFound handler does
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    deploy: (dir) => {
      root = dir;
    },
    log,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
