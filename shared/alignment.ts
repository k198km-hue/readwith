/**
 * Deterministic word alignment between the target sentence and what was heard.
 *
 * The model is never trusted to count. It only listens, transcribes and
 * suggests; these functions decide how many words were read and which words
 * from the target belong in "words to practise".
 */

const WORD_CHAR = /[\p{L}\p{N}]/u;

function stripEdges(raw: string): string {
  const text = raw.normalize('NFKC').replace(/[\u2018\u2019`´]/g, "'");
  let start = 0;
  let end = text.length;
  while (start < end && !WORD_CHAR.test(text[start]!)) start += 1;
  while (end > start && !WORD_CHAR.test(text[end - 1]!)) end -= 1;
  return text.slice(start, end);
}

/** Lower-cased, punctuation-trimmed key used only for comparison. */
export function normalizeWord(raw: string): string {
  return stripEdges(raw).toLowerCase();
}

/** The words of a sentence as a reader sees them (original case, edges trimmed). */
export function splitDisplayWords(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .map(stripEdges)
    .filter((word) => word.length > 0);
}

export function tokenize(text: string): string[] {
  return splitDisplayWords(text)
    .map((word) => word.toLowerCase())
    .filter((word) => word.length > 0);
}

export interface ReadingEvaluation {
  target_words: string[];
  heard_words: string[];
  words_total: number;
  words_read_correctly: number;
  /** Target words (display form, in sentence order, unique) not found in the heard text. */
  missed_words: string[];
}

/**
 * Longest-common-subsequence alignment. It tolerates one inserted or skipped
 * word without pushing every later word out of place.
 */
export function evaluateReading(targetText: string, heardText: string): ReadingEvaluation {
  const display = splitDisplayWords(targetText);
  const target = display.map((word) => word.toLowerCase());
  const heard = tokenize(heardText);
  const n = target.length;
  const m = heard.length;

  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = 1; i <= n; i += 1) {
    const row = dp[i]!;
    const prev = dp[i - 1]!;
    for (let j = 1; j <= m; j += 1) {
      if (target[i - 1] === heard[j - 1]) {
        row[j] = prev[j - 1]! + 1;
      } else {
        row[j] = prev[j]! >= row[j - 1]! ? prev[j]! : row[j - 1]!;
      }
    }
  }

  const matchedTarget = new Array<boolean>(n).fill(false);
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (target[i - 1] === heard[j - 1] && dp[i]![j] === dp[i - 1]![j - 1]! + 1) {
      matchedTarget[i - 1] = true;
      i -= 1;
      j -= 1;
    } else if (dp[i - 1]![j]! >= dp[i]![j - 1]!) {
      i -= 1;
    } else {
      j -= 1;
    }
  }

  const missed: string[] = [];
  const seen = new Set<string>();
  let correct = 0;
  for (let k = 0; k < n; k += 1) {
    if (matchedTarget[k]) {
      correct += 1;
    } else {
      const key = target[k]!;
      if (!seen.has(key)) {
        seen.add(key);
        missed.push(display[k]!);
      }
    }
  }

  return {
    target_words: display,
    heard_words: heard,
    words_total: n,
    words_read_correctly: correct,
    missed_words: missed,
  };
}

export const MAX_PRACTICE_WORDS = 8;

/**
 * Words to practise = words the alignment missed plus words the model heard the
 * learner stumble on, kept only if they really appear in the target sentence,
 * de-duplicated and returned in sentence order.
 */
export function mergePracticeWords(
  targetText: string,
  modelWords: readonly string[],
  missedWords: readonly string[],
): string[] {
  const display = splitDisplayWords(targetText);
  const known = new Set<string>();
  for (const word of display) known.add(word.toLowerCase());

  const chosen = new Set<string>();
  for (const candidate of [...missedWords, ...modelWords]) {
    if (typeof candidate !== 'string') continue;
    for (const token of candidate.split(/\s+/)) {
      const key = normalizeWord(token);
      if (key.length > 0 && known.has(key)) chosen.add(key);
    }
  }

  const out: string[] = [];
  const emitted = new Set<string>();
  for (const word of display) {
    const key = word.toLowerCase();
    if (chosen.has(key) && !emitted.has(key)) {
      emitted.add(key);
      out.push(word);
      if (out.length >= MAX_PRACTICE_WORDS) break;
    }
  }
  return out;
}
