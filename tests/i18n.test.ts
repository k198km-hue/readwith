import { describe, expect, it } from 'vitest';
import { LANGS, type Lang } from '../shared/types';
import { t, type MessageKey } from '../src/i18n';
import { hasShamingLanguage } from '../worker/evaluate';

const FAILURE_KEYS: readonly MessageKey[] = [
  'readAloud',
  'readAloudSub',
  'recordingNow',
  'processingAudio',
  'typeInstead',
  'micPrivacy',
  'readAloudHint',
  'textPracticeNote',
  'failSilentTitle',
  'failSilentBody',
  'failShortTitle',
  'failShortBody',
  'failUnclearTitle',
  'failUnclearBody',
  'failPermissionTitle',
  'failPermissionBody',
  'failUnavailableTitle',
  'failUnavailableBody',
  'failUnsupportedTitle',
  'failUnsupportedBody',
  'failDecodeTitle',
  'failDecodeBody',
];

const ALL_KEYS: readonly MessageKey[] = [
  ...FAILURE_KEYS,
  'tagline',
  'startReading',
  'hide',
  'listen',
  'stop',
  'tryAgain',
  'errRateLimited',
  'errResting',
  'errUnconfigured',
  'errOffline',
  'errGeneric',
  'coachTitle',
  'oneMore',
  'doneForToday',
];

/** D3/D4 UI copy: level & topic selection, paragraph navigation, My words, done card. */
const D4_KEYS: readonly MessageKey[] = [
  'levelTopicTitle',
  'levelTopicHint',
  'levelGroupLabel',
  'topicGroupLabel',
  'topicAll',
  'topicWork',
  'topicHome',
  'topicMoney',
  'topicNeighbors',
  'topicEveryday',
  'currentChoice',
  'chooseSettings',
  'applySetup',
  'prevParagraph',
  'nextParagraph',
  'paragraphPosition',
  'wordsFilterLabel',
  'wordsAll',
  'wordsEmptyFilter',
  'markPracticed',
  'practiced',
  'markPracticedAria',
  'deleteWord',
  'deleteWordAria',
  'wordsTotal',
  'doneTitle',
  'doneBody',
  'doneStreakMany',
  'doneStreakOne',
  'doneNoStreak',
  'newWordsLabel',
  'doneAnother',
  'myWords',
  'wordsTitle',
  'wordsHint',
  'wordsEmpty',
  'backHome',
];

describe('i18n — microphone and failure copy in EN · ES · KO', () => {
  it('has non-empty copy for every key in every language', () => {
    for (const lang of LANGS) {
      for (const key of ALL_KEYS) {
        const value = t(lang, key);
        expect(typeof value).toBe('string');
        expect(value.trim().length, `${lang}:${key}`).toBeGreaterThan(0);
        expect(value).not.toContain('undefined');
      }
    }
  });

  it('translates the microphone button and failure messages (not English fallbacks)', () => {
    const enRead = t('en', 'readAloud');
    expect(t('es', 'readAloud')).not.toBe(enRead);
    expect(t('ko', 'readAloud')).toMatch(/[가-힣]/);
    expect(t('es', 'readAloud')).toMatch(/^Leer/);

    for (const lang of ['es', 'ko'] as Lang[]) {
      for (const key of ['failSilentBody', 'failShortBody', 'failUnclearBody', 'failPermissionBody'] as const) {
        expect(t(lang, key), `${lang}:${key}`).not.toBe(t('en', key));
      }
    }
  });

  it('never uses shaming language in any microphone or failure message', () => {
    for (const lang of LANGS) {
      for (const key of FAILURE_KEYS) {
        const value = t(lang, key);
        expect(hasShamingLanguage(value), `${lang}:${key} → ${value}`).toBe(false);
      }
    }
  });

  it('has every D3/D4 UI string in all three languages, never shaming', () => {
    for (const lang of LANGS) {
      for (const key of D4_KEYS) {
        const value = t(lang, key);
        expect(value.trim().length, `${lang}:${key}`).toBeGreaterThan(0);
        expect(value, `${lang}:${key}`).not.toContain('undefined');
        expect(hasShamingLanguage(value), `${lang}:${key} → ${value}`).toBe(false);
      }
    }
    // Localised, not English fallbacks.
    for (const key of ['levelTopicTitle', 'topicWork', 'prevParagraph', 'nextParagraph', 'markPracticed', 'deleteWord', 'doneTitle', 'doneAnother'] as const) {
      expect(t('ko', key), `ko:${key}`).toMatch(/[가-힣]/);
      expect(t('es', key), `es:${key}`).not.toBe(t('en', key));
      expect(t('ko', key), `ko:${key}`).not.toBe(t('en', key));
    }
    // Topic labels are distinct and all five exist.
    for (const lang of LANGS) {
      const labels = (['topicWork', 'topicHome', 'topicMoney', 'topicNeighbors', 'topicEveryday'] as const).map((k) => t(lang, k));
      expect(new Set(labels).size, lang).toBe(5);
      expect(labels).not.toContain(t(lang, 'topicAll'));
    }
  });

  it('keeps placeholders consistent across languages', () => {
    const withVars: readonly MessageKey[] = [
      'currentChoice',
      'paragraphPosition',
      'markPracticedAria',
      'deleteWordAria',
      'wordsTotal',
      'doneStreakMany',
      'youRead',
      'levelLabel',
      'doneStreakOne',
    ];
    for (const key of withVars) {
      const placeholders = (text: string) => (text.match(/\{[a-z]+\}/g) ?? []).sort().join(',');
      const en = placeholders(t('en', key));
      for (const lang of LANGS) {
        expect(placeholders(t(lang, key)), `${lang}:${key}`).toBe(en);
      }
    }
    expect(t('ko', 'paragraphPosition', { index: 2, total: 10 })).toContain('2');
    expect(t('ko', 'paragraphPosition', { index: 2, total: 10 })).toContain('10');
  });

  it('keeps the three retry messages distinct and warm (question-free of blame words)', () => {
    for (const lang of LANGS) {
      const titles = [t(lang, 'failSilentTitle'), t(lang, 'failShortTitle'), t(lang, 'failUnclearTitle')];
      expect(new Set(titles).size).toBe(3);
      for (const title of titles) {
        expect(title.length).toBeGreaterThan(4);
        expect(hasShamingLanguage(title)).toBe(false);
      }
    }
  });

  it('translates the whole Snap a sign / label screen in EN · ES · KO, never shaming', () => {
    const snapKeys: readonly MessageKey[] = [
      'snapButton',
      'snapTitle',
      'snapLead',
      'snapTake',
      'snapTakeSub',
      'snapPrivacy',
      'snapPhotoAlt',
      'snapReading',
      'snapCancel',
      'snapSummaryLabel',
      'snapWordsTitle',
      'snapWordsHint',
      'snapSayAria',
      'snapSave',
      'snapSaved',
      'snapNoneTitle',
      'snapNoneBody',
      'snapAnother',
      'snapErrTypeTitle',
      'snapErrTypeBody',
      'snapErrLargeTitle',
      'snapErrLargeBody',
      'snapErrDecodeTitle',
      'snapErrDecodeBody',
      'snapErrGenericTitle',
      'snapErrGenericBody',
    ];
    for (const lang of LANGS) {
      for (const key of snapKeys) {
        const value = t(lang, key);
        expect(value.trim().length, `${lang}:${key}`).toBeGreaterThan(0);
        expect(value, `${lang}:${key}`).not.toContain('undefined');
        expect(hasShamingLanguage(value), `${lang}:${key} → ${value}`).toBe(false);
      }
    }
    for (const key of ['snapButton', 'snapTitle', 'snapTake', 'snapSave', 'snapNoneTitle', 'snapAnother'] as const) {
      expect(t('ko', key), `ko:${key}`).toMatch(/[가-힣]/);
      expect(t('ko', key), `ko:${key}`).not.toBe(t('en', key));
      expect(t('es', key), `es:${key}`).not.toBe(t('en', key));
    }
    // The word-hearing label keeps its {word} placeholder in every language.
    for (const lang of LANGS) {
      expect(t(lang, 'snapSayAria')).toContain('{word}');
    }
    expect(t('en', 'snapSayAria', { word: 'renewal' })).toContain('renewal');
  });
});
