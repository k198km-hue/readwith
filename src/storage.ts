import type { Lang, Level } from '../shared/types';

export interface SavedWord {
  word: string;
  lang: Lang;
  addedAt: string;
}

export interface Progress {
  lang: Lang;
  level: Level | null;
  readDates: string[];
  words: SavedWord[];
  recentParagraphIds: string[];
  sessionsDone: number;
}

export const STORAGE_KEY = 'readwith.v1';
const MAX_WORDS = 200;
const MAX_RECENT_PARAGRAPHS = 8;

export function defaultProgress(): Progress {
  return { lang: 'en', level: null, readDates: [], words: [], recentParagraphIds: [], sessionsDone: 0 };
}

function isLang(value: unknown): value is Lang {
  return value === 'en' || value === 'es' || value === 'ko';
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
    if (Array.isArray(parsed.readDates)) {
      base.readDates = parsed.readDates.filter((d): d is string => typeof d === 'string').slice(-90);
    }
    if (Array.isArray(parsed.words)) {
      base.words = parsed.words
        .filter((w): w is SavedWord => typeof w === 'object' && w !== null && typeof (w as SavedWord).word === 'string')
        .slice(-MAX_WORDS);
    }
    if (Array.isArray(parsed.recentParagraphIds)) {
      base.recentParagraphIds = parsed.recentParagraphIds.filter((id): id is string => typeof id === 'string');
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

/** Local calendar date, YYYY-MM-DD (not UTC: a learner's evening belongs to today). */
export function localDateString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addReadDate(progress: Progress, today: string): void {
  if (!progress.readDates.includes(today)) {
    progress.readDates = [...progress.readDates, today].sort().slice(-90);
  }
  progress.sessionsDone += 1;
}

/** Consecutive days ending today (or yesterday, if today is not done yet). */
export function computeStreak(dates: readonly string[], today: string): number {
  const set = new Set(dates);
  const cursor = new Date(`${today}T12:00:00`);
  if (!set.has(today)) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  for (let i = 0; i < 400; i += 1) {
    const key = localDateString(cursor);
    if (!set.has(key)) break;
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export function addWords(progress: Progress, words: readonly string[], lang: Lang): string[] {
  const added: string[] = [];
  const stamp = new Date().toISOString();
  for (const word of words) {
    const key = word.toLowerCase();
    const existing = progress.words.find((w) => w.word.toLowerCase() === key && w.lang === lang);
    if (existing) {
      existing.addedAt = stamp;
      continue;
    }
    progress.words.push({ word, lang, addedAt: stamp });
    added.push(word);
  }
  if (progress.words.length > MAX_WORDS) {
    progress.words = progress.words.slice(-MAX_WORDS);
  }
  return added;
}

export function rememberParagraph(progress: Progress, id: string): void {
  progress.recentParagraphIds = [...progress.recentParagraphIds.filter((x) => x !== id), id].slice(
    -MAX_RECENT_PARAGRAPHS,
  );
}

export function recentWordsForCoach(progress: Progress, lang: Lang): string[] {
  return progress.words
    .filter((w) => w.lang === lang)
    .slice(-6)
    .map((w) => w.word);
}
