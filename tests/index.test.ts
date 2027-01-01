import { describe, expect, it } from 'vitest';
import worker from '../worker/index';

const env = {} as Parameters<typeof worker.fetch>[1];

describe('worker routing', () => {
  it('GET /api/health reports liveness and only booleans for bindings', async () => {
    const response = await worker.fetch(new Request('https://readwith.example/api/health'), env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.service).toBe('readwith');
    expect(body.kv).toBe(false);
    expect(body.coach_configured).toBe(false);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('rejects POST /api/health with 405', async () => {
    const response = await worker.fetch(
      new Request('https://readwith.example/api/health', { method: 'POST' }),
      env,
    );
    expect(response.status).toBe(405);
  });

  it('returns a JSON 404 for unknown API routes', async () => {
    const response = await worker.fetch(new Request('https://readwith.example/api/nope'), env);
    expect(response.status).toBe(404);
    expect(response.headers.get('Content-Type')).toContain('application/json');
  });

  it('delegates everything else to the static assets binding', async () => {
    let seenUrl = '';
    const assets = {
      fetch: async (request: Request) => {
        seenUrl = request.url;
        return new Response('<html>app shell</html>', { headers: { 'Content-Type': 'text/html' } });
      },
    };
    const response = await worker.fetch(new Request('https://readwith.example/session'), { ASSETS: assets } as typeof env);
    expect(response.status).toBe(200);
    expect(seenUrl).toBe('https://readwith.example/session');
    expect(await response.text()).toContain('app shell');
  });

  it('returns a plain 404 when no assets binding exists', async () => {
    const response = await worker.fetch(new Request('https://readwith.example/'), env);
    expect(response.status).toBe(404);
  });
});
