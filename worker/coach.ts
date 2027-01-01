import {
  ALLOWED_AUDIO_MIME,
  LANGS,
  MAX_AUDIO_BYTES,
  MAX_BODY_BYTES,
  MAX_TARGET_CHARS,
  MAX_TRANSCRIPT_CHARS,
  MIN_AUDIO_BYTES,
  MIN_TARGET_CHARS,
  type CoachErrorBody,
  type CoachErrorCode,
  type CoachResult,
  type CoachSuccess,
  type Lang,
} from '../shared/types';
import { splitDisplayWords } from '../shared/alignment';
import { findParagraph } from './catalog';
import { buildCoachPrompt, buildRepairPrompt, finalizeCoachResult, validateModelOutput } from './evaluate';
import {
  createGeminiGenerator,
  errorStatus,
  isRetryableStatus,
  type GenerateFn,
  type GenerateResult,
  type ModelAttemptFailure,
} from './gemini';
import {
  CACHE_TTL_SECONDS,
  DEFAULT_DAILY_BUDGET,
  DEFAULT_RATE_LIMIT_PER_HOUR,
  MemoryKV,
  hitRateLimit,
  parseIntOr,
  readJson,
  takeBudget,
  writeJson,
  type KVLike,
} from './limits';
import { resolveModelChain } from './models';

export interface CoachEnv {
  GEMINI_API_KEY?: string;
  READWITH_KV?: KVLike;
  DAILY_BUDGET?: string;
  RATE_LIMIT_PER_HOUR?: string;
  MODEL_CHAIN?: string;
}

export interface CoachDeps {
  /** Injected in tests; production builds the real @google/genai generator. */
  generate?: GenerateFn;
  now?: () => number;
  kv?: KVLike;
}

const PROMPT_VERSION = 'coach-v1';
const MAX_TARGET_WORDS = 40;
const MAX_RECENT_WORDS = 10;

// Used only when no KV namespace is bound (unit tests, bare local dev).
const fallbackKv = new MemoryKV();

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

function errorResponse(
  status: number,
  code: CoachErrorCode,
  message: string,
  options: { retryAfterSeconds?: number; headers?: Record<string, string> } = {},
): Response {
  const body: CoachErrorBody = {
    error: {
      code,
      message,
      ...(options.retryAfterSeconds !== undefined ? { retry_after_seconds: options.retryAfterSeconds } : {}),
    },
  };
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.retryAfterSeconds !== undefined) headers['Retry-After'] = String(options.retryAfterSeconds);
  return jsonResponse(body, status, headers);
}

interface AudioInput {
  mimeType: string;
  dataBase64: string;
  bytes: number;
}

interface ValidatedRequest {
  targetText: string;
  targetId?: string;
  lang: Lang;
  level?: number;
  recentWords: string[];
  mode: 'audio' | 'text';
  audio?: AudioInput;
  transcript?: string;
}

type ParseOutcome =
  | { ok: true; value: ValidatedRequest }
  | { ok: false; response: Response };

function bad(code: CoachErrorCode, message: string, status = 400): ParseOutcome {
  return { ok: false, response: errorResponse(status, code, message) };
}

function estimateBase64Bytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

function parseCoachBody(rawBody: string): ParseOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return bad('invalid_json', 'Request body must be JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return bad('bad_request', 'Request body must be a JSON object.');
  }
  const body = parsed as Record<string, unknown>;

  // ---- target sentence: from the paragraph bank or supplied directly --------
  let targetText: string;
  let targetId: string | undefined;
  if (typeof body.targetId === 'string' && body.targetId.length > 0) {
    const paragraph = findParagraph(body.targetId);
    if (!paragraph) return bad('bad_request', 'Unknown targetId.');
    targetText = paragraph.text;
    targetId = paragraph.id;
  } else if (typeof body.targetText === 'string') {
    targetText = body.targetText.replace(/\s+/g, ' ').trim();
  } else {
    return bad('bad_request', 'Provide targetId or targetText.');
  }

  if (targetText.length < MIN_TARGET_CHARS || targetText.length > MAX_TARGET_CHARS) {
    return bad('bad_request', `Target sentence must be ${MIN_TARGET_CHARS}-${MAX_TARGET_CHARS} characters.`);
  }
  const targetWords = splitDisplayWords(targetText);
  if (targetWords.length < 1 || targetWords.length > MAX_TARGET_WORDS) {
    return bad('bad_request', `Target sentence must have 1-${MAX_TARGET_WORDS} words.`);
  }

  // ---- language, level, recent words ---------------------------------------
  const lang: Lang = LANGS.includes(body.lang as Lang) ? (body.lang as Lang) : 'en';
  let level: number | undefined;
  if (typeof body.level === 'number' && Number.isInteger(body.level) && body.level >= 1 && body.level <= 5) {
    level = body.level;
  }
  const recentWords: string[] = Array.isArray(body.recentWords)
    ? body.recentWords
        .filter((w): w is string => typeof w === 'string')
        .map((w) => w.trim().slice(0, 32))
        .filter((w) => w.length > 0)
        .slice(0, MAX_RECENT_WORDS)
    : [];

  // ---- learner input: audio OR transcript ----------------------------------
  if (body.audio !== undefined && body.audio !== null) {
    if (typeof body.audio !== 'object' || Array.isArray(body.audio)) {
      return bad('bad_request', 'audio must be an object with mimeType and dataBase64.');
    }
    const audioObj = body.audio as Record<string, unknown>;
    const mimeType = typeof audioObj.mimeType === 'string' ? audioObj.mimeType.toLowerCase().split(';')[0]!.trim() : '';
    if (!(ALLOWED_AUDIO_MIME as readonly string[]).includes(mimeType)) {
      return bad('unsupported_audio', `Audio type is not supported. Use one of: ${ALLOWED_AUDIO_MIME.join(', ')}.`, 415);
    }
    if (typeof audioObj.dataBase64 !== 'string') {
      return bad('bad_request', 'audio.dataBase64 must be a base64 string.');
    }
    const dataBase64 = audioObj.dataBase64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
    if (dataBase64.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
      return bad('bad_request', 'audio.dataBase64 is not valid base64.');
    }
    const bytes = estimateBase64Bytes(dataBase64);
    if (bytes > MAX_AUDIO_BYTES) {
      return bad('payload_too_large', 'Audio clip is too large. Keep it under 40 seconds.', 413);
    }
    if (bytes < MIN_AUDIO_BYTES) {
      return bad('audio_too_short', 'That recording is too short to hear. Try again and speak for a few seconds.');
    }
    return {
      ok: true,
      value: {
        targetText,
        ...(targetId ? { targetId } : {}),
        lang,
        ...(level !== undefined ? { level } : {}),
        recentWords,
        mode: 'audio',
        audio: { mimeType, dataBase64, bytes },
      },
    };
  }

  if (typeof body.transcript === 'string') {
    const transcript = body.transcript.replace(/\s+/g, ' ').trim();
    if (transcript.length === 0) {
      return bad('bad_request', 'Type the words you read, or send a recording.');
    }
    if (transcript.length > MAX_TRANSCRIPT_CHARS) {
      return bad('bad_request', `Transcript must be at most ${MAX_TRANSCRIPT_CHARS} characters.`);
    }
    return {
      ok: true,
      value: {
        targetText,
        ...(targetId ? { targetId } : {}),
        lang,
        ...(level !== undefined ? { level } : {}),
        recentWords,
        mode: 'text',
        transcript,
      },
    };
  }

  return bad('bad_request', 'Send either audio or a transcript.');
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function clientIp(request: Request): string {
  const direct = request.headers.get('cf-connecting-ip');
  if (direct) return direct;
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]!.trim();
  return 'local';
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.name || 'Error';
  return 'UnknownError';
}

function logCoach(entry: Record<string, unknown>): void {
  // Metadata only. Never the key, the audio, the transcript or the target text.
  console.log(JSON.stringify({ event: 'coach', ...entry }));
}

/**
 * POST /api/coach
 * Body: { targetId? | targetText, lang?, level?, recentWords?, audio? | transcript? }
 * 200: CoachSuccess  4xx/5xx: CoachErrorBody
 */
export async function handleCoach(request: Request, env: CoachEnv, deps: CoachDeps = {}): Promise<Response> {
  const now = deps.now ?? (() => Date.now());
  const startedAt = now();

  if (request.method !== 'POST') {
    return errorResponse(405, 'method_not_allowed', 'Use POST.', { headers: { Allow: 'POST' } });
  }

  const declaredLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return errorResponse(413, 'payload_too_large', 'Request is too large.');
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return errorResponse(400, 'bad_request', 'Could not read the request body.');
  }
  const bodyBytes = new TextEncoder().encode(rawBody).length;
  if (bodyBytes > MAX_BODY_BYTES) {
    return errorResponse(413, 'payload_too_large', 'Request is too large.');
  }

  const parsed = parseCoachBody(rawBody);
  if (!parsed.ok) return parsed.response;
  const input = parsed.value;

  const kv: KVLike = deps.kv ?? env.READWITH_KV ?? fallbackKv;
  const rateLimit = parseIntOr(env.RATE_LIMIT_PER_HOUR, DEFAULT_RATE_LIMIT_PER_HOUR);
  const dailyBudget = parseIntOr(env.DAILY_BUDGET, DEFAULT_DAILY_BUDGET);

  // ---- 1. per-IP hourly rate limit -----------------------------------------
  try {
    const limit = await hitRateLimit(kv, clientIp(request), rateLimit, now());
    if (!limit.allowed) {
      logCoach({ outcome: 'rate_limited', mode: input.mode, request_bytes: bodyBytes });
      return errorResponse(429, 'rate_limited', 'The coach needs a short rest. Please try again a little later.', {
        retryAfterSeconds: limit.retryAfterSeconds,
      });
    }
  } catch (error) {
    console.error(JSON.stringify({ event: 'coach', outcome: 'kv_error', stage: 'rate_limit', error: describeError(error) }));
  }

  // ---- 2. response cache (typed practice only; audio answers are never kept)
  let cacheKey: string | null = null;
  if (input.mode === 'text') {
    try {
      cacheKey = await sha256Hex(
        JSON.stringify({
          v: PROMPT_VERSION,
          target: input.targetText,
          lang: input.lang,
          level: input.level ?? null,
          transcript: input.transcript,
          recentWords: input.recentWords,
        }),
      );
      const cached = await readJson<CoachResult>(kv, `cache:${cacheKey}`);
      if (cached) {
        const elapsed = now() - startedAt;
        logCoach({ outcome: 'ok', mode: 'text', cached: true, latency_ms: elapsed, words_total: cached.words_total, words_read_correctly: cached.words_read_correctly });
        const body: CoachSuccess = {
          ...cached,
          meta: { model: 'cache', cached: true, latency_ms: elapsed, fallbacks: 0 },
        };
        return jsonResponse(body, 200);
      }
    } catch (error) {
      cacheKey = null;
      console.error(JSON.stringify({ event: 'coach', outcome: 'kv_error', stage: 'cache_read', error: describeError(error) }));
    }
  }

  // ---- 3. API key must be a server-side secret -----------------------------
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    logCoach({ outcome: 'unconfigured', mode: input.mode });
    return errorResponse(503, 'coach_unconfigured', 'The coach is not set up on this server yet.');
  }
  const generate: GenerateFn = deps.generate ?? createGeminiGenerator(apiKey);

  // ---- 4. model chain with fallback + repair --------------------------------
  const chain = resolveModelChain(env.MODEL_CHAIN);
  const basePrompt = buildCoachPrompt({
    target: input.targetText,
    lang: input.lang,
    ...(input.level !== undefined ? { level: input.level } : {}),
    recentWords: input.recentWords,
    mode: input.mode,
    ...(input.transcript !== undefined ? { transcript: input.transcript } : {}),
  });
  const audioPayload = input.audio ? { mimeType: input.audio.mimeType, dataBase64: input.audio.dataBase64 } : undefined;

  const attempts: ModelAttemptFailure[] = [];
  let result: CoachResult | null = null;
  let usedModel: string | null = null;
  let triedModels = 0;
  let budgetExhausted = false;

  for (const spec of chain) {
    if (input.mode === 'audio' && !spec.supportsAudio) continue;
    triedModels += 1;

    const callModel = async (prompt: string): Promise<GenerateResult | null> => {
      try {
        const budget = await takeBudget(kv, now(), dailyBudget);
        if (!budget.allowed) {
          budgetExhausted = true;
          return null;
        }
      } catch (error) {
        console.error(JSON.stringify({ event: 'coach', outcome: 'kv_error', stage: 'budget', error: describeError(error) }));
      }
      return generate({
        model: spec.model,
        prompt,
        ...(audioPayload ? { audio: audioPayload } : {}),
        ...(spec.thinkingBudget !== undefined ? { thinkingBudget: spec.thinkingBudget } : {}),
      });
    };

    try {
      let reply = await callModel(basePrompt);
      if (reply === null) break;

      let validation = validateModelOutput(reply.text);
      if (!validation.ok) {
        // One repair attempt on the same model, then fall through to the next.
        const repaired = await callModel(buildRepairPrompt(basePrompt, validation.reason));
        if (repaired === null) break;
        validation = validateModelOutput(repaired.text);
      }

      if (!validation.ok) {
        attempts.push({ model: spec.model, stage: 'validation', reason: validation.reason });
        continue;
      }

      result = finalizeCoachResult(validation.value, input.targetText, input.lang);
      usedModel = spec.model;
      break;
    } catch (error) {
      const status = errorStatus(error);
      attempts.push({ model: spec.model, stage: 'request', ...(status !== undefined ? { status } : {}), reason: describeError(error) });
      if (!isRetryableStatus(status)) break;
    }
  }

  const elapsed = now() - startedAt;

  if (budgetExhausted && result === null) {
    logCoach({ outcome: 'budget_exhausted', mode: input.mode, latency_ms: elapsed, attempts: attempts.length });
    return errorResponse(503, 'coach_resting', 'The coach has helped as many people as it can today. Please come back tomorrow.', {
      retryAfterSeconds: 3600,
    });
  }

  if (result === null || usedModel === null) {
    logCoach({
      outcome: 'unavailable',
      mode: input.mode,
      latency_ms: elapsed,
      attempts: attempts.map((a) => ({ model: a.model, stage: a.stage, status: a.status ?? null })),
    });
    return errorResponse(503, 'coach_resting', 'The coach is taking a short break. Please try again in a moment.', {
      retryAfterSeconds: 30,
    });
  }

  // ---- 5. cache the typed-practice result (not audio) ----------------------
  if (input.mode === 'text' && cacheKey) {
    try {
      await writeJson(kv, `cache:${cacheKey}`, result, CACHE_TTL_SECONDS);
    } catch (error) {
      console.error(JSON.stringify({ event: 'coach', outcome: 'kv_error', stage: 'cache_write', error: describeError(error) }));
    }
  }

  const body: CoachSuccess = {
    ...result,
    meta: {
      model: usedModel,
      cached: false,
      latency_ms: elapsed,
      fallbacks: Math.max(0, triedModels - 1),
    },
  };

  logCoach({
    outcome: 'ok',
    mode: input.mode,
    model: usedModel,
    cached: false,
    fallbacks: body.meta.fallbacks,
    latency_ms: elapsed,
    attempts: attempts.map((a) => ({ model: a.model, stage: a.stage, status: a.status ?? null })),
    words_total: result.words_total,
    words_read_correctly: result.words_read_correctly,
    request_bytes: bodyBytes,
    lang: input.lang,
  });

  return jsonResponse(body, 200);
}
