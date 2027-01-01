import { describe, expect, it } from 'vitest';
import content from '../content/paragraphs.json';
import { PARAGRAPHS, pickParagraph, poolFor, positionOf, stepParagraph, topicCount } from '../src/content';
import { splitDisplayWords } from '../shared/alignment';
import { TOPICS, type Lang, type Level, type Paragraph, type Topic } from '../shared/types';
import { hasShamingLanguage } from '../worker/evaluate';

const MAX_WORDS: Record<number, number> = { 1: 10, 2: 13, 3: 17, 4: 22, 5: 28 };
const paragraphs = (content as { paragraphs: Paragraph[] }).paragraphs;

function wordsOf(p: Paragraph): number {
  return splitDisplayWords(p.text).length;
}

function byLangLevel(lang: Lang, level: Level): Paragraph[] {
  return paragraphs.filter((p) => p.lang === lang && p.level === level);
}

describe('content bank (D4: 100 adult paragraphs)', () => {
  it('has unique ids and valid fields', () => {
    expect(PARAGRAPHS.length).toBe(100);
    const ids = new Set<string>();
    for (const p of paragraphs) {
      expect(p.id).toMatch(/^(en|es|ko)-l[1-5]-[a-z]+-\d{2}$/);
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
      expect(['en', 'es', 'ko']).toContain(p.lang);
      expect([1, 2, 3, 4, 5]).toContain(p.level);
      expect(TOPICS).toContain(p.topic);
    }
  });

  it('holds the planned bank shape: EN 50 · KO 30 · ES 20', () => {
    const totals: Record<string, number> = {};
    for (const p of paragraphs) totals[p.lang] = (totals[p.lang] ?? 0) + 1;
    expect(totals).toEqual({ en: 50, ko: 30, es: 20 });
  });

  it('has the planned count at every language and level', () => {
    const expected: Record<Lang, number> = { en: 10, ko: 6, es: 4 };
    for (const lang of ['en', 'ko', 'es'] as Lang[]) {
      for (let level = 1; level <= 5; level += 1) {
        expect(byLangLevel(lang, level as Level).length, `${lang}-l${level}`).toBe(expected[lang]);
      }
    }
  });

  it('covers all five everyday topics in every language', () => {
    for (const lang of ['en', 'ko', 'es'] as Lang[]) {
      for (const topic of TOPICS) {
        const count = paragraphs.filter((p) => p.lang === lang && p.topic === topic).length;
        expect(count, `${lang}:${topic}`).toBeGreaterThan(0);
      }
    }
  });

  it('keeps every paragraph inside its level word limit', () => {
    for (const p of paragraphs) {
      const words = wordsOf(p);
      expect(words, p.id).toBeGreaterThanOrEqual(3);
      expect(words, p.id).toBeLessThanOrEqual(MAX_WORDS[p.level]!);
    }
  });

  it('gets gradually longer with each level (English and Spanish)', () => {
    for (const lang of ['en', 'es'] as Lang[]) {
      const means = [1, 2, 3, 4, 5].map((level) => {
        const list = byLangLevel(lang, level as Level);
        return list.reduce((sum, p) => sum + wordsOf(p), 0) / list.length;
      });
      for (let i = 1; i < means.length; i += 1) {
        expect(means[i], `${lang} level ${i + 1} vs ${i}`).toBeGreaterThan(means[i - 1]!);
      }
    }
  });

  it('starts clean, ends with punctuation and is single-spaced', () => {
    for (const p of paragraphs) {
      expect(p.text, p.id).toBe(p.text.trim());
      expect(p.text, p.id).toMatch(/[.!?]$/);
      expect(p.text, p.id).not.toMatch(/\s{2,}/);
    }
  });

  it('is written for adults: never childlike, never shaming', () => {
    const childlike = /\b(bunny|teddy|mommy|daddy|kiddo|yay|woohoo|oopsie|tummy|potty|naughty)\b|아가|토끼야|냠냠|멍멍|야옹/i;
    for (const p of paragraphs) {
      expect(childlike.test(p.text), p.id).toBe(false);
      expect(hasShamingLanguage(p.text), `${p.id} → ${p.text}`).toBe(false);
    }
  });

  it('uses Hangul only in Korean paragraphs and has no duplicate texts', () => {
    const seen = new Set<string>();
    for (const p of paragraphs) {
      const hangul = /[가-힣]/.test(p.text);
      expect(hangul, p.id).toBe(p.lang === 'ko');
      const key = p.text.toLowerCase();
      expect(seen.has(key), p.id).toBe(false);
      seen.add(key);
    }
  });
});

describe('topic pools', () => {
  it('filters by language, level and topic', () => {
    const pool = poolFor('en', 3 as Level, 'money');
    expect(pool.length).toBeGreaterThan(0);
    expect(pool.every((p) => p.lang === 'en' && p.level === 3 && p.topic === 'money')).toBe(true);
    expect(pool.length).toBe(topicCount('en', 3 as Level, 'money'));
  });

  it("returns the whole level when a topic has nothing at that level", () => {
    // Spanish level 4 has no money paragraph; the pool falls back to the level.
    expect(topicCount('es', 4 as Level, 'money')).toBe(0);
    const pool = poolFor('es', 4 as Level, 'money');
    expect(pool.length).toBe(byLangLevel('es', 4 as Level).length);
  });

  it('returns all topics for the "all" filter', () => {
    const pool = poolFor('ko', 2 as Level, 'all');
    expect(pool.length).toBe(6);
    const topics = new Set(pool.map((p) => p.topic));
    expect(topics.size).toBe(5);
  });
});

describe('pickParagraph', () => {
  it('picks the requested language and level when available', () => {
    const picked = pickParagraph('en', 3 as Level, []);
    expect(picked).not.toBeNull();
    expect(picked!.lang).toBe('en');
    expect(picked!.level).toBe(3);
  });

  it('respects the chosen topic when it has paragraphs', () => {
    for (let i = 0; i < 20; i += 1) {
      const picked = pickParagraph('ko', 4 as Level, [], 'money');
      expect(picked!.lang).toBe('ko');
      expect(picked!.level).toBe(4);
      expect(picked!.topic).toBe('money');
    }
  });

  it('keeps the level when falling back to English for an unknown language', () => {
    const picked = pickParagraph('fr' as Lang, 5 as Level, []);
    expect(picked!.lang).toBe('en');
    expect(picked!.level).toBe(5);
  });

  it('avoids recently read paragraphs when it can', () => {
    const first = pickParagraph('ko', 1 as Level, []);
    const recent = paragraphs.filter((p) => p.lang === 'ko' && p.level === 1).map((p) => p.id);
    const second = pickParagraph('ko', 1 as Level, recent);
    expect(second!.id).not.toBe(first!.id);
    expect(recent).not.toContain(second!.id);
  });

  it('stays inside the topic while fresh paragraphs remain', () => {
    const topicPool = poolFor('en', 4 as Level, 'work');
    const recent = topicPool.slice(0, topicPool.length - 1).map((p) => p.id);
    const picked = pickParagraph('en', 4 as Level, recent, 'work');
    expect(picked!.id).toBe(topicPool[topicPool.length - 1]!.id);
  });

  it('falls back to English when the language has no paragraphs', () => {
    const picked = pickParagraph('fr' as Lang, 1 as Level, []);
    expect(picked!.lang).toBe('en');
  });

  it('never returns null while the bank has paragraphs', () => {
    expect(pickParagraph('en', 1 as Level, PARAGRAPHS.map((p) => p.id))).not.toBeNull();
  });
});

describe('positionOf and stepParagraph', () => {
  it('walks a topic pool from first to last and stops at the ends', () => {
    const pool = poolFor('en', 2 as Level, 'home');
    expect(pool.length).toBeGreaterThanOrEqual(2);
    const first = pool[0]!;
    expect(positionOf(first, 'home')).toMatchObject({ index: 0, total: pool.length });
    expect(stepParagraph(first, -1, 'home')).toBeNull();

    let current = first;
    const visited: string[] = [current.id];
    for (let guard = 0; guard < 20; guard += 1) {
      const next = stepParagraph(current, 1, 'home');
      if (!next) break;
      visited.push(next.id);
      current = next;
    }
    expect(visited).toEqual(pool.map((p) => p.id));
    expect(stepParagraph(current, 1, 'home')).toBeNull();
  });

  it('steps through the whole level for "all"', () => {
    const pool = poolFor('ko', 3 as Level, 'all');
    expect(pool.length).toBe(6);
    const mid = pool[2]!;
    expect(stepParagraph(mid, -1, 'all')!.id).toBe(pool[1]!.id);
    expect(stepParagraph(mid, 1, 'all')!.id).toBe(pool[3]!.id);
  });

  it('still walks the level when the current paragraph is outside the topic filter', () => {
    const levelPool = poolFor('en', 1 as Level, 'all');
    const outside = levelPool.find((p) => p.topic !== 'work');
    expect(outside).toBeDefined();
    const pos = positionOf(outside!, 'work' as Topic);
    expect(pos.total).toBe(levelPool.length);
    expect(pos.pool.map((p) => p.id)).toEqual(levelPool.map((p) => p.id));
  });
});
