import { describe, expect, it } from 'vitest';
import { handleCoach, type CoachEnv } from '../worker/coach';
import type { GenerateFn, GenerateRequest, GenerateResult } from '../worker/gemini';
import { MemoryKV } from '../worker/limits';
import type { CoachErrorBody, CoachSuccess } from '../shared/types';

const TARGET = 'The bus was late again, so I walked to work.';
const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);

function goodModel(overrides: Record<string, unknown> = {}): GenerateResult {
  return {
    text: JSON.stringify({
      heard_text: TARGET,
      words_to_practice: [],
      praise: 'You read every word clearly and calmly.',
      one_tip: 'Try “again” once more, slowly.',
      fluency: 'steady',
      ...overrides,
    }),
  };
}

function makeFake(handler: (request: GenerateRequest) => GenerateResult | Promise<GenerateResult>) {
  const calls: GenerateRequest[] = [];
  const generate: GenerateFn = async (request) => {
    calls.push(request);
    return handler(request);
  };
  return { generate, calls };
}

function postBody(body: unknown, ip = '203.0.113.10'): Request {
  return new Request('https://readwith.example/api/coach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': ip },
    body: JSON.stringify(body),
  });
}

function setup(env: Partial<CoachEnv> = {}) {
  const kv = new MemoryKV();
  const fullEnv: CoachEnv = { GEMINI_API_KEY: 'test-key-not-a-real-secret', READWITH_KV: kv, ...env };
  return { kv, env: fullEnv, deps: { now: () => NOW } };
}

async function readBody<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

describe('POST /api/coach — happy paths', () => {
  it('returns a schema-shaped coaching answer for a typed reading', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => goodModel());
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: TARGET, lang: 'en', level: 2 }), env, {
      ...deps,
      generate,
    });
    expect(response.status).toBe(200);
    const body = await readBody<CoachSuccess>(response);
    expect(body.words_total).toBe(10);
    expect(body.words_read_correctly).toBe(10);
    expect(body.words_to_practice).toEqual([]);
    expect(body.praise).toContain('every word');
    expect(body.one_tip).toContain('again');
    expect(body.fluency).toBe('steady');
    expect(body.meta.model).toBe('gemini-3.5-flash-lite');
    expect(body.meta.cached).toBe(false);
    expect(body.meta.fallbacks).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBe('gemini-3.5-flash-lite');
    expect(calls[0]!.prompt).toContain(TARGET);
    expect(calls[0]!.audio).toBeUndefined();
  });

  it('resolves targetId from the content bank', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => goodModel({ heard_text: 'The bus was late so I walked to work.' }));
    const response = await handleCoach(
      postBody({ targetId: 'en-l1-everyday-01', transcript: 'The bus was late so I walked to work.', lang: 'en' }),
      env,
      { ...deps, generate },
    );
    expect(response.status).toBe(200);
    const body = await readBody<CoachSuccess>(response);
    expect(calls[0]!.prompt).toContain('The bus was late again, so I walked to work.');
    expect(body.words_read_correctly).toBe(9);
    expect(body.words_to_practice).toEqual(['again']);
  });

  it('accepts an audio request and forwards the audio to the model', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => goodModel());
    const audioBase64 = Buffer.alloc(4000, 1).toString('base64');
    const response = await handleCoach(
      postBody({ targetText: TARGET, lang: 'en', audio: { mimeType: 'audio/wav', dataBase64: audioBase64 } }),
      env,
      { ...deps, generate },
    );
    expect(response.status).toBe(200);
    const body = await readBody<CoachSuccess>(response);
    expect(body.meta.cached).toBe(false);
    expect(calls[0]!.audio?.mimeType).toBe('audio/wav');
    expect(calls[0]!.audio?.dataBase64).toBe(audioBase64);
    // The audio itself never comes back in the response.
    expect(JSON.stringify(body)).not.toContain(audioBase64.slice(0, 40));
  });

  it('returns the language asked for in the prompt', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => goodModel());
    await handleCoach(postBody({ targetText: TARGET, transcript: TARGET, lang: 'ko' }), env, { ...deps, generate });
    expect(calls[0]!.prompt).toContain('in Korean');
  });
});

describe('model fallback chain', () => {
  it('moves to the next model on 429', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake((request) => {
      if (request.model === 'gemini-3.5-flash-lite') {
        throw Object.assign(new Error('Resource has been exhausted (429)'), { status: 429 });
      }
      return goodModel();
    });
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: TARGET }), env, { ...deps, generate });
    expect(response.status).toBe(200);
    const body = await readBody<CoachSuccess>(response);
    expect(body.meta.model).toBe('gemini-3.1-flash-lite');
    expect(body.meta.fallbacks).toBe(1);
    expect(calls.map((c) => c.model)).toEqual(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
  });

  it('moves to the next model on 503', async () => {
    const { env, deps } = setup();
    const { generate } = makeFake((request) => {
      if (request.model === 'gemini-3.5-flash-lite' || request.model === 'gemini-3.1-flash-lite') {
        throw Object.assign(new Error('Service unavailable 503'), { status: 503 });
      }
      return goodModel();
    });
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: TARGET }), env, { ...deps, generate });
    expect(response.status).toBe(200);
    const body = await readBody<CoachSuccess>(response);
    expect(body.meta.model).toBe('gemini-3.6-flash');
    expect(body.meta.fallbacks).toBe(2);
  });

  it('turns thinking off for the Hydrogen model', async () => {
    const { env, deps } = setup({ MODEL_CHAIN: 'gemini-4-hydrogen' });
    const { generate, calls } = makeFake(() => goodModel());
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: TARGET }), env, { ...deps, generate });
    expect(response.status).toBe(200);
    expect(calls[0]!.model).toBe('gemini-4-hydrogen');
    expect(calls[0]!.thinkingBudget).toBe(0);
  });

  it('repairs once when the model returns broken JSON, then succeeds', async () => {
    const { env, deps } = setup();
    let call = 0;
    const { generate, calls } = makeFake(() => {
      call += 1;
      return call === 1 ? { text: 'Sorry, here is my answer in prose.' } : goodModel();
    });
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: TARGET }), env, { ...deps, generate });
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.prompt).toContain('could not be used');
    const body = await readBody<CoachSuccess>(response);
    expect(body.meta.fallbacks).toBe(0);
  });

  it('falls back to the next model when repair fails too', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake((request) =>
      request.model === 'gemini-3.5-flash-lite' ? { text: 'not json' } : goodModel(),
    );
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: TARGET }), env, { ...deps, generate });
    expect(response.status).toBe(200);
    const body = await readBody<CoachSuccess>(response);
    expect(body.meta.model).toBe('gemini-3.1-flash-lite');
    expect(body.meta.fallbacks).toBe(1);
    expect(calls.filter((c) => c.model === 'gemini-3.5-flash-lite')).toHaveLength(2);
  });

  it('stops the chain on a bad key (401) instead of trying every model', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => {
      throw Object.assign(new Error('Unauthorized'), { status: 401 });
    });
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: TARGET }), env, { ...deps, generate });
    expect(response.status).toBe(503);
    const body = await readBody<CoachErrorBody>(response);
    expect(body.error.code).toBe('coach_resting');
    expect(calls).toHaveLength(1);
  });

  it('answers honestly with 503 when every model fails (no invented praise)', async () => {
    const { env, deps } = setup();
    const { generate } = makeFake(() => {
      throw Object.assign(new Error('overloaded'), { status: 503 });
    });
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: TARGET }), env, { ...deps, generate });
    expect(response.status).toBe(503);
    const body = await readBody<CoachErrorBody>(response);
    expect(body.error.code).toBe('coach_resting');
    expect(body.error.retry_after_seconds).toBe(30);
  });
});

describe('quotas and cache', () => {
  it('caches a typed-practice answer and serves the repeat without a model call', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => goodModel());
    const body = { targetText: TARGET, transcript: TARGET, lang: 'en', level: 2 };
    const first = await handleCoach(postBody(body), env, { ...deps, generate });
    const second = await handleCoach(postBody(body), env, { ...deps, generate });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(calls).toHaveLength(1);
    const cached = await readBody<CoachSuccess>(second);
    expect(cached.meta.cached).toBe(true);
    expect(cached.meta.model).toBe('cache');
    expect(cached.praise).toBe((await readBody<CoachSuccess>(first)).praise);
  });

  it('never caches an audio answer', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => goodModel());
    const audioBase64 = Buffer.alloc(4000, 2).toString('base64');
    const body = { targetText: TARGET, lang: 'en', audio: { mimeType: 'audio/wav', dataBase64: audioBase64 } };
    await handleCoach(postBody(body), env, { ...deps, generate });
    await handleCoach(postBody(body), env, { ...deps, generate });
    expect(calls).toHaveLength(2);
  });

  it('rate limits one IP per hour', async () => {
    const { env, deps } = setup({ RATE_LIMIT_PER_HOUR: '2' });
    const { generate } = makeFake(() => goodModel());
    const first = await handleCoach(postBody({ targetText: TARGET, transcript: 'one' }), env, { ...deps, generate });
    const second = await handleCoach(postBody({ targetText: TARGET, transcript: 'two' }), env, { ...deps, generate });
    const third = await handleCoach(postBody({ targetText: TARGET, transcript: 'three' }), env, { ...deps, generate });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(429);
    expect(third.headers.get('Retry-After')).toBeTruthy();
    const body = await readBody<CoachErrorBody>(third);
    expect(body.error.code).toBe('rate_limited');
  });

  it('rate limits by IP, not globally', async () => {
    const { env, deps } = setup({ RATE_LIMIT_PER_HOUR: '1' });
    const { generate } = makeFake(() => goodModel());
    const a = await handleCoach(postBody({ targetText: TARGET, transcript: 'one' }, '198.51.100.1'), env, { ...deps, generate });
    const b = await handleCoach(postBody({ targetText: TARGET, transcript: 'one' }, '198.51.100.2'), env, { ...deps, generate });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
  });

  it('stops the model calls when the daily budget is spent and says so', async () => {
    const { env, deps } = setup({ DAILY_BUDGET: '2' });
    const { generate, calls } = makeFake(() => goodModel());
    const r1 = await handleCoach(postBody({ targetText: TARGET, transcript: 'first try' }), env, { ...deps, generate });
    const r2 = await handleCoach(postBody({ targetText: TARGET, transcript: 'second try' }), env, { ...deps, generate });
    const r3 = await handleCoach(postBody({ targetText: TARGET, transcript: 'third try' }), env, { ...deps, generate });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(503);
    const body = await readBody<CoachErrorBody>(r3);
    expect(body.error.code).toBe('coach_resting');
    expect(calls).toHaveLength(2);
  });

  it('counts each model call (repair included) against the budget', async () => {
    const { env, deps } = setup({ DAILY_BUDGET: '1' });
    const { generate, calls } = makeFake(() => ({ text: 'broken' }));
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: TARGET }), env, { ...deps, generate });
    expect(response.status).toBe(503);
    expect(calls).toHaveLength(1);
  });

  it('works without a KV binding (in-memory fallback)', async () => {
    const env: CoachEnv = { GEMINI_API_KEY: 'test-key' };
    const { generate } = makeFake(() => goodModel());
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: TARGET }, '192.0.2.99'), env, {
      now: () => NOW,
      generate,
    });
    expect(response.status).toBe(200);
  });
});

describe('request validation', () => {
  it('rejects non-POST methods with 405', async () => {
    const { env } = setup();
    const response = await handleCoach(new Request('https://readwith.example/api/coach'), env);
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('POST');
  });

  it('rejects broken JSON with 400 invalid_json', async () => {
    const { env } = setup();
    const request = new Request('https://readwith.example/api/coach', { method: 'POST', body: '{"targetText":' });
    const response = await handleCoach(request, env);
    expect(response.status).toBe(400);
    expect((await readBody<CoachErrorBody>(response)).error.code).toBe('invalid_json');
  });

  it('rejects a missing input with 400', async () => {
    const { env } = setup();
    const response = await handleCoach(postBody({ targetText: TARGET }), env);
    expect(response.status).toBe(400);
    expect((await readBody<CoachErrorBody>(response)).error.code).toBe('bad_request');
  });

  it('rejects an unknown targetId', async () => {
    const { env } = setup();
    const response = await handleCoach(postBody({ targetId: 'en-l9-nope-99', transcript: 'hi' }), env);
    expect(response.status).toBe(400);
  });

  it('rejects an empty transcript', async () => {
    const { env } = setup();
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: '   ' }), env);
    expect(response.status).toBe(400);
  });

  it('rejects a too-long target sentence', async () => {
    const { env } = setup();
    const response = await handleCoach(postBody({ targetText: 'word '.repeat(60), transcript: 'word' }), env);
    expect(response.status).toBe(400);
  });

  it('rejects an unsupported audio type with 415', async () => {
    const { env } = setup();
    const response = await handleCoach(
      postBody({ targetText: TARGET, audio: { mimeType: 'video/mp4', dataBase64: Buffer.alloc(4000).toString('base64') } }),
      env,
    );
    expect(response.status).toBe(415);
    expect((await readBody<CoachErrorBody>(response)).error.code).toBe('unsupported_audio');
  });

  it('rejects invalid base64 audio', async () => {
    const { env } = setup();
    const response = await handleCoach(postBody({ targetText: TARGET, audio: { mimeType: 'audio/wav', dataBase64: '***' } }), env);
    expect(response.status).toBe(400);
  });

  it('rejects a recording that is too short to hear', async () => {
    const { env } = setup();
    const response = await handleCoach(
      postBody({ targetText: TARGET, audio: { mimeType: 'audio/wav', dataBase64: Buffer.alloc(100).toString('base64') } }),
      env,
    );
    expect(response.status).toBe(400);
    expect((await readBody<CoachErrorBody>(response)).error.code).toBe('audio_too_short');
  });

  it('rejects audio over the size limit with 413', async () => {
    const { env } = setup();
    const big = 'A'.repeat(2_100_000);
    const response = await handleCoach(postBody({ targetText: TARGET, audio: { mimeType: 'audio/wav', dataBase64: big } }), env);
    expect(response.status).toBe(413);
    expect((await readBody<CoachErrorBody>(response)).error.code).toBe('payload_too_large');
  });

  it('reports 503 coach_unconfigured when the server secret is missing', async () => {
    const { env, deps } = setup({ GEMINI_API_KEY: undefined });
    const response = await handleCoach(postBody({ targetText: TARGET, transcript: TARGET }), env, deps);
    expect(response.status).toBe(503);
    expect((await readBody<CoachErrorBody>(response)).error.code).toBe('coach_unconfigured');
  });
});
