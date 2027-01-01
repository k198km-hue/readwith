import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/index';
import {
  buildSnapPrompt,
  finalizeDisclaimer,
  finalizeSnapResult,
  handleSnap,
  looksLikeImage,
  sanitizeSnapWords,
  validateSnapOutput,
  type SnapEnv,
} from '../worker/snap';
import type { GenerateFn, GenerateRequest, GenerateResult } from '../worker/gemini';
import { MemoryKV, type KVLike } from '../worker/limits';
import type { CoachErrorBody, SnapSuccess } from '../shared/types';

const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const GOOD_DISCLAIMER = 'This is reading help, not medical, legal or money advice.';

function imageBytes(mime: 'image/jpeg' | 'image/png' | 'image/webp', totalBytes = 4000): Uint8Array {
  const buf = Buffer.alloc(totalBytes, 0);
  if (mime === 'image/jpeg') {
    buf[0] = 0xff;
    buf[1] = 0xd8;
    buf[2] = 0xff;
  } else if (mime === 'image/png') {
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  } else {
    Buffer.from('RIFF', 'ascii').copy(buf, 0);
    Buffer.from('WEBP', 'ascii').copy(buf, 8);
  }
  return buf;
}

function imageBase64(mime: 'image/jpeg' | 'image/png' | 'image/webp', totalBytes = 4000): string {
  return Buffer.from(imageBytes(mime, totalBytes)).toString('base64');
}

function goodModel(overrides: Record<string, unknown> = {}): GenerateResult {
  return {
    text: JSON.stringify({
      summary: 'A housing office letter asks for two missing papers by January 15.',
      words: [
        { word: 'renewal', meaning_simple: 'Starting something again for a new period.', example_short: 'My bus pass renewal is ready.' },
        { word: 'missing', meaning_simple: 'Not there yet.', example_short: 'One paper is missing.' },
      ],
      disclaimer: GOOD_DISCLAIMER,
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

class RecordingKV implements KVLike {
  readonly inner = new MemoryKV();
  readonly puts: Array<{ key: string; value: string }> = [];

  async get(key: string): Promise<string | null> {
    return this.inner.get(key);
  }

  async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    this.puts.push({ key, value });
    return this.inner.put(key, value, options);
  }
}

function postBody(body: unknown, ip = '203.0.113.20', method = 'POST'): Request {
  return new Request('https://readwith.example/api/snap', {
    method,
    headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': ip },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });
}

function snapBody(overrides: Record<string, unknown> = {}) {
  return {
    image: { mimeType: 'image/jpeg', dataBase64: imageBase64('image/jpeg') },
    lang: 'en',
    ...overrides,
  };
}

function setup(env: Partial<SnapEnv> = {}) {
  const kv = new RecordingKV();
  const fullEnv: SnapEnv = { GEMINI_API_KEY: 'test-key-not-a-real-secret', READWITH_KV: kv, ...env };
  return { kv, env: fullEnv, deps: { now: () => NOW } };
}

async function readBody<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /api/snap — happy paths', () => {
  it('reads one photo into a summary and up to six words', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => goodModel());
    const response = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const body = await readBody<SnapSuccess>(response);
    expect(body.summary).toContain('housing office letter');
    expect(body.words).toHaveLength(2);
    expect(body.words[0]).toEqual({
      word: 'renewal',
      meaning_simple: 'Starting something again for a new period.',
      example_short: 'My bus pass renewal is ready.',
    });
    expect(body.found).toBe(true);
    expect(body.disclaimer).toBe(GOOD_DISCLAIMER);
    expect(body.meta.model).toBe('gemini-3.5-flash-lite');
    expect(body.meta.fallbacks).toBe(0);

    // The photo goes to the model exactly once, with the snap task and schema.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.task).toBe('snap');
    expect(calls[0]!.image).toEqual({ mimeType: 'image/jpeg', dataBase64: imageBase64('image/jpeg') });
    expect(calls[0]!.audio).toBeUndefined();
    expect(calls[0]!.prompt).toContain('Write everything in English');
    expect(calls[0]!.prompt).toContain('not medical, legal or money advice');
  });

  it('never sends the photo back in the response', async () => {
    const { env, deps } = setup();
    const { generate } = makeFake(() => goodModel());
    const base64 = imageBase64('image/png');
    const response = await handleSnap(
      postBody(snapBody({ image: { mimeType: 'image/png', dataBase64: base64 } })),
      env,
      { ...deps, generate },
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(base64.slice(0, 40));
    expect(text).not.toContain('dataBase64');
  });

  it('asks for the reader’s language in the prompt', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => goodModel());
    await handleSnap(postBody(snapBody({ lang: 'ko' })), env, { ...deps, generate });
    expect(calls[0]!.prompt).toContain('Write everything in Korean');
    await handleSnap(postBody(snapBody({ lang: 'es' })), env, { ...deps, generate });
    expect(calls[1]!.prompt).toContain('Write everything in Spanish');
  });

  it('accepts PNG and WebP photos and defaults an unknown language to English', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => goodModel());
    for (const mime of ['image/png', 'image/webp'] as const) {
      const response = await handleSnap(
        postBody(snapBody({ lang: 'fr', image: { mimeType: mime, dataBase64: imageBase64(mime) } })),
        env,
        { ...deps, generate },
      );
      expect(response.status).toBe(200);
    }
    expect(calls[0]!.prompt).toContain('Write everything in English');
    expect(calls[0]!.image?.mimeType).toBe('image/png');
    expect(calls[1]!.image?.mimeType).toBe('image/webp');
  });

  it('strips a data-URL prefix from the photo', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => goodModel());
    const base64 = imageBase64('image/jpeg');
    const response = await handleSnap(
      postBody(snapBody({ image: { mimeType: 'image/jpeg', dataBase64: `data:image/jpeg;base64,${base64}` } })),
      env,
      { ...deps, generate },
    );
    expect(response.status).toBe(200);
    expect(calls[0]!.image?.dataBase64).toBe(base64);
  });

  it('returns found:false with an empty list when the photo has no readable words', async () => {
    const { env, deps } = setup();
    const { generate } = makeFake(() =>
      goodModel({ summary: 'No readable text was found in this photo.', words: [], disclaimer: GOOD_DISCLAIMER }),
    );
    const response = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(response.status).toBe(200);
    const body = await readBody<SnapSuccess>(response);
    expect(body.found).toBe(false);
    expect(body.words).toEqual([]);
    expect(body.summary).toContain('No readable text');
  });

  it('keeps at most six words and drops repeats', async () => {
    const { env, deps } = setup();
    const many = Array.from({ length: 9 }, (_, i) => ({
      word: i === 1 ? 'Renewal' : `word${i}`,
      meaning_simple: `meaning ${i}`,
      example_short: `example ${i}`,
    }));
    many[1]!.word = 'renewal';
    many[0]!.word = 'renewal';
    const { generate } = makeFake(() => goodModel({ words: many }));
    const response = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(response.status).toBe(200);
    const body = await readBody<SnapSuccess>(response);
    expect(body.words).toHaveLength(6);
    expect(body.words[0]!.word).toBe('renewal');
    expect(new Set(body.words.map((w) => w.word.toLowerCase())).size).toBe(6);
  });
});

describe('privacy — the photo is never stored, cached or logged', () => {
  it('writes no cache entry and no photo into KV: only the rate limit and the shared budget key', async () => {
    const { env, deps, kv } = setup();
    const { generate, calls } = makeFake(() => goodModel());
    const base64 = imageBase64('image/jpeg');
    await handleSnap(postBody(snapBody({ image: { mimeType: 'image/jpeg', dataBase64: base64 } })), env, {
      ...deps,
      generate,
    });
    // Same photo again → still a fresh model call (photos are not cached).
    await handleSnap(postBody(snapBody({ image: { mimeType: 'image/jpeg', dataBase64: base64 } })), env, {
      ...deps,
      generate,
    });
    expect(calls).toHaveLength(2);
    const cachePuts = kv.puts.filter((p) => p.key.startsWith('cache:'));
    expect(cachePuts).toEqual([]);
    const budgetPuts = kv.puts.filter((p) => p.key.startsWith('budget:'));
    expect(budgetPuts.map((p) => p.key)).toEqual(['budget:2027-01-01', 'budget:2027-01-01']);
    expect(budgetPuts.map((p) => p.value)).toEqual(['1', '2']);
    for (const put of kv.puts) {
      expect(put.key.startsWith('rl:') || put.key.startsWith('budget:')).toBe(true);
      expect(put.value.startsWith('{')).toBe(false);
      expect(put.value).not.toContain(base64.slice(0, 24));
    }
  });

  it('logs counts and timings only — never the photo, the summary or the words', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
    const { env, deps } = setup();
    const { generate } = makeFake(() => goodModel());
    const base64 = imageBase64('image/jpeg');
    await handleSnap(postBody(snapBody({ image: { mimeType: 'image/jpeg', dataBase64: base64 } })), env, {
      ...deps,
      generate,
    });
    expect(lines.length).toBeGreaterThan(0);
    const all = lines.join('\n');
    expect(all).toContain('"event":"snap"');
    expect(all).toContain('"outcome":"ok"');
    expect(all).toContain('"image_bytes":4000');
    expect(all).toContain('"words_count":2');
    expect(all).not.toContain(base64.slice(0, 24));
    expect(all).not.toContain('renewal');
    expect(all).not.toContain('housing office letter');
    expect(all).not.toContain('test-key-not-a-real-secret');
  });
});

describe('input validation', () => {
  it('rejects anything but POST with 405', async () => {
    const { env } = setup();
    const response = await handleSnap(postBody({}, '203.0.113.20', 'GET'), env);
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('POST');
  });

  it('rejects a non-JSON body and a non-object body', async () => {
    const { env } = setup();
    const bad = await handleSnap(
      new Request('https://readwith.example/api/snap', { method: 'POST', body: 'not json' }),
      env,
    );
    expect(bad.status).toBe(400);
    expect((await readBody<CoachErrorBody>(bad)).error.code).toBe('invalid_json');

    const arr = await handleSnap(postBody([1, 2, 3]), env);
    expect(arr.status).toBe(400);
    expect((await readBody<CoachErrorBody>(arr)).error.code).toBe('bad_request');
  });

  it('rejects an unsupported image type with 415', async () => {
    const { env } = setup();
    const response = await handleSnap(
      postBody(snapBody({ image: { mimeType: 'image/gif', dataBase64: imageBase64('image/png') } })),
      env,
    );
    expect(response.status).toBe(415);
    expect((await readBody<CoachErrorBody>(response)).error.code).toBe('unsupported_image');
  });

  it('rejects a file whose bytes do not match the claimed image type', async () => {
    const { env } = setup();
    const response = await handleSnap(
      postBody(snapBody({ image: { mimeType: 'image/png', dataBase64: imageBase64('image/jpeg') } })),
      env,
    );
    expect(response.status).toBe(415);
    expect((await readBody<CoachErrorBody>(response)).error.code).toBe('unsupported_image');
  });

  it('rejects a photo over 1.5 MB with 413', async () => {
    const { env } = setup();
    const { generate, calls } = makeFake(() => goodModel());
    const big = imageBase64('image/jpeg', 1_500_001);
    const response = await handleSnap(
      postBody(snapBody({ image: { mimeType: 'image/jpeg', dataBase64: big } })),
      env,
      { generate },
    );
    expect(response.status).toBe(413);
    expect((await readBody<CoachErrorBody>(response)).error.code).toBe('payload_too_large');
    expect(calls).toHaveLength(0);
  });

  it('rejects an empty or tiny photo and bad base64', async () => {
    const { env } = setup();
    const tiny = await handleSnap(
      postBody(snapBody({ image: { mimeType: 'image/jpeg', dataBase64: imageBase64('image/jpeg', 100) } })),
      env,
    );
    expect(tiny.status).toBe(400);
    expect((await readBody<CoachErrorBody>(tiny)).error.code).toBe('bad_request');

    const junk = await handleSnap(
      postBody(snapBody({ image: { mimeType: 'image/jpeg', dataBase64: '!!!!not-base64!!!!' } })),
      env,
    );
    expect(junk.status).toBe(400);
    expect((await readBody<CoachErrorBody>(junk)).error.code).toBe('bad_request');

    const missing = await handleSnap(postBody({ lang: 'en' }), env);
    expect(missing.status).toBe(400);
  });

  it('recognises the three allowed image signatures', () => {
    expect(looksLikeImage(imageBase64('image/jpeg'), 'image/jpeg')).toBe(true);
    expect(looksLikeImage(imageBase64('image/png'), 'image/png')).toBe(true);
    expect(looksLikeImage(imageBase64('image/webp'), 'image/webp')).toBe(true);
    expect(looksLikeImage(imageBase64('image/jpeg'), 'image/png')).toBe(false);
    expect(looksLikeImage(imageBase64('image/png'), 'image/jpeg')).toBe(false);
    expect(looksLikeImage(imageBase64('image/png'), 'image/webp')).toBe(false);
    expect(looksLikeImage('AAAA', 'image/jpeg')).toBe(false);
  });

  it('returns 503 snap_unconfigured when no key is set', async () => {
    const { env, deps } = setup({ GEMINI_API_KEY: undefined });
    const response = await handleSnap(postBody(snapBody()), env, deps);
    expect(response.status).toBe(503);
    expect((await readBody<CoachErrorBody>(response)).error.code).toBe('snap_unconfigured');
  });
});

describe('free-tier protection', () => {
  it('shares the per-IP hourly rate limit', async () => {
    const { env, deps } = setup({ RATE_LIMIT_PER_HOUR: '1' });
    const { generate, calls } = makeFake(() => goodModel());
    const first = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(first.status).toBe(200);
    const second = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(second.status).toBe(429);
    expect(second.headers.get('Retry-After')).toBeTruthy();
    expect((await readBody<CoachErrorBody>(second)).error.code).toBe('rate_limited');
    expect(calls).toHaveLength(1);
  });

  it('uses the shared daily budget key and stops when it is spent', async () => {
    const { env, deps, kv } = setup({ DAILY_BUDGET: '1' });
    const { generate, calls } = makeFake(() => goodModel());
    const first = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(first.status).toBe(200);
    expect(kv.puts.some((p) => p.key === 'budget:2027-01-01' && p.value === '1')).toBe(true);
    const second = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(second.status).toBe(503);
    expect((await readBody<CoachErrorBody>(second)).error.code).toBe('snap_resting');
    expect(second.headers.get('Retry-After')).toBe('3600');
    expect(calls).toHaveLength(1);
  });

  it('does not charge the budget for input the server rejects', async () => {
    const { env, deps, kv } = setup();
    await handleSnap(postBody(snapBody({ image: { mimeType: 'image/gif', dataBase64: 'AAAA' } })), env, deps);
    expect(kv.puts.filter((p) => p.key.startsWith('budget:'))).toEqual([]);
  });
});

describe('model fallback chain and repair', () => {
  it('moves to the next model on 429', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake((request) => {
      if (request.model === 'gemini-3.5-flash-lite') {
        throw Object.assign(new Error('rate limited 429'), { status: 429 });
      }
      return goodModel();
    });
    const response = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(response.status).toBe(200);
    const body = await readBody<SnapSuccess>(response);
    expect(body.meta.model).toBe('gemini-3.1-flash-lite');
    expect(body.meta.fallbacks).toBe(1);
    expect(calls.map((c) => c.model)).toEqual(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
  });

  it('repairs once on the same model when the reply is not usable', async () => {
    const { env, deps } = setup();
    let n = 0;
    const { generate, calls } = makeFake(() => {
      n += 1;
      return n === 1 ? { text: 'sorry, I cannot do that' } : goodModel();
    });
    const response = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.model).toBe('gemini-3.5-flash-lite');
    expect(calls[1]!.prompt).toContain('could not be used');
    const body = await readBody<SnapSuccess>(response);
    expect(body.meta.model).toBe('gemini-3.5-flash-lite');
    expect(body.meta.fallbacks).toBe(0);
  });

  it('returns 503 snap_resting when every model fails validation', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => ({ text: JSON.stringify({ summary: '', words: 'x', disclaimer: 1 }) }));
    const response = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(response.status).toBe(503);
    expect((await readBody<CoachErrorBody>(response)).error.code).toBe('snap_resting');
    // 4 models × (first try + one repair) = 8 calls
    expect(calls).toHaveLength(8);
  });

  it('stops the chain on a bad key (401)', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake(() => {
      throw Object.assign(new Error('unauthorized 401'), { status: 401 });
    });
    const response = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(response.status).toBe(503);
    expect(calls).toHaveLength(1);
  });

  it('passes thinkingBudget 0 to the hydrogen model', async () => {
    const { env, deps } = setup();
    const { generate, calls } = makeFake((request) => {
      if (request.model !== 'gemini-4-hydrogen') throw Object.assign(new Error('down 503'), { status: 503 });
      return goodModel();
    });
    const response = await handleSnap(postBody(snapBody()), env, { ...deps, generate });
    expect(response.status).toBe(200);
    const last = calls[calls.length - 1]!;
    expect(last.model).toBe('gemini-4-hydrogen');
    expect(last.thinkingBudget).toBe(0);
    expect(last.task).toBe('snap');
  });
});

describe('prompt, validation and finalisation', () => {
  it('builds a gentle, schema-bound prompt with no advice', () => {
    const prompt = buildSnapPrompt('en');
    expect(prompt).toContain('Write everything in English');
    expect(prompt).toContain('up to 6 words');
    expect(prompt).toContain('empty words list');
    expect(prompt).toContain('Never guess numbers');
    expect(prompt).toContain('Never shame');
    expect(prompt).toContain('not medical, legal or money advice');
    expect(prompt).toContain('Return ONLY JSON');
    expect(buildSnapPrompt('ko')).toContain('Write everything in Korean');
    expect(buildSnapPrompt('es')).toContain('Write everything in Spanish');
  });

  it('rejects malformed model output with a reason', () => {
    expect(validateSnapOutput('not json').ok).toBe(false);
    expect(validateSnapOutput('[]').ok).toBe(false);
    expect(validateSnapOutput(JSON.stringify({ summary: '', words: [], disclaimer: '' })).ok).toBe(false);
    expect(validateSnapOutput(JSON.stringify({ summary: 'ok', words: 'none', disclaimer: '' })).ok).toBe(false);
    expect(validateSnapOutput(JSON.stringify({ summary: 'ok', words: [], disclaimer: 3 })).ok).toBe(false);
    const shaming = validateSnapOutput(
      JSON.stringify({ summary: 'You made a mistake on this form.', words: [], disclaimer: GOOD_DISCLAIMER }),
    );
    expect(shaming.ok).toBe(false);
  });

  it('accepts an empty word list but rejects a list with no usable words', () => {
    const empty = validateSnapOutput(
      JSON.stringify({ summary: 'No readable text in this photo.', words: [], disclaimer: GOOD_DISCLAIMER }),
    );
    expect(empty.ok).toBe(true);
    const useless = validateSnapOutput(
      JSON.stringify({ summary: 'A sign.', words: [{ word: '', meaning_simple: '' }], disclaimer: GOOD_DISCLAIMER }),
    );
    expect(useless.ok).toBe(false);
  });

  it('approves ```json fenced replies', () => {
    const fenced = '```json\n' + goodModel().text + '\n```';
    const result = validateSnapOutput(fenced);
    expect(result.ok).toBe(true);
  });

  it('trims, caps and filters words', () => {
    const words = sanitizeSnapWords([
      { word: '  bill  ', meaning_simple: '  A paper that asks for money.  ', example_short: 'The bill came today.' },
      { word: 'BILL', meaning_simple: 'duplicate', example_short: '' },
      { word: 'x'.repeat(80), meaning_simple: 'long', example_short: '' },
      { word: 'bad', meaning_simple: 'You are stupid if you miss this.', example_short: '' },
      { word: 'due', meaning_simple: 'y'.repeat(300), example_short: 'z'.repeat(300) },
      42,
      null,
    ]);
    expect(words.map((w) => w.word)).toEqual(['bill', 'x'.repeat(48), 'due']);
    expect(words[0]!.meaning_simple).toBe('A paper that asks for money.');
    expect(words[2]!.meaning_simple.length).toBe(160);
    expect(words[2]!.example_short.length).toBe(160);
  });

  it('keeps a real disclaimer in the right language and otherwise supplies the server line', () => {
    expect(finalizeDisclaimer('Not medical or legal advice.', 'en')).toBe('Not medical or legal advice.');
    expect(finalizeDisclaimer('Esto no es consejo médico.', 'es')).toBe('Esto no es consejo médico.');
    expect(finalizeDisclaimer('의료·법률 조언이 아닙니다.', 'ko')).toBe('의료·법률 조언이 아닙니다.');
    // Wrong language or empty → server's own line
    expect(finalizeDisclaimer('의료 조언이 아닙니다.', 'en')).toContain('not medical, legal or money advice');
    expect(finalizeDisclaimer('', 'ko')).toContain('의료·법률·금전 조언');
    expect(finalizeDisclaimer('You are wrong about this advice.', 'en')).toContain('not medical, legal or money advice');
  });

  it('finalises a result with found flag and disclaimer', () => {
    const result = finalizeSnapResult(
      {
        summary: '  A  bill  for  January.  ',
        words: [{ word: 'due', meaning_simple: 'Needs to be paid by then.', example_short: 'It is due Friday.' }],
        disclaimer: 'nope',
      },
      'en',
    );
    expect(result.summary).toBe('A bill for January.');
    expect(result.found).toBe(true);
    expect(result.disclaimer).toContain('not medical, legal or money advice');
    const none = finalizeSnapResult({ summary: 'Nothing to read.', words: [], disclaimer: GOOD_DISCLAIMER }, 'es');
    expect(none.found).toBe(false);
    expect(none.words).toEqual([]);
  });
});

describe('worker routing for /api/snap', () => {
  it('routes POST /api/snap to the snap handler', async () => {
    const response = await worker.fetch(
      new Request('https://readwith.example/api/snap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(snapBody()),
      }),
      {} as Parameters<typeof worker.fetch>[1],
    );
    // No key configured in this bare env: the snap handler answers (not the 404 route).
    expect(response.status).toBe(503);
    const body = await readBody<CoachErrorBody>(response);
    expect(body.error.code).toBe('snap_unconfigured');
  });

  it('health reports snap_configured as a boolean only', async () => {
    const response = await worker.fetch(new Request('https://readwith.example/api/health'), {} as Parameters<typeof worker.fetch>[1]);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.version).toBe('0.4.0');
    expect(body.snap_configured).toBe(false);
  });
});
