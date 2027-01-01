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
});
