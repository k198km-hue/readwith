import {
  LANGS,
  MAX_BODY_BYTES,
  MAX_IMAGE_BYTES,
  MAX_SNAP_WORDS,
  MIN_IMAGE_BYTES,
  SNAP_ALLOWED_MIME,
  type CoachErrorBody,
  type CoachErrorCode,
  type Lang,
  type SnapModelOutput,
  type SnapModelWord,
  type SnapSuccess,
} from '../shared/types';
import type { CoachEnv } from './coach';
import { hasShamingLanguage } from './evaluate';
import {
  createGeminiGenerator,
  errorStatus,
  isRetryableStatus,
  type GenerateFn,
  type GenerateResult,
  type ModelAttemptFailure,
} from './gemini';
import {
  DEFAULT_DAILY_BUDGET,
  DEFAULT_RATE_LIMIT_PER_HOUR,
  MemoryKV,
  hitRateLimit,
  parseIntOr,
  takeBudget,
  type KVLike,
} from './limits';
import { resolveModelChain } from './models';

export interface SnapEnv extends CoachEnv {}

export interface SnapDeps {
  /** Injected in tests; production builds the real @google/genai generator. */
  generate?: GenerateFn;
  now?: () => number;
  kv?: KVLike;
}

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

// ------------------------------------------------------------------ input

interface ImageInput {
  mimeType: (typeof SNAP_ALLOWED_MIME)[number];
  dataBase64: string;
  bytes: number;
}

interface ValidatedSnapRequest {
  lang: Lang;
  image: ImageInput;
}

type ParseOutcome = { ok: true; value: ValidatedSnapRequest } | { ok: false; response: Response };

function bad(code: CoachErrorCode, message: string, status = 400): ParseOutcome {
  return { ok: false, response: errorResponse(status, code, message) };
}

function estimateBase64Bytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

function base64Prefix(base64: string, byteCount: number): Uint8Array {
  const chars = base64.slice(0, Math.ceil((byteCount * 4) / 3) + 4).replace(/=+$/, '');
  const padded = chars + '='.repeat((4 - (chars.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(Math.min(byteCount, binary.length));
  for (let i = 0; i < out.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** The first bytes must really be a JPEG, PNG or WebP — not just a claimed mime type. */
export function looksLikeImage(base64: string, mimeType: string): boolean {
  let head: Uint8Array;
  try {
    head = base64Prefix(base64, 12);
  } catch {
    return false;
  }
  if (mimeType === 'image/jpeg') {
    return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return head.length >= 8 && sig.every((b, i) => head[i] === b);
  }
  if (mimeType === 'image/webp') {
    const riff = [0x52, 0x49, 0x46, 0x46];
    const webp = [0x57, 0x45, 0x42, 0x50];
    return (
      head.length >= 12 &&
      riff.every((b, i) => head[i] === b) &&
      webp.every((b, i) => head[8 + i] === b)
    );
  }
  return false;
}

function parseSnapBody(rawBody: string): ParseOutcome {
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
  const lang: Lang = LANGS.includes(body.lang as Lang) ? (body.lang as Lang) : 'en';

  if (typeof body.image !== 'object' || body.image === null || Array.isArray(body.image)) {
    return bad('bad_request', 'image must be an object with mimeType and dataBase64.');
  }
  const image = body.image as Record<string, unknown>;
  const mimeType = typeof image.mimeType === 'string' ? image.mimeType.toLowerCase().split(';')[0]!.trim() : '';
  if (!(SNAP_ALLOWED_MIME as readonly string[]).includes(mimeType)) {
    return bad(
      'unsupported_image',
      `Photo type is not supported. Use one of: ${SNAP_ALLOWED_MIME.join(', ')}.`,
      415,
    );
  }
  if (typeof image.dataBase64 !== 'string') {
    return bad('bad_request', 'image.dataBase64 must be a base64 string.');
  }
  const dataBase64 = image.dataBase64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (dataBase64.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
    return bad('bad_request', 'image.dataBase64 is not valid base64.');
  }
  const bytes = estimateBase64Bytes(dataBase64);
  if (bytes > MAX_IMAGE_BYTES) {
    return bad('payload_too_large', 'Photo is too large. Keep it under 1.5 MB.', 413);
  }
  if (bytes < MIN_IMAGE_BYTES) {
    return bad('bad_request', 'That photo looks empty. Try taking it again.');
  }
  if (!looksLikeImage(dataBase64, mimeType)) {
    return bad('unsupported_image', 'That file is not a readable JPEG, PNG or WebP photo.', 415);
  }

  return {
    ok: true,
    value: { lang, image: { mimeType: mimeType as ImageInput['mimeType'], dataBase64, bytes } },
  };
}

// ----------------------------------------------------------------- prompt

const LANGUAGE_NAME: Record<Lang, string> = {
  en: 'English',
  es: 'Spanish',
  ko: 'Korean',
};

/** Build the single prompt sent to the model together with one photo. */
export function buildSnapPrompt(lang: Lang): string {
  const language = LANGUAGE_NAME[lang];
  return [
    'You are Readwith, a patient reading helper for an adult who is learning to read.',
    'The photo attached to this message shows a sign, label, notice, bill or letter. Read the text in the photo.',
    '',
    `Write everything in ${language}. Rules:`,
    `- summary: ONE short, plain sentence in ${language} (at most 18 words). Say what the paper or sign is about and, if it says so, what the reader has to do and by when. Describe only; give no advice and no opinions.`,
    '- words: choose up to 6 words or short phrases copied exactly from the photo that are most useful to read at once. Put the most useful first. Skip long codes, phone numbers, dates and personal names.',
    `  - word: the word or short phrase exactly as it appears in the photo (at most 4 words).`,
    `  - meaning_simple: a very plain explanation in ${language} (at most 12 words), using everyday words.`,
    `  - example_short: one short example sentence in ${language} (at most 10 words).`,
    '- If the photo has no readable text, or the text is too blurry to read, return an empty words list and say so gently in summary.',
    '- If a word is unclear, leave it out. Never guess numbers, dates or names.',
    '- Never shame, grade or scold the reader. Never give medical, legal, financial or mental-health advice; only describe what the text says.',
    `- disclaimer: one short sentence in ${language} saying this is not medical, legal or money advice.`,
    '- Return ONLY JSON that matches the required schema.',
  ].join('\n');
}

export function buildSnapRepairPrompt(basePrompt: string, reason: string): string {
  return [
    basePrompt,
    '',
    `Your previous answer could not be used (${reason}).`,
    'Reply again with ONLY a valid JSON object that matches the schema exactly:',
    '{"summary": string, "words": [{"word": string, "meaning_simple": string, "example_short": string}], "disclaimer": string}',
  ].join('\n');
}

// ------------------------------------------------------------- validation

const MAX_SUMMARY_CHARS = 320;
const MAX_WORD_CHARS = 48;
const MAX_MEANING_CHARS = 160;
const MAX_EXAMPLE_CHARS = 160;
const MAX_DISCLAIMER_CHARS = 200;

/** The safety line the server always guarantees, in the reader's language. */
export const SNAP_DISCLAIMER: Record<Lang, string> = {
  en: 'This is reading help, not medical, legal or money advice.',
  ko: '이것은 읽기 도움일 뿐 의료·법률·금전 조언이 아닙니다.',
  es: 'Esto es ayuda de lectura, no consejo médico, legal ni financiero.',
};

const ADVICE_WORD: Record<Lang, RegExp> = {
  en: /advice/i,
  es: /consejo/i,
  ko: /조언/,
};

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

function cleanLine(text: string, max: number): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanWord(raw: unknown): SnapModelWord | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.word !== 'string' || typeof item.meaning_simple !== 'string') return null;
  const word = cleanLine(item.word, MAX_WORD_CHARS);
  const meaning = cleanLine(item.meaning_simple, MAX_MEANING_CHARS);
  const example = typeof item.example_short === 'string' ? cleanLine(item.example_short, MAX_EXAMPLE_CHARS) : '';
  if (word.length === 0 || meaning.length === 0) return null;
  if (hasShamingLanguage(word) || hasShamingLanguage(meaning) || hasShamingLanguage(example)) return null;
  return { word, meaning_simple: meaning, example_short: example };
}

/** Trim, de-duplicate and cap the word list (at most 6). */
export function sanitizeSnapWords(raw: unknown): SnapModelWord[] {
  if (!Array.isArray(raw)) return [];
  const out: SnapModelWord[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const word = cleanWord(entry);
    if (!word) continue;
    const key = word.word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(word);
    if (out.length >= MAX_SNAP_WORDS) break;
  }
  return out;
}

export type SnapValidationResult =
  | { ok: true; value: SnapModelOutput }
  | { ok: false; reason: string };

/** Parse + validate the model's JSON. Anything unusable triggers one repair call. */
export function validateSnapOutput(rawText: string): SnapValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(rawText));
  } catch {
    return { ok: false, reason: 'reply was not valid JSON' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'reply was not a JSON object' };
  }
  const value = parsed as Record<string, unknown>;

  if (typeof value.summary !== 'string' || value.summary.trim().length === 0) {
    return { ok: false, reason: 'summary must be a non-empty string' };
  }
  if (value.summary.length > MAX_SUMMARY_CHARS * 2) {
    return { ok: false, reason: 'summary is too long' };
  }
  if (hasShamingLanguage(value.summary)) {
    return { ok: false, reason: 'summary must never shame the reader' };
  }
  if (!Array.isArray(value.words)) {
    return { ok: false, reason: 'words must be an array' };
  }
  // A non-empty list where no entry survives means the model produced unusable words.
  if (value.words.length > 0 && sanitizeSnapWords(value.words).length === 0) {
    return { ok: false, reason: 'none of the words were usable' };
  }
  if (typeof value.disclaimer !== 'string') {
    return { ok: false, reason: 'disclaimer must be a string' };
  }

  return {
    ok: true,
    value: {
      summary: cleanLine(value.summary, MAX_SUMMARY_CHARS),
      words: sanitizeSnapWords(value.words),
      disclaimer: cleanLine(value.disclaimer, MAX_DISCLAIMER_CHARS),
    },
  };
}

/**
 * The model's disclaimer is kept when it is a real safety line in the right
 * language; otherwise the server's own line replaces it, so the answer always
 * carries "not medical, legal or money advice".
 */
export function finalizeDisclaimer(raw: string, lang: Lang): string {
  const line = cleanLine(raw, MAX_DISCLAIMER_CHARS);
  if (line.length >= 8 && ADVICE_WORD[lang].test(line) && !hasShamingLanguage(line)) return line;
  return SNAP_DISCLAIMER[lang];
}

/** Turn the model's answer into the final snap result. */
export function finalizeSnapResult(model: SnapModelOutput, lang: Lang): {
  summary: string;
  words: SnapModelWord[];
  found: boolean;
  disclaimer: string;
} {
  const summary = cleanLine(model.summary, MAX_SUMMARY_CHARS);
  const words = sanitizeSnapWords(model.words);
  return {
    summary,
    words,
    found: words.length > 0,
    disclaimer: finalizeDisclaimer(model.disclaimer, lang),
  };
}

// ------------------------------------------------------------------ logs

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

function logSnap(entry: Record<string, unknown>): void {
  // Metadata only. Never the key, the photo, the summary or the words read from the photo.
  console.log(JSON.stringify({ event: 'snap', ...entry }));
}

// --------------------------------------------------------------- handler

/**
 * POST /api/snap
 * Body: { image: { mimeType: 'image/jpeg' | 'image/png' | 'image/webp', dataBase64 }, lang? }
 * 200: SnapSuccess  4xx/5xx: CoachErrorBody
 *
 * The photo is sent to the model once and is never cached, never stored in KV
 * and never written to the logs. Only counts and timings are logged.
 */
export async function handleSnap(request: Request, env: SnapEnv, deps: SnapDeps = {}): Promise<Response> {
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

  const parsed = parseSnapBody(rawBody);
  if (!parsed.ok) return parsed.response;
  const input = parsed.value;

  const kv: KVLike = deps.kv ?? env.READWITH_KV ?? fallbackKv;
  const rateLimit = parseIntOr(env.RATE_LIMIT_PER_HOUR, DEFAULT_RATE_LIMIT_PER_HOUR);
  const dailyBudget = parseIntOr(env.DAILY_BUDGET, DEFAULT_DAILY_BUDGET);

  // ---- 1. per-IP hourly rate limit (same bucket as the coach) ---------------
  try {
    const limit = await hitRateLimit(kv, clientIp(request), rateLimit, now());
    if (!limit.allowed) {
      logSnap({ outcome: 'rate_limited', lang: input.lang, image_bytes: input.image.bytes });
      return errorResponse(429, 'rate_limited', 'The coach needs a short rest. Please try again a little later.', {
        retryAfterSeconds: limit.retryAfterSeconds,
      });
    }
  } catch (error) {
    console.error(JSON.stringify({ event: 'snap', outcome: 'kv_error', stage: 'rate_limit', error: describeError(error) }));
  }

  // ---- 2. no cache for photos: nothing from a photo is kept ----------------
  // ---- 3. API key must be a server-side secret ------------------------------
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    logSnap({ outcome: 'unconfigured', lang: input.lang });
    return errorResponse(503, 'snap_unconfigured', 'Photo reading is not set up on this server yet.');
  }
  const generate: GenerateFn = deps.generate ?? createGeminiGenerator(apiKey);

  // ---- 4. model chain with fallback + one repair ----------------------------
  const chain = resolveModelChain(env.MODEL_CHAIN);
  const basePrompt = buildSnapPrompt(input.lang);
  const imagePayload = { mimeType: input.image.mimeType, dataBase64: input.image.dataBase64 };

  const attempts: ModelAttemptFailure[] = [];
  let result: ReturnType<typeof finalizeSnapResult> | null = null;
  let usedModel: string | null = null;
  let triedModels = 0;
  let budgetExhausted = false;

  for (const spec of chain) {
    triedModels += 1;

    const callModel = async (prompt: string): Promise<GenerateResult | null> => {
      try {
        const budget = await takeBudget(kv, now(), dailyBudget);
        if (!budget.allowed) {
          budgetExhausted = true;
          return null;
        }
      } catch (error) {
        console.error(JSON.stringify({ event: 'snap', outcome: 'kv_error', stage: 'budget', error: describeError(error) }));
      }
      return generate({
        model: spec.model,
        prompt,
        image: imagePayload,
        task: 'snap',
        ...(spec.thinkingBudget !== undefined ? { thinkingBudget: spec.thinkingBudget } : {}),
      });
    };

    try {
      let reply = await callModel(basePrompt);
      if (reply === null) break;

      let validation = validateSnapOutput(reply.text);
      if (!validation.ok) {
        // One repair attempt on the same model, then fall through to the next.
        const repaired = await callModel(buildSnapRepairPrompt(basePrompt, validation.reason));
        if (repaired === null) break;
        validation = validateSnapOutput(repaired.text);
      }

      if (!validation.ok) {
        attempts.push({ model: spec.model, stage: 'validation', reason: validation.reason });
        continue;
      }

      result = finalizeSnapResult(validation.value, input.lang);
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
    logSnap({ outcome: 'budget_exhausted', lang: input.lang, latency_ms: elapsed, attempts: attempts.length });
    return errorResponse(503, 'snap_resting', 'The coach has helped as many people as it can today. Please come back tomorrow.', {
      retryAfterSeconds: 3600,
    });
  }

  if (result === null || usedModel === null) {
    logSnap({
      outcome: 'unavailable',
      lang: input.lang,
      latency_ms: elapsed,
      attempts: attempts.map((a) => ({ model: a.model, stage: a.stage, status: a.status ?? null })),
    });
    return errorResponse(503, 'snap_resting', 'The coach is taking a short break. Please try again in a moment.', {
      retryAfterSeconds: 30,
    });
  }

  const body: SnapSuccess = {
    ...result,
    meta: {
      model: usedModel,
      latency_ms: elapsed,
      fallbacks: Math.max(0, triedModels - 1),
    },
  };

  logSnap({
    outcome: 'ok',
    model: usedModel,
    fallbacks: body.meta.fallbacks,
    latency_ms: elapsed,
    attempts: attempts.map((a) => ({ model: a.model, stage: a.stage, status: a.status ?? null })),
    lang: input.lang,
    image_bytes: input.image.bytes,
    image_mime: input.image.mimeType,
    found: result.found,
    words_count: result.words.length,
    summary_chars: result.summary.length,
    request_bytes: bodyBytes,
  });

  return jsonResponse(body, 200);
}
