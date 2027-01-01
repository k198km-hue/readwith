import { describe, expect, it } from 'vitest';
import {
  buildCoachPrompt,
  buildRepairPrompt,
  finalizeCoachResult,
  hasShamingLanguage,
  validateModelOutput,
} from '../worker/evaluate';
import type { CoachModelOutput } from '../shared/types';

const TARGET = 'The bus was late again, so I walked to work.';

function modelOutput(overrides: Partial<CoachModelOutput> = {}): CoachModelOutput {
  return {
    heard_text: TARGET,
    words_to_practice: [],
    praise: 'You read the whole sentence clearly and calmly.',
    one_tip: 'Try “again” once more, slowly.',
    fluency: 'steady',
    ...overrides,
  };
}

describe('buildCoachPrompt', () => {
  it('includes the target sentence, the learner language and the no-shame rule', () => {
    const prompt = buildCoachPrompt({ target: TARGET, lang: 'ko', level: 2, recentWords: ['again'], mode: 'text', transcript: TARGET });
    expect(prompt).toContain(TARGET);
    expect(prompt).toContain('in Korean');
    expect(prompt).toContain('Never shame');
    expect(prompt).toContain('words_to_practice');
    expect(prompt).toContain('level is 2 of 5');
  });

  it('tells the model when audio is attached and when there is none', () => {
    const audio = buildCoachPrompt({ target: TARGET, lang: 'en', recentWords: [], mode: 'audio' });
    expect(audio).toContain('recording is attached');
    const text = buildCoachPrompt({ target: TARGET, lang: 'en', recentWords: [], mode: 'text', transcript: 'the bus' });
    expect(text).toContain('There is no audio');
    expect(text).toContain('the bus');
  });

  it('asks for only JSON on a repair', () => {
    const repaired = buildRepairPrompt('BASE', 'reply was not valid JSON');
    expect(repaired).toContain('BASE');
    expect(repaired).toContain('reply was not valid JSON');
    expect(repaired).toContain('ONLY a valid JSON object');
  });
});

describe('validateModelOutput', () => {
  it('accepts a well-formed model answer', () => {
    const result = validateModelOutput(JSON.stringify(modelOutput()));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.praise).toContain('whole sentence');
  });

  it('accepts a fenced JSON reply', () => {
    const result = validateModelOutput('```json\n' + JSON.stringify(modelOutput()) + '\n```');
    expect(result.ok).toBe(true);
  });

  it('rejects non-JSON and missing fields', () => {
    expect(validateModelOutput('I think the learner did great!').ok).toBe(false);
    expect(validateModelOutput(JSON.stringify({ heard_text: 'x', praise: 'y' })).ok).toBe(false);
    expect(
      validateModelOutput(JSON.stringify({ ...modelOutput(), praise: '   ' })).ok,
    ).toBe(false);
  });

  it('rejects an unknown fluency value', () => {
    const result = validateModelOutput(JSON.stringify({ ...modelOutput(), fluency: 'amazing' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('fluency');
  });

  it('ignores non-string items inside words_to_practice', () => {
    const result = validateModelOutput(
      JSON.stringify({ ...modelOutput(), words_to_practice: ['again', 42, null, 'work'] }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.words_to_practice).toEqual(['again', 'work']);
  });
});

describe('hasShamingLanguage', () => {
  it.each(['You got it wrong.', 'That was incorrect.', '틀렸어요', 'mal intento', 'You failed again'])(
    'flags %s',
    (text) => {
      expect(hasShamingLanguage(text)).toBe(true);
    },
  );

  it.each(['You read every word. Well done!', '아주 잘 읽으셨어요.', 'Muy bien leído.'])(
    'allows %s',
    (text) => {
      expect(hasShamingLanguage(text)).toBe(false);
    },
  );
});

describe('finalizeCoachResult', () => {
  it('recounts the words itself instead of trusting the model', () => {
    const result = finalizeCoachResult(
      modelOutput({ heard_text: 'The bus was late so I walked to work.', words_to_practice: ['again'] }),
      TARGET,
      'en',
    );
    expect(result.words_total).toBe(10);
    expect(result.words_read_correctly).toBe(9);
    expect(result.words_to_practice).toEqual(['again']);
  });

  it('adds missed words even when the model returned an empty list', () => {
    const result = finalizeCoachResult(
      modelOutput({ heard_text: 'The bus was late again so I walked.', words_to_practice: [] }),
      TARGET,
      'en',
    );
    expect(result.words_to_practice).toEqual(['to', 'work']);
  });

  it('drops words the model invented that are not in the target', () => {
    const result = finalizeCoachResult(
      modelOutput({ words_to_practice: ['bicycle', 'again'] }),
      TARGET,
      'en',
    );
    expect(result.words_to_practice).toEqual(['again']);
  });

  it('replaces shaming praise and tip with gentle deterministic text', () => {
    const result = finalizeCoachResult(
      modelOutput({ praise: 'That was wrong.', one_tip: 'You failed on again.', words_to_practice: ['again'] }),
      TARGET,
      'en',
    );
    expect(hasShamingLanguage(result.praise)).toBe(false);
    expect(hasShamingLanguage(result.one_tip)).toBe(false);
    expect(result.praise).toContain('read every word');
    expect(result.one_tip).toContain('again');
  });

  it('writes the deterministic fallback in the learner’s language', () => {
    const ko = finalizeCoachResult(modelOutput({ praise: '틀렸어요', one_tip: '실패했어요', heard_text: '' }), TARGET, 'ko');
    expect(hasShamingLanguage(ko.praise)).toBe(false);
    expect(ko.praise).toMatch(/[가-힣]/);
    expect(ko.one_tip).toMatch(/[가-힣]/);
    expect(ko.words_read_correctly).toBe(0);
  });

  it('degrades fluency deterministically when the model value is invalid', () => {
    const result = finalizeCoachResult(modelOutput({ fluency: 'opera singer', heard_text: 'The bus' }), TARGET, 'en');
    expect(['slow and careful', 'steady', 'fluent']).toContain(result.fluency);
    expect(result.fluency).toBe('slow and careful');
  });

  it('normalises whitespace in all text fields', () => {
    const result = finalizeCoachResult(
      modelOutput({ praise: '  You   read   it.  ', one_tip: ' Try\nagain. ', heard_text: '  The  bus  ' }),
      TARGET,
      'en',
    );
    expect(result.praise).toBe('You read it.');
    expect(result.one_tip).toBe('Try again.');
    expect(result.heard_text).toBe('The bus');
  });
});
