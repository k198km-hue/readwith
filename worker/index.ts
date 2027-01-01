import { handleCoach, type CoachEnv } from './coach';
import { handleSnap } from './snap';

export interface Env extends CoachEnv {
  /** Static assets binding (wrangler `[assets]`). */
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

const VERSION = '0.4.0';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * Readwith worker.
 *   POST /api/coach  → the Gemini coaching endpoint (see coach.ts)
 *   POST /api/snap   → photo → plain summary + up to 6 words (see snap.ts)
 *   GET  /api/health → liveness + whether the KV binding and key are present
 *   everything else → static SPA from the ASSETS binding
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/coach') {
      return handleCoach(request, env);
    }

    if (url.pathname === '/api/snap') {
      return handleSnap(request, env);
    }

    if (url.pathname === '/api/health') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return json({ error: { code: 'method_not_allowed', message: 'Use GET.' } }, 405);
      }
      const body = {
        ok: true,
        service: 'readwith',
        version: VERSION,
        // Booleans only — never the values.
        kv: Boolean(env.READWITH_KV),
        coach_configured: Boolean(env.GEMINI_API_KEY),
        snap_configured: Boolean(env.GEMINI_API_KEY),
      };
      if (request.method === 'HEAD') return new Response(null, { status: 200 });
      return json(body);
    }

    if (url.pathname.startsWith('/api/')) {
      return json({ error: { code: 'not_found', message: 'Unknown API route.' } }, 404);
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  },
};
