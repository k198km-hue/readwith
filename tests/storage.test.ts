import { beforeEach, describe, expect, it } from 'vitest';
import type { Lang } from '../shared/types';
import {
  addReadDate,
  addWords,
  clearProgress,
  computeStreak,
  defaultProgress,
  filterWords,
  loadProgress,
  localDateString,
  normalizeDates,
  recentWordsForCoach,
  removeWord,
  saveProgress,
  setWordPracticed,
  shiftDate,
  STORAGE_KEY,
  wordCounts,
  type Progress,
  type SavedWord,
} from '../src/storage';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

let store: MemoryStorage;

beforeEach(() => {
  store = new MemoryStorage();
  (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = store;
});

function seeded(): Progress {
  const p = defaultProgress();
  addWords(p, ['again', 'receipt', 'landlord'], 'en');
  addWords(p, ['영수증', '집주인'], 'ko');
  return p;
}

describe('progress storage', () => {
  it('starts from defaults with no saved progress', () => {
    expect(loadProgress()).toEqual({
      lang: 'en',
      level: null,
      topic: 'all',
      readDates: [],
      words: [],
      recentParagraphIds: [],
      sessionsDone: 0,
    });
  });

  it('saves and loads a round trip', () => {
    const p = seeded();
    p.level = 3;
    p.topic = 'money';
    p.lang = 'ko';
    addReadDate(p, '2027-01-01');
    saveProgress(p);
    expect(loadProgress()).toEqual(p);
  });

  it('survives corrupt or partial saved data', () => {
    store.setItem(STORAGE_KEY, '{not json');
    expect(loadProgress()).toEqual(defaultProgress());

    store.setItem(
      STORAGE_KEY,
      JSON.stringify({
        lang: 'fr',
        level: 9,
        topic: 'space',
        readDates: ['2027-01-02', 'bad', '2027-01-01', '2027-01-01', 7],
        words: [
          { word: 'again', lang: 'en', addedAt: '2027-01-01T00:00:00.000Z' },
          { word: 'AGAIN', lang: 'en', addedAt: '2027-01-01T00:00:00.000Z' },
          { word: '', lang: 'en' },
          { word: 'casa', lang: 'xx', addedAt: 5, practiced: 'yes', practiceCount: -3 },
          null,
        ],
        recentParagraphIds: ['a', 5, 'b'],
        sessionsDone: 4,
      }),
    );
    const loaded = loadProgress();
    expect(loaded.lang).toBe('en');
    expect(loaded.level).toBeNull();
    expect(loaded.topic).toBe('all');
    expect(loaded.readDates).toEqual(['2027-01-01', '2027-01-02']);
    expect(loaded.words).toHaveLength(2);
    expect(loaded.words[0]).toEqual({
      word: 'again',
      lang: 'en',
      addedAt: '2027-01-01T00:00:00.000Z',
      practiced: false,
      practiceCount: 0,
    });
    // Missing language falls back to English; junk practice fields are reset.
    expect(loaded.words[1]).toMatchObject({ word: 'casa', lang: 'en', practiced: false, practiceCount: 0 });
    expect(loaded.recentParagraphIds).toEqual(['a', 'b']);
    expect(loaded.sessionsDone).toBe(4);
  });

  it('keeps a valid saved topic', () => {
    store.setItem(STORAGE_KEY, JSON.stringify({ topic: 'neighbors' }));
    expect(loadProgress().topic).toBe('neighbors');
  });

  it('clearProgress removes saved progress only', () => {
    saveProgress(seeded());
    clearProgress();
    expect(store.getItem(STORAGE_KEY)).toBeNull();
    expect(loadProgress().words).toEqual([]);
  });
});

describe('read dates and streak', () => {
  it('adds a read date once and counts the session', () => {
    const p = defaultProgress();
    addReadDate(p, '2027-01-01');
    addReadDate(p, '2027-01-01');
    expect(p.readDates).toEqual(['2027-01-01']);
    expect(p.sessionsDone).toBe(2);
  });

  it('normalizes unsorted, duplicated and malformed dates', () => {
    expect(normalizeDates(['2027-01-03', '2027-01-01', '2027-01-03', 'nope', 4, '2027-1-1'])).toEqual([
      '2027-01-01',
      '2027-01-03',
    ]);
  });

  it('counts consecutive days ending today', () => {
    expect(computeStreak(['2026-12-30', '2026-12-31', '2027-01-01'], '2027-01-01')).toBe(3);
    expect(computeStreak(['2027-01-01'], '2027-01-01')).toBe(1);
  });

  it('keeps yesterday’s streak alive while today is not done yet', () => {
    expect(computeStreak(['2026-12-30', '2026-12-31'], '2027-01-01')).toBe(2);
  });

  it('is zero when neither today nor yesterday is recorded', () => {
    expect(computeStreak(['2026-12-29', '2026-12-30'], '2027-01-01')).toBe(0);
    expect(computeStreak([], '2027-01-01')).toBe(0);
  });

  it('stops at the first missing day', () => {
    expect(computeStreak(['2026-12-29', '2026-12-31', '2027-01-01'], '2027-01-01')).toBe(2);
  });

  it('crosses month and year boundaries', () => {
    expect(computeStreak(['2027-01-31', '2027-02-01'], '2027-02-01')).toBe(2);
    expect(computeStreak(['2026-12-31', '2027-01-01'], '2027-01-01')).toBe(2);
    expect(computeStreak(['2026-02-28', '2026-03-01'], '2026-03-01')).toBe(2);
  });

  it('handles leap days', () => {
    expect(computeStreak(['2028-02-28', '2028-02-29', '2028-03-01'], '2028-03-01')).toBe(3);
    expect(computeStreak(['2027-02-28', '2027-03-01'], '2027-03-01')).toBe(2);
  });

  it('ignores duplicates, unsorted input, junk and future dates', () => {
    expect(
      computeStreak(
        ['2027-01-01', '2026-12-31', '2026-12-31', 'bad', '', '2027-01-02', '2027-01-05'],
        '2027-01-01',
      ),
    ).toBe(2);
  });

  it('counts a long streak without drifting', () => {
    const dates: string[] = [];
    let cursor = '2026-12-01';
    for (let i = 0; i < 60; i += 1) {
      dates.push(cursor);
      cursor = shiftDate(cursor, 1);
    }
    expect(computeStreak(dates, '2027-01-29')).toBe(60);
  });

  it('shifts dates across month, year and leap-day boundaries', () => {
    expect(shiftDate('2027-01-01', -1)).toBe('2026-12-31');
    expect(shiftDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDate('2028-02-28', 1)).toBe('2028-02-29');
    expect(shiftDate('2028-02-29', 1)).toBe('2028-03-01');
    expect(shiftDate('2027-03-01', -1)).toBe('2027-02-28');
    expect(shiftDate('2027-01-31', 1)).toBe('2027-02-01');
  });

  it('rejects a malformed today string', () => {
    expect(computeStreak(['2027-01-01'], 'today')).toBe(0);
  });

  it('formats local dates as YYYY-MM-DD', () => {
    expect(localDateString(new Date(2027, 0, 1, 23, 59))).toBe('2027-01-01');
    expect(localDateString(new Date(2026, 11, 31, 0, 5))).toBe('2026-12-31');
  });
});

describe('My words', () => {
  it('adds words, de-duplicates per language and reports what is new', () => {
    const p = defaultProgress();
    expect(addWords(p, ['again', 'Again', 'again'], 'en')).toEqual(['again']);
    expect(addWords(p, ['again'], 'en')).toEqual([]);
    expect(p.words).toHaveLength(1);
    // The same spelling in another language is a separate word.
    expect(addWords(p, ['again'], 'es')).toEqual(['again']);
    expect(p.words).toHaveLength(2);
    expect(addWords(p, ['  ', ''], 'en')).toEqual([]);
    expect(p.words[0]).toMatchObject({ practiced: false, practiceCount: 0 });
    expect(typeof p.words[0]!.addedAt).toBe('string');
  });

  it('moves a re-added word to the top without losing its practised state', () => {
    const p = defaultProgress();
    addWords(p, ['first', 'second'], 'en');
    setWordPracticed(p, 'first', 'en', true);
    addWords(p, ['first'], 'en');
    expect(p.words.map((w) => w.word)).toEqual(['second', 'first']);
    expect(p.words.find((w) => w.word === 'first')!.practiced).toBe(true);
    expect(p.words.find((w) => w.word === 'first')!.practiceCount).toBe(1);
  });

  it('marks a word practised and back again', () => {
    const p = seeded();
    expect(setWordPracticed(p, 'Receipt', 'en', true)).toBe(true);
    const word = p.words.find((w) => w.word === 'receipt')!;
    expect(word.practiced).toBe(true);
    expect(typeof word.practicedAt).toBe('string');
    expect(word.practiceCount).toBe(1);
    setWordPracticed(p, 'receipt', 'en', true);
    expect(word.practiceCount).toBe(2);
    expect(setWordPracticed(p, 'receipt', 'en', false)).toBe(true);
    expect(word.practiced).toBe(false);
    expect(word.practicedAt).toBeUndefined();
    expect(setWordPracticed(p, 'missing', 'en', true)).toBe(false);
    // Same spelling in another language is untouched.
    expect(setWordPracticed(p, 'receipt', 'ko', true)).toBe(false);
  });

  it('removes one word from one language only', () => {
    const p = seeded();
    expect(removeWord(p, '영수증', 'ko')).toBe(true);
    expect(p.words.some((w) => w.word === '영수증')).toBe(false);
    expect(removeWord(p, '영수증', 'ko')).toBe(false);
    expect(p.words).toHaveLength(4);
  });

  it('filters words by language, newest first', () => {
    const p = defaultProgress();
    addWords(p, ['one'], 'en');
    addWords(p, ['dos'], 'es');
    addWords(p, ['셋'], 'ko');
    addWords(p, ['four'], 'en');
    expect(filterWords(p.words, 'all').map((w) => w.word)).toEqual(['four', '셋', 'dos', 'one']);
    expect(filterWords(p.words, 'en').map((w) => w.word)).toEqual(['four', 'one']);
    expect(filterWords(p.words, 'ko').map((w) => w.word)).toEqual(['셋']);
    expect(filterWords(p.words, 'es').map((w) => w.word)).toEqual(['dos']);
  });

  it('counts words by language', () => {
    const p = seeded();
    expect(wordCounts(p.words)).toEqual({ all: 5, en: 3, es: 0, ko: 2 });
  });

  it('sends un-practised words to the coach first, at most six, in the same language', () => {
    const p = defaultProgress();
    addWords(p, ['a1', 'a2', 'a3', 'a4'], 'en');
    setWordPracticed(p, 'a2', 'en', true);
    setWordPracticed(p, 'a4', 'en', true);
    addWords(p, ['b1', 'b2', 'b3'], 'en');
    addWords(p, ['영어아닌단어'], 'ko');
    const words = recentWordsForCoach(p, 'en');
    expect(words).toHaveLength(6);
    expect(words.slice(0, 5)).toEqual(['b3', 'b2', 'b1', 'a3', 'a1']);
    expect(words[5]).toBe('a4');
    expect(words).not.toContain('영어아닌단어');
  });

  it('keeps the bank capped at 200 words', () => {
    const p = defaultProgress();
    const many = Array.from({ length: 205 }, (_, i) => `word${i}`);
    addWords(p, many, 'en');
    expect(p.words).toHaveLength(200);
    expect(p.words[0]!.word).toBe('word5');
  });

  it('works with a plain SavedWord list from an older version', () => {
    const old: SavedWord[] = [{ word: 'again', lang: 'en' as Lang, addedAt: '2026-12-01T00:00:00.000Z' }];
    expect(filterWords(old, 'all')[0]!.practiced).toBeUndefined();
    // setWordPracticed still handles a missing practised flag cleanly.
    const p = defaultProgress();
    p.words = old.map((w) => ({ ...w }));
    expect(setWordPracticed(p, 'again', 'en', true)).toBe(true);
    expect(p.words[0]!.practiced).toBe(true);
    expect(p.words[0]!.practiceCount).toBe(1);
  });
});
