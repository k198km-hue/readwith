/**
 * Shared contract between the browser app and the worker API.
 * Everything here is public — no secrets, no server-only details.
 */

export type Lang = 'en' | 'es' | 'ko';
export const LANGS: readonly Lang[] = ['en', 'es', 'ko'];

export type Level = 1 | 2 | 3 | 4 | 5;
export const LEVELS: readonly Level[] = [1, 2, 3, 4, 5];

export type Topic = 'work' | 'home' | 'money' | 'neighbors' | 'everyday';
export const TOPICS: readonly Topic[] = ['work', 'home', 'money', 'neighbors', 'everyday'];
/** A topic choice for practice: one of the five topics, or 'all'. */
export type TopicFilter = Topic | 'all';

export interface Paragraph {
  id: string;
  lang: Lang;
  level: Level;
  topic: Topic;
  text: string;
}

export type Fluency = 'slow and careful' | 'steady' | 'fluent';
export const FLUENCY_VALUES: readonly Fluency[] = ['slow and careful', 'steady', 'fluent'];

/** The model's raw, schema-forced answer. Counts are NOT trusted from the model. */
export interface CoachModelOutput {
  heard_text: string;
  words_to_practice: string[];
  praise: string;
  one_tip: string;
  fluency: string;
}

/** The final coach answer after deterministic post-processing on the server. */
export interface CoachResult {
  heard_text: string;
  words_total: number;
  words_read_correctly: number;
  words_to_practice: string[];
  praise: string;
  one_tip: string;
  fluency: Fluency;
}

export interface CoachMeta {
  model: string;
  cached: boolean;
  latency_ms: number;
  fallbacks: number;
}

export interface CoachSuccess extends CoachResult {
  meta: CoachMeta;
}

export type CoachErrorCode =
  | 'bad_request'
  | 'invalid_json'
  | 'payload_too_large'
  | 'unsupported_audio'
  | 'audio_too_short'
  | 'unsupported_image'
  | 'rate_limited'
  | 'coach_resting'
  | 'coach_unconfigured'
  | 'snap_resting'
  | 'snap_unconfigured'
  | 'not_found'
  | 'method_not_allowed'
  | 'internal_error';

export interface CoachErrorBody {
  error: {
    code: CoachErrorCode;
    message: string;
    retry_after_seconds?: number;
  };
}

export const MAX_BODY_BYTES = 2_400_000; // ~1.5 MB audio in base64, plus request JSON
export const MAX_AUDIO_BYTES = 1_500_000; // 40 s of 16 kHz mono 16-bit WAV is ~1.28 MB
export const MIN_AUDIO_BYTES = 800;
export const MIN_TARGET_CHARS = 3;
export const MAX_TARGET_CHARS = 320;
export const MAX_TRANSCRIPT_CHARS = 1500;

/**
 * D6 — "Snap a sign / label": one photo in, a plain summary and up to six
 * everyday words out. The photo is never stored or cached anywhere.
 */
export interface SnapModelWord {
  word: string;
  meaning_simple: string;
  example_short: string;
}

/** The model's raw, schema-forced answer for one photo. */
export interface SnapModelOutput {
  summary: string;
  words: SnapModelWord[];
  disclaimer: string;
}

/** The final answer after server-side validation and clean-up. */
export interface SnapResult {
  summary: string;
  words: SnapModelWord[];
  /** False when the photo had no readable words (words is then empty). */
  found: boolean;
  /** Always the reader-safety line: not medical, legal or money advice. */
  disclaimer: string;
}

export interface SnapMeta {
  model: string;
  latency_ms: number;
  fallbacks: number;
}

export interface SnapSuccess extends SnapResult {
  meta: SnapMeta;
}

export const SNAP_ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MAX_IMAGE_BYTES = 1_500_000;
export const MIN_IMAGE_BYTES = 200;
export const MAX_SNAP_WORDS = 6;
/** Client-side resize target: longest edge in pixels. */
export const SNAP_MAX_EDGE = 1024;
/** Client-side JPEG quality after resize. */
export const SNAP_JPEG_QUALITY = 0.78;

export const ALLOWED_AUDIO_MIME = [
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mpeg',
  'audio/mp3',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/m4a',
  'audio/flac',
] as const;
