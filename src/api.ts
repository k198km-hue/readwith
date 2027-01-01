import type { CoachErrorBody, CoachSuccess, Lang, SnapSuccess } from '../shared/types';

export interface SnapRequestPayload {
  image: { mimeType: string; dataBase64: string };
  lang: Lang;
}

export interface CoachRequestPayload {
  targetId?: string;
  targetText?: string;
  transcript?: string;
  audio?: { mimeType: string; dataBase64: string };
  lang: Lang;
  level?: number;
  recentWords?: string[];
}

export class CoachError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(code: string, message: string, status: number, retryAfterSeconds?: number) {
    super(message);
    this.name = 'CoachError';
    this.code = code;
    this.status = status;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}

export async function requestCoach(payload: CoachRequestPayload, signal?: AbortSignal): Promise<CoachSuccess> {
  let response: Response;
  try {
    response = await fetch('/api/coach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new CoachError('offline', 'Could not reach the coach.', 0);
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const errorBody = body as CoachErrorBody | null;
    const code = errorBody?.error?.code ?? 'internal_error';
    const message = errorBody?.error?.message ?? `Request failed (${response.status}).`;
    throw new CoachError(code, message, response.status, errorBody?.error?.retry_after_seconds);
  }

  return body as CoachSuccess;
}

/** POST one resized photo to /api/snap. The photo is never stored anywhere. */
export async function requestSnap(payload: SnapRequestPayload, signal?: AbortSignal): Promise<SnapSuccess> {
  let response: Response;
  try {
    response = await fetch('/api/snap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new CoachError('offline', 'Could not reach the coach.', 0);
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const errorBody = body as CoachErrorBody | null;
    const code = errorBody?.error?.code ?? 'internal_error';
    const message = errorBody?.error?.message ?? `Request failed (${response.status}).`;
    throw new CoachError(code, message, response.status, errorBody?.error?.retry_after_seconds);
  }

  return body as SnapSuccess;
}
