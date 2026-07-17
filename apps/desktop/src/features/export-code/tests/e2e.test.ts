import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { analyze } from '../analyze';
import { typescriptEmitter } from '../emit/typescript';
import { orderFlowSource } from './emitFixture';

// End-to-end: emit the JS bundle, run its main with plain node against a
// local server, and assert the routine behaved like the engine would —
// interpolation, cookie carry-over, branch choice, subroutine outputs.

const run = promisify(execFile);

let dir: string | null = null;
afterAll(() => {
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
});

interface Seen {
  method: string;
  url: string;
  apiKey: string | undefined;
  cookie: string | undefined;
  body: string;
}

describe('generated JS bundle runs end-to-end', () => {
  it('executes the order flow against a live server', { timeout: 30000 }, async () => {
    const seen: Seen[] = [];
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        seen.push({
          method: req.method ?? '',
          url: req.url ?? '',
          apiKey: req.headers['x-api-key'] as string | undefined,
          cookie: req.headers.cookie as string | undefined,
          body,
        });
        const respond = (json: unknown, headers: Record<string, string> = {}) => {
          res.writeHead(200, { 'content-type': 'application/json', ...headers });
          res.end(JSON.stringify(json));
        };
        if (req.url === '/login') respond({ token: 't1' }, { 'set-cookie': 'sid=1; Path=/' });
        else if (req.url?.startsWith('/users')) {
          respond({ users: [{ id: 1, name: 'a', role: 'admin' }] });
        } else if (req.url === '/admin') respond({ ok: true });
        else if (req.url === '/audit') respond({ id: 'st1' });
        else if (req.url === '/finish') respond({ done: true, echo: body });
        else respond({});
      });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;

    try {
      const files = typescriptEmitter.emit(analyze(orderFlowSource()), {
        flavor: 'js',
        zeroDeps: true,
        standalone: true,
      });
      dir = mkdtempSync(join(tmpdir(), 'relay-e2e-'));
      for (const file of files) {
        const abs = join(dir, file.relPath);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, file.contents);
      }

      const { stdout } = await run('node', ['main.js'], {
        cwd: dir,
        env: {
          ...process.env,
          BASE_URL: `http://127.0.0.1:${port}`,
          API_KEY: 'k1',
        },
      });
      const result = JSON.parse(stdout) as Record<string, unknown>;

      // Flat outputs: last response fields + captured vars.
      expect(result.status).toBe(200);
      expect(result.token).toBe('t1');
      expect(result.user).toEqual({ id: 1, name: 'a', role: 'admin' });
      expect(result.note).toBe('hello 1');
      expect(result.flag).toBe(200);
      // The subroutine's flat outputs surface under its step slug.
      expect((result.audit as Record<string, unknown>).stamp).toBe('st1');
      expect((result.audit as Record<string, unknown>).status).toBe(200);
      expect((result.body as Record<string, unknown>).done).toBe(true);

      // The server saw the engine-faithful sequence.
      expect(seen.map((s) => s.url)).toEqual([
        '/login',
        '/users?token=t1',
        '/admin',
        '/audit',
        '/finish',
      ]);
      // Vault key from env via the routine's default header — except the
      // subroutine's call, whose child config has no default headers.
      expect(seen.map((s) => s.apiKey)).toEqual(['k1', 'k1', 'k1', undefined, 'k1']);
      // Login's cookie rides along on later calls.
      expect(seen[1].cookie).toBe('sid=1');
      // Subroutine input interpolated from the caller's select result.
      expect(seen[3].body).toBe('{"src":"a"}');
      // {{audit.stamp}} and {{$.ok}} resolved into the finish body.
      expect(seen[4].body).toBe('{"stamp":"st1","ok":"true"}');
    } finally {
      server.close();
    }
  });
});
