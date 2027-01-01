import { GoogleGenAI, Type } from '@google/genai';
import type { GenerateContentConfig, Part } from '@google/genai';
import type { CoachModelOutput } from '../shared/types';

/**
 * The response schema forced on the model. Note what is missing: word counts.
 * The model only listens and suggests; counting is done deterministically on
 * the server (see evaluate.ts) so the model can never invent a score.
 */
export const COACH_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    heard_text: { type: Type.STRING },
    words_to_practice: { type: Type.ARRAY, items: { type: Type.STRING } },
    praise: { type: Type.STRING },
    one_tip: { type: Type.STRING },
    fluency: { type: Type.STRING, enum: ['slow and careful', 'steady', 'fluent'] },
  },
  required: ['heard_text', 'words_to_practice', 'praise', 'one_tip', 'fluency'],
  propertyOrdering: ['heard_text', 'words_to_practice', 'praise', 'one_tip', 'fluency'],
} as const;

/**
 * D6 "Snap a sign / label" schema: one photo → a plain summary, up to six
 * everyday words, and the safety line. Same rule as the coach: the server
 * re-checks and trims every field; nothing here is trusted verbatim.
 */
export const SNAP_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    words: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          word: { type: Type.STRING },
          meaning_simple: { type: Type.STRING },
          example_short: { type: Type.STRING },
        },
        required: ['word', 'meaning_simple', 'example_short'],
        propertyOrdering: ['word', 'meaning_simple', 'example_short'],
      },
    },
    disclaimer: { type: Type.STRING },
  },
  required: ['summary', 'words', 'disclaimer'],
  propertyOrdering: ['summary', 'words', 'disclaimer'],
} as const;

/** Which structured answer the model must produce. */
export type GenerateTask = 'coach' | 'snap';

export interface GenerateRequest {
  model: string;
  prompt: string;
  audio?: { mimeType: string; dataBase64: string };
  /** One photo for the snap endpoint (inline only; never uploaded or stored elsewhere). */
  image?: { mimeType: string; dataBase64: string };
  /** Defaults to 'coach' so every existing caller keeps its schema. */
  task?: GenerateTask;
  /** 0 disables thinking (needed for the Hydrogen thinking model). */
  thinkingBudget?: number;
}

export interface GenerateResult {
  text: string;
}

export type GenerateFn = (request: GenerateRequest) => Promise<GenerateResult>;

export const REQUEST_TIMEOUT_MS = 25_000;

/**
 * Real generator backed by the official @google/genai SDK.
 * Created per request so the key only lives in the worker's memory.
 */
export function createGeminiGenerator(apiKey: string): GenerateFn {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: REQUEST_TIMEOUT_MS,
      // We run our own model fallback chain; the SDK must not retry silently.
      retryOptions: { attempts: 1 },
    },
  });

  return async ({ model, prompt, audio, image, task = 'coach', thinkingBudget }: GenerateRequest): Promise<GenerateResult> => {
    const parts: Part[] = [{ text: prompt }];
    if (audio) {
      parts.push({ inlineData: { mimeType: audio.mimeType, data: audio.dataBase64 } });
    }
    if (image) {
      parts.push({ inlineData: { mimeType: image.mimeType, data: image.dataBase64 } });
    }

    const isSnap = task === 'snap';
    const config: GenerateContentConfig = {
      responseMimeType: 'application/json',
      responseSchema: (isSnap ? SNAP_RESPONSE_SCHEMA : COACH_RESPONSE_SCHEMA) as unknown as GenerateContentConfig['responseSchema'],
      temperature: 0.2,
      maxOutputTokens: isSnap ? 900 : 600,
    };
    if (thinkingBudget !== undefined) {
      config.thinkingConfig = { thinkingBudget };
    }

    const response = await ai.models.generateContent({
      model,
      contents: [{ role: 'user', parts }],
      config,
    });
    return { text: response.text ?? '' };
  };
}

export interface ModelAttemptFailure {
  model: string;
  stage: 'request' | 'validation';
  status?: number;
  reason: string;
}

/** HTTP status carried by an SDK error, when there is one. */
export function errorStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number' && Number.isFinite(status)) return status;
  }
  const message = error instanceof Error ? error.message : String(error);
  const match = /\b(4\d\d|5\d\d)\b/.exec(message);
  if (match) return Number(match[1]);
  if (/timeout|abort/i.test(message)) return 504;
  return undefined;
}

/**
 * A model is skipped and the next one is tried for rate limits, overloads and
 * timeouts. A bad key (401/403) or a malformed request (400) will fail on every
 * model, so the chain stops there.
 */
export function isRetryableStatus(status: number | undefined): boolean {
  if (status === undefined) return false;
  if (status === 401 || status === 403 || status === 400) return false;
  return status === 404 || status === 408 || status === 409 || status === 429 || status >= 500;
}

/** Kept as a helper for callers that want to sanity-check a model answer shape. */
export function isCoachModelOutput(value: unknown): value is CoachModelOutput {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.heard_text === 'string' &&
    Array.isArray(v.words_to_practice) &&
    typeof v.praise === 'string' &&
    typeof v.one_tip === 'string' &&
    typeof v.fluency === 'string'
  );
}
