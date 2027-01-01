import { describe, expect, it } from 'vitest';
import {
  evaluateReading,
  mergePracticeWords,
  normalizeWord,
  splitDisplayWords,
  tokenize,
} from '../shared/alignment';

describe('normalizeWord / tokenize', () => {
  it('lowercases and trims punctuation from the edges only', () => {
    expect(normalizeWord('Again,')).toBe('again');
    expect(normalizeWord('“Thursday”')).toBe('thursday');
    expect(normalizeWord("don't")).toBe("don't");
    expect(normalizeWord('again.')).toBe('again');
  });

  it('keeps letters from any language and drops pure punctuation tokens', () => {
    expect(splitDisplayWords('The bus — was late.')).toEqual(['The', 'bus', 'was', 'late']);
    expect(tokenize('회의가 목요일 오후로 옮겨졌다.')).toEqual(['회의가', '목요일', '오후로', '옮겨졌다']);
  });
});

describe('evaluateReading', () => {
  const target = 'The bus was late again, so I walked to work.';

  it('counts every word when the reader reads the sentence exactly', () => {
    const result = evaluateReading(target, target);
    expect(result.words_total).toBe(10);
    expect(result.words_read_correctly).toBe(10);
    expect(result.missed_words).toEqual([]);
  });

  it('finds the one skipped word without shifting the rest out of place', () => {
    const result = evaluateReading(target, 'The bus was late so I walked to work.');
    expect(result.words_total).toBe(10);
    expect(result.words_read_correctly).toBe(9);
    expect(result.missed_words).toEqual(['again']);
  });

  it('ignores case and punctuation differences', () => {
    const result = evaluateReading(target, 'the bus was late again so i walked to work');
    expect(result.words_read_correctly).toBe(10);
  });

  it('tolerates an inserted word', () => {
    const result = evaluateReading(target, 'The bus was very late again so I walked to work.');
    expect(result.words_read_correctly).toBe(10);
    expect(result.missed_words).toEqual([]);
  });

  it('returns zero and all words when nothing was heard', () => {
    const result = evaluateReading(target, '');
    expect(result.words_read_correctly).toBe(0);
    expect(result.missed_words.length).toBeGreaterThan(0);
    expect(result.missed_words).toContain('again');
  });

  it('counts repeated target words each time they occur', () => {
    const result = evaluateReading('go go now', 'go now');
    expect(result.words_total).toBe(3);
    expect(result.words_read_correctly).toBe(2);
    expect(result.missed_words).toEqual(['go']);
  });

  it('handles Korean sentences tokenised by spaces', () => {
    const sentence = '회의가 목요일 오후로 옮겨졌다.';
    const result = evaluateReading(sentence, '회의가 목요일 오후로 옮겨졌다');
    expect(result.words_total).toBe(4);
    expect(result.words_read_correctly).toBe(4);
  });
});

describe('mergePracticeWords', () => {
  const target = 'The bus was late again, so I walked to work.';

  it('keeps only real target words and orders them like the sentence', () => {
    const merged = mergePracticeWords(target, ['work', 'bicycle', 'again'], ['again']);
    expect(merged).toEqual(['again', 'work']);
  });

  it('splits multi-word suggestions and drops words that are not in the target', () => {
    const merged = mergePracticeWords(target, ['late again', 'airplane'], []);
    expect(merged).toEqual(['late', 'again']);
  });

  it('de-duplicates and caps the list', () => {
    const words = Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ');
    const targetLong = words;
    const merged = mergePracticeWords(targetLong, words.split(' '), words.split(' '));
    expect(merged.length).toBe(8);
    expect(new Set(merged).size).toBe(8);
  });

  it('is empty when nothing was missed and the model suggests nothing', () => {
    expect(mergePracticeWords(target, [], [])).toEqual([]);
  });
});
