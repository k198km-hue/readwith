/**
 * Live smoke test against the real Gemini API (free tier).
 * Skipped unless LIVE_GEMINI=1 and GEMINI_API_KEY is set (the key is read from
 * the environment only; it never appears in code, logs or assertions).
 *
 *   LIVE_GEMINI=1 npm run test:live
 *   LIVE_AUDIO_PATH=/path/to/sample.mp3 LIVE_GEMINI=1 npm run test:live
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { handleCoach, type CoachEnv } from '../worker/coach';
import { MemoryKV } from '../worker/limits';
import type { CoachSuccess } from '../shared/types';

const LIVE = process.env.LIVE_GEMINI === '1' && Boolean(process.env.GEMINI_API_KEY);
const TARGET = 'The bus was late again, so I walked to work.';
const AUDIO_PATH = process.env.LIVE_AUDIO_PATH ?? '';

function liveEnv(): CoachEnv {
  return { GEMINI_API_KEY: process.env.GEMINI_API_KEY, READWITH_KV: new MemoryKV() };
}

function post(body: unknown): Request {
  return new Request('https://readwith.example/api/coach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.77' },
    body: JSON.stringify(body),
  });
}

describe.skipIf(!LIVE)('live Gemini smoke — real @google/genai call', () => {
  it('text mode: schema-valid coaching JSON comes back from the real model', async () => {
    const started = Date.now();
    const response = await handleCoach(
      post({ targetText: TARGET, transcript: 'The bus was late so I walked to work.', lang: 'en', level: 2 }),
      liveEnv(),
    );
    const elapsed = Date.now() - started;
    const body = (await response.json()) as CoachSuccess;
    console.log(
      `[live text] status=${response.status} model=${body.meta?.model} latency=${elapsed}ms total=${body.words_total} correct=${body.words_read_correctly} practice=${JSON.stringify(body.words_to_practice)}`,
    );
    expect(response.status).toBe(200);
    expect(body.meta.model).not.toBe('cache');
    expect(body.words_total).toBe(10);
    // The transcript skipped "again": deterministic alignment must find it.
    expect(body.words_to_practice).toContain('again');
    expect(body.praise.length).toBeGreaterThan(5);
    expect(body.one_tip.length).toBeGreaterThan(5);
    expect(['slow and careful', 'steady', 'fluent']).toContain(body.fluency);
  }, 60_000);

  it('Korean text mode answers in Korean praise and tip', async () => {
    const target = '회의가 목요일 오후로 옮겨져서 보고서를 마칠 시간이 생겼다.';
    const response = await handleCoach(
      post({ targetText: target, transcript: '회의가 목요일 오후로 옮겨져서 보고서를 마칠 시간이 생겼다', lang: 'ko', level: 3 }),
      liveEnv(),
    );
    const body = (await response.json()) as CoachSuccess;
    console.log(
      `[live ko] status=${response.status} model=${body.meta?.model} total=${body.words_total} correct=${body.words_read_correctly}`,
    );
    expect(response.status).toBe(200);
    expect(body.praise).toMatch(/[가-힣]/);
    expect(body.one_tip).toMatch(/[가-힣]/);
  }, 60_000);

  it.skipIf(!AUDIO_PATH || !existsSync(AUDIO_PATH))(
    'audio mode: a real recording is transcribed and judged by the real model',
    async () => {
      const audioBase64 = readFileSync(AUDIO_PATH).toString('base64');
      const response = await handleCoach(
        post({
          targetText: TARGET,
          lang: 'en',
          level: 2,
          audio: { mimeType: 'audio/mpeg', dataBase64: audioBase64 },
        }),
        liveEnv(),
      );
      const body = (await response.json()) as CoachSuccess;
      console.log(
        `[live audio] status=${response.status} model=${body.meta?.model} latency=${body.meta?.latency_ms}ms total=${body.words_total} correct=${body.words_read_correctly} heard="${(body.heard_text ?? '').slice(0, 80)}"`,
      );
      expect(response.status).toBe(200);
      expect(body.meta.cached).toBe(false);
      expect(body.words_total).toBe(10);
      expect(body.heard_text.length).toBeGreaterThan(0);
      expect(body.words_read_correctly).toBeGreaterThanOrEqual(5);
    },
    60_000,
  );
});
