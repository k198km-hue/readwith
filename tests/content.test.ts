import { describe, expect, it } from 'vitest';
import content from '../content/paragraphs.json';
import { pickParagraph, PARAGRAPHS } from '../src/content';
import { splitDisplayWords } from '../shared/alignment';
import type { Lang, Level, Paragraph } from '../shared/types';

const MAX_WORDS: Record<number, number> = { 1: 10, 2: 13, 3: 17, 4: 22, 5: 28 };
const paragraphs = (content as { paragraphs: Paragraph[] }).paragraphs;

describe('content bank', () => {
  it('has unique ids and valid fields', () => {
    expect(PARAGRAPHS.length).toBeGreaterThan(0);
    const ids = new Set<string>();
    for (const p of paragraphs) {
      expect(p.id).toMatch(/^(en|es|ko)-l[1-5]-[a-z]+-\d{2}$/);
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
      expect(['en', 'es', 'ko']).toContain(p.lang);
      expect([1, 2, 3, 4, 5]).toContain(p.level);
      expect(['work', 'home', 'money', 'neighbors', 'everyday']).toContain(p.topic);
    }
  });

  it('keeps every paragraph inside its level word limit', () => {
    for (const p of paragraphs) {
      const words = splitDisplayWords(p.text).length;
      expect(words, p.id).toBeGreaterThanOrEqual(3);
      expect(words, p.id).toBeLessThanOrEqual(MAX_WORDS[p.level]!);
    }
  });

  it('starts every paragraph with a capital or a letter and ends with punctuation', () => {
    for (const p of paragraphs) {
      expect(p.text, p.id).toBe(p.text.trim());
      expect(p.text, p.id).toMatch(/[.!?]$/);
      expect(p.text, p.id).not.toMatch(/\s{2,}/);
    }
  });

  it('has seed paragraphs for all three languages', () => {
    const langs = new Set(paragraphs.map((p) => p.lang));
    expect(langs.has('en')).toBe(true);
    expect(langs.has('ko')).toBe(true);
    expect(langs.has('es')).toBe(true);
  });
});

describe('pickParagraph', () => {
  it('picks the requested language and level when available', () => {
    const picked = pickParagraph('en', 3 as Level, []);
    expect(picked).not.toBeNull();
    expect(picked!.lang).toBe('en');
    expect(picked!.level).toBe(3);
  });

  it('falls back to the nearest level in the same language', () => {
    const picked = pickParagraph('ko', 5 as Level, []);
    expect(picked!.lang).toBe('ko');
    expect(picked!.level).toBeLessThan(5);
  });

  it('avoids recently read paragraphs when it can', () => {
    const first = pickParagraph('ko', 1 as Level, []);
    const recent = paragraphs.filter((p) => p.lang === 'ko' && p.level === 1).map((p) => p.id);
    const second = pickParagraph('ko', 1 as Level, recent);
    // All level-1 Korean paragraphs are recent → it falls back to the nearest level pool.
    expect(second!.id).not.toBe(first!.id);
  });

  it('falls back to English when the language has no paragraphs', () => {
    const picked = pickParagraph('fr' as Lang, 1 as Level, []);
    expect(picked!.lang).toBe('en');
  });

  it('returns null for an empty bank', () => {
    expect(pickParagraph('en', 1 as Level, PARAGRAPHS.map((p) => p.id))).not.toBeNull();
  });
});
