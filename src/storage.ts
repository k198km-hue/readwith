import { TOPICS, type Lang, type Level, type TopicFilter } from '../shared/types';

export interface SavedWord {
  word: string;
  lang: Lang;
  /** ISO timestamp of when the word was last added (or met again). */
  addedAt: string;
  /** True once the learner has marked this word as practised. */
  practiced?: boolean;
  /** ISO timestamp of the last time the learner marked it practised. */
  practicedAt?: string;
  /** How many times the learner has marked it practised. */
  practiceCount?: number;
}

export interface Progress {
  lang: Lang;
  level: Level | null;
  /** Chosen topic ('all' = every topic). */
  topic: TopicFilter;
  readDates: string[];
  words: SavedWord[];
  recentParagraphIds: string[];
  sessionsDone: number;
}

export const STORAGE_KEY = 'readwith.v1';
const MAX_WORDS = 200;
const MAX_RECENT_PARAGRAPHS = 8;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function defaultProgress(): Progress {
  return { lang: 'en', level: null, topic: 'all', readDates: [], words: [], recentParagraphIds: [], sessionsDone: 0 };
}

export function isLang(value: unknown): value is Lang {
  return value === 'en' || value === 'es' || value === 'ko';
}

function isTopicFilter(value: unknown): value is TopicFilter {
  return value === 'all' || (typeof value === 'string' && (TOPICS as readonly string[]).includes(value));
}

/** Keeps only real YYYY-MM-DD dates, de-duplicated and in calendar order. */
export function normalizeDates(dates: readonly unknown[]): string[] {
  const valid = dates.filter((d): d is string => typeof d === 'string' && DATE_PATTERN.test(d));
  return [...new Set(valid)].sort().slice(-90);
}

export function loadProgress(): Progress {
  const base = defaultProgress();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<Progress>;
    if (isLang(parsed.lang)) base.lang = parsed.lang;
    if (typeof parsed.level === 'number' && parsed.level >= 1 && parsed.level <= 5) {
      base.level = Math.round(parsed.level) as Level;
    }
    if (isTopicFilter(parsed.topic)) base.topic = parsed.topic;
    if (Array.isArray(parsed.readDates)) {
      base.readDates = normalizeDates(parsed.readDates);
    }
    if (Array.isArray(parsed.words)) {
      const seen = new Set<string>();
      const words: SavedWord[] = [];
      for (const item of parsed.words) {
        if (typeof item !== 'object' || item === null) continue;
        const raw = item as Partial<SavedWord>;
        if (typeof raw.word !== 'string' || raw.word.trim().length === 0) continue;
        const lang: Lang = isLang(raw.lang) ? raw.lang : 'en';
        const key = `${lang}:${raw.word.trim().toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        words.push({
          word: raw.word.trim(),
          lang,
          addedAt: typeof raw.addedAt === 'string' ? raw.addedAt : '',
          practiced: raw.practiced === true,
          ...(typeof raw.practicedAt === 'string' ? { practicedAt: raw.practicedAt } : {}),
          practiceCount:
            typeof raw.practiceCount === 'number' && Number.isFinite(raw.practiceCount) && raw.practiceCount > 0
              ? Math.floor(raw.practiceCount)
              : 0,
        });
      }
      base.words = words.slice(-MAX_WORDS);
    }
    if (Array.isArray(parsed.recentParagraphIds)) {
      base.recentParagraphIds = parsed.recentParagraphIds
        .filter((id): id is string => typeof id === 'string')
        .slice(-MAX_RECENT_PARAGRAPHS);
    }
    if (typeof parsed.sessionsDone === 'number' && Number.isFinite(parsed.sessionsDone)) {
      base.sessionsDone = parsed.sessionsDone;
    }
  } catch {
    return base;
  }
  return base;
}

export function saveProgress(progress: Progress): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // Private mode or storage full: the session still works, it just won't persist.
  }
}

export function clearProgress(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

function isValidDate(date: Date): boolean {
  return !Number.isNaN(date.getTime());
}

function parseLocalDate(dateString: string): Date {
  return new Date(`${dateString}T12:00:00`);
}

/** Local calendar date, YYYY-MM-DD (not UTC: a learner's evening belongs to today). */
export function localDateString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addReadDate(progress: Progress, today: string): void {
  if (DATE_PATTERN.test(today) && !progress.readDates.includes(today)) {
    progress.readDates = normalizeDates([...progress.readDates, today]);
  }
  progress.sessionsDone += 1;
}

/** Shift a YYYY-MM-DD local date by whole calendar days, across months, years and DST. */
export function shiftDate(dateString: string, days: number): string {
  const cursor = parseLocalDate(dateString);
  if (!isValidDate(cursor)) return dateString;
  // Setting the date by calendar day (not by adding milliseconds) keeps noon local
  // across DST changes, and handles month/year/leap-day boundaries.
  cursor.setDate(cursor.getDate() + days);
  return localDateString(cursor);
}

/**
 * Consecutive days of practice.
 *
 * Counts back from today when today is already recorded; when today is not
 * done yet it counts back from yesterday, so a streak stays alive until the
 * day is over. Days in the future and duplicate or malformed dates are ignored.
 */
export function computeStreak(dates: readonly string[], today: string): number {
  if (!DATE_PATTERN.test(today)) return 0;
  const set = new Set(normalizeDates(dates));
  let cursor = today;
  if (!set.has(cursor)) cursor = shiftDate(cursor, -1);
  let streak = 0;
  for (let i = 0; i < 400; i += 1) {
    if (!set.has(cursor)) break;
    streak += 1;
    cursor = shiftDate(cursor, -1);
  }
  return streak;
}

/**
 * Add words to My words. A word already saved keeps its practised state and
 * simply moves to the top of the list (new `addedAt`).
 */
export function addWords(progress: Progress, words: readonly string[], lang: Lang): string[] {
  const added: string[] = [];
  const stamp = new Date().toISOString();
  for (const raw of words) {
    const word = typeof raw === 'string' ? raw.trim() : '';
    if (word.length === 0) continue;
    const key = word.toLowerCase();
    const existing = progress.words.find((w) => w.word.toLowerCase() === key && w.lang === lang);
    if (existing) {
      // Met again: move it to the top of the list, keeping its practised state.
      existing.addedAt = stamp;
      progress.words = [...progress.words.filter((w) => w !== existing), existing];
      continue;
    }
    progress.words.push({ word, lang, addedAt: stamp, practiced: false, practiceCount: 0 });
    added.push(word);
  }
  if (progress.words.length > MAX_WORDS) {
    progress.words = progress.words.slice(-MAX_WORDS);
  }
  return added;
}

/** Mark a word as practised (or undo that mark). Returns false when not found. */
export function setWordPracticed(progress: Progress, word: string, lang: Lang, practiced: boolean): boolean {
  const key = word.trim().toLowerCase();
  const item = progress.words.find((w) => w.word.toLowerCase() === key && w.lang === lang);
  if (!item) return false;
  if (practiced) {
    item.practiced = true;
    item.practicedAt = new Date().toISOString();
    item.practiceCount = (item.practiceCount ?? 0) + 1;
  } else {
    item.practiced = false;
    delete item.practicedAt;
  }
  return true;
}

/** Remove one word from My words. Returns false when not found. */
export function removeWord(progress: Progress, word: string, lang: Lang): boolean {
  const key = word.trim().toLowerCase();
  const before = progress.words.length;
  progress.words = progress.words.filter((w) => !(w.word.toLowerCase() === key && w.lang === lang));
  return progress.words.length !== before;
}

/** Words newest first, optionally limited to one language. */
export function filterWords(words: readonly SavedWord[], filter: Lang | 'all'): SavedWord[] {
  const list = filter === 'all' ? [...words] : words.filter((w) => w.lang === filter);
  return list.reverse();
}

export function wordCounts(words: readonly SavedWord[]): Record<Lang | 'all', number> {
  const counts: Record<Lang | 'all', number> = { all: words.length, en: 0, es: 0, ko: 0 };
  for (const w of words) counts[w.lang] += 1;
  return counts;
}

export function rememberParagraph(progress: Progress, id: string): void {
  progress.recentParagraphIds = [...progress.recentParagraphIds.filter((x) => x !== id), id].slice(
    -MAX_RECENT_PARAGRAPHS,
  );
}

/** Words still to practise first (newest first), then practised words, up to 6. */
export function recentWordsForCoach(progress: Progress, lang: Lang): string[] {
  const mine = progress.words.filter((w) => w.lang === lang).reverse();
  const pending = mine.filter((w) => !w.practiced);
  const done = mine.filter((w) => w.practiced);
  return [...pending, ...done].slice(0, 6).map((w) => w.word);
}
