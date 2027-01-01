/**
 * Model fallback chain. Free-tier limits measured on 2027-01-01 (AI Studio):
 *   gemini-3.5-flash-lite  / gemini-3.1-flash-lite : 15 RPM, 500 RPD each
 *   gemini-3.6-flash                              : 5 RPM, 20 RPD
 *   gemini-4-hydrogen                             : thinking model, 20 RPD, needs thinkingBudget 0
 * Rate limits (429), overloads (503) and timeouts move down the chain.
 */

export interface ModelSpec {
  model: string;
  supportsAudio: boolean;
  thinkingBudget?: number;
}

export const MODEL_CHAIN: readonly ModelSpec[] = [
  { model: 'gemini-3.5-flash-lite', supportsAudio: true },
  { model: 'gemini-3.1-flash-lite', supportsAudio: true },
  { model: 'gemini-3.6-flash', supportsAudio: true },
  { model: 'gemini-4-hydrogen', supportsAudio: true, thinkingBudget: 0 },
];

/** Optional override for tests and incident response: MODEL_CHAIN="a,b,c". */
export function resolveModelChain(override: string | undefined): ModelSpec[] {
  if (!override) return [...MODEL_CHAIN];
  const names = override
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  if (names.length === 0) return [...MODEL_CHAIN];
  return names.map((model) => ({
    model,
    supportsAudio: true,
    ...(model.includes('hydrogen') ? { thinkingBudget: 0 } : {}),
  }));
}
