import { LEVELS, TOPICS, type CoachSuccess, type Lang, type Level, type Paragraph, type Topic, type TopicFilter } from '../shared/types';
import { CoachError, requestCoach } from './api';
import { PARAGRAPHS, pickParagraph, positionOf, stepParagraph, topicCount } from './content';
import { SPEECH_LANG, t } from './i18n';
import {
  addReadDate,
  addWords,
  clearProgress,
  computeStreak,
  defaultProgress,
  filterWords,
  loadProgress,
  localDateString,
  recentWordsForCoach,
  rememberParagraph,
  removeWord,
  saveProgress,
  setWordPracticed,
  wordCounts,
  type Progress,
} from './storage';
import { speak, stopSpeaking } from './tts';
import { classifyAttempt, type AttemptFailure } from './audio/analysis';
import { MAX_RECORD_SECONDS, uint8ToBase64 } from './audio/wav';
import { MicError, VoiceRecorder, type MicFailureCode, type RecordingOutcome } from './audio/recorder';

type Screen = 'home' | 'level' | 'setup' | 'session' | 'coach' | 'done' | 'words' | 'privacy';
type WordsFilter = Lang | 'all';
type MicPhase = 'idle' | 'requesting' | 'recording' | 'processing';
type MicFailure = AttemptFailure | MicFailureCode | 'unsupported';

const WAVE_BAR_COUNT = 20;

const HIDE_KEY = 'readwith.hidden';
const BRAND_TITLE = 'Readwith — a reading coach that never sighs';
const LANG_LABEL: Record<Lang, string> = { en: 'English', es: 'Español', ko: '한국어' };
const LANG_ORDER: readonly Lang[] = ['en', 'es', 'ko'];
const TOPIC_KEY = {
  work: 'topicWork',
  home: 'topicHome',
  money: 'topicMoney',
  neighbors: 'topicNeighbors',
  everyday: 'topicEveryday',
} as const;

interface AppState {
  progress: Progress;
  screen: Screen;
  hidden: boolean;
  returnScreen: Screen;
  paragraph: Paragraph | null;
  transcript: string;
  loading: boolean;
  errorCode: string | null;
  coach: CoachSuccess | null;
  speaking: boolean;
  ttsMessage: string | null;
  pending: AbortController | null;
  micPhase: MicPhase;
  micFailure: MicFailure | null;
  /** Where the level & topic screen returns to. */
  setupReturn: Screen;
  /** Language filter on the My words screen (not persisted). */
  wordsFilter: WordsFilter;
  /** Words newly added to My words during this session (shown on the done card). */
  sessionAddedWords: string[];
}

let recorder: VoiceRecorder | null = null;
let meterFrame = 0;
/** CSS selector to focus after the next render (keyboard focus kept across re-renders). */
let focusAfterRender: string | null = null;

function initialState(): AppState {
  let hidden = false;
  try {
    hidden = sessionStorage.getItem(HIDE_KEY) === '1';
  } catch {
    hidden = false;
  }
  return {
    progress: loadProgress(),
    screen: 'home',
    hidden,
    returnScreen: 'home',
    paragraph: null,
    transcript: '',
    loading: false,
    errorCode: null,
    coach: null,
    speaking: false,
    ttsMessage: null,
    pending: null,
    micPhase: 'idle',
    micFailure: null,
    setupReturn: 'home',
    wordsFilter: 'all',
    sessionAddedWords: [],
  };
}

const state: AppState = initialState();

// ---------------------------------------------------------------- utilities

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function lang(): Lang {
  return state.progress.lang;
}

function topicLabel(topic: TopicFilter): string {
  const l = lang();
  return topic === 'all' ? t(l, 'topicAll') : t(l, TOPIC_KEY[topic]);
}

const ICON = {
  eyeOff:
    '<svg class="icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M3 3l18 18M10.6 10.6a2 2 0 002.8 2.8M9.9 5.2A11 11 0 0112 5c5 0 9 4.5 10 7-.4 1-1.4 2.5-3 3.9M6.3 6.3C4.3 7.7 2.9 9.8 2 12c1 2.5 5 7 10 7 1.4 0 2.7-.3 3.9-.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  speaker:
    '<svg class="icon" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4zM15.5 9a4 4 0 010 6M18 6.5a7.5 7.5 0 010 11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  arrowLeft:
    '<svg class="icon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  play:
    '<svg class="icon" viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path d="M8 5.5v13l11-6.5-11-6.5z" fill="currentColor"/></svg>',
  check:
    '<svg class="icon" viewBox="0 0 24 24" width="34" height="34" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  word:
    '<svg class="icon icon-small" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M4 9.5v5h3.5L12 18V6L7.5 9.5H4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M15.5 9.5a3.5 3.5 0 010 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  mic:
    '<svg class="icon" viewBox="0 0 24 24" width="36" height="36" aria-hidden="true" focusable="false"><rect x="9" y="2.5" width="6" height="11.5" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v3.2M8.8 21.2h6.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  stopSquare:
    '<svg class="icon" viewBox="0 0 24 24" width="30" height="30" aria-hidden="true" focusable="false"><rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor"/></svg>',
  chevronLeft:
    '<svg class="icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M14.5 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chevronRight:
    '<svg class="icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M9.5 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  trash:
    '<svg class="icon icon-small" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 10.5v5.5M14 10.5v5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

function errorText(code: string): string {
  const l = lang();
  switch (code) {
    case 'rate_limited':
      return t(l, 'errRateLimited');
    case 'coach_resting':
      return t(l, 'errResting');
    case 'coach_unconfigured':
      return t(l, 'errUnconfigured');
    case 'offline':
      return t(l, 'errOffline');
    case 'empty_transcript':
      return t(l, 'errEmptyTranscript');
    default:
      return t(l, 'errGeneric');
  }
}

function fluencyLabel(value: CoachSuccess['fluency']): string {
  const l = lang();
  if (value === 'slow and careful') return t(l, 'fluencySlow');
  if (value === 'fluent') return t(l, 'fluencyFluent');
  return t(l, 'fluencySteady');
}

// ------------------------------------------------------------------ screens

function renderHome(): string {
  const l = lang();
  const p = state.progress;
  const choice = p.level
    ? t(l, 'currentChoice', { n: p.level, topic: topicLabel(p.topic) })
    : t(l, 'chooseSettings');
  return `
    <section class="screen screen-home" aria-labelledby="home-title">
      <h1 id="home-title" class="hero-title">${esc(t(l, 'tagline'))}</h1>
      <p class="lead">${esc(t(l, 'homeNote'))}</p>
      <button type="button" class="btn btn-primary btn-jumbo" data-action="start">
        ${ICON.play}
        <span>${esc(p.level ? t(l, 'continueReading') : t(l, 'startReading'))}</span>
      </button>
      <button type="button" class="choice-btn" data-action="setup" aria-label="${esc(t(l, 'chooseSettings'))}: ${esc(choice)}">
        <span class="choice-label">${esc(choice)}</span>
        <span class="choice-change" aria-hidden="true">${p.level ? `${esc(t(l, 'chooseSettings'))} ›` : '›'}</span>
      </button>
      <div class="home-links">
        <button type="button" class="btn btn-ghost" data-action="words">
          ${esc(t(l, 'myWords'))} <span class="count-badge" aria-hidden="true">${p.words.length}</span>
        </button>
        <button type="button" class="btn btn-ghost" data-action="privacy">${esc(t(l, 'privacy'))}</button>
      </div>
      <div class="lang-row" role="group" aria-label="Language">
        ${LANG_ORDER.map(
          (code) =>
            `<button type="button" class="chip ${code === l ? 'is-active' : ''}" data-action="set-lang" data-lang="${code}" aria-pressed="${code === l}">${LANG_LABEL[code]}</button>`,
        ).join('')}
      </div>
    </section>`;
}

function renderLevel(): string {
  const l = lang();
  const rows: Array<{ tag: string; text: string; level: Level }> = [
    { tag: 'A', text: t(l, 'levelLineA'), level: 1 },
    { tag: 'B', text: t(l, 'levelLineB'), level: 3 },
    { tag: 'C', text: t(l, 'levelLineC'), level: 5 },
  ];
  return `
    <section class="screen" aria-labelledby="level-title">
      <button type="button" class="btn-back" data-action="home" aria-label="${esc(t(l, 'back'))}">${ICON.arrowLeft}</button>
      <h1 id="level-title" class="screen-title">${esc(t(l, 'levelTitle'))}</h1>
      <p class="muted">${esc(t(l, 'levelHint'))}</p>
      <div class="level-lines">
        ${rows
          .map(
            (row) => `
          <button type="button" class="level-line" data-action="pick-level" data-level="${row.level}">
            <span class="level-tag" aria-hidden="true">${row.tag}</span>
            <span class="level-text">${esc(row.text)}</span>
          </button>`,
          )
          .join('')}
      </div>
      <button type="button" class="btn btn-ghost btn-wide" data-action="pick-level" data-level="1">${esc(t(l, 'levelNotSure'))}</button>
    </section>`;
}

function renderSetup(): string {
  const l = lang();
  const p = state.progress;
  const level = p.level ?? 1;
  const topic = p.topic;
  return `
    <section class="screen screen-setup" aria-labelledby="setup-title">
      <button type="button" class="btn-back" data-action="setup-back" aria-label="${esc(t(l, 'back'))}">${ICON.arrowLeft}</button>
      <h1 id="setup-title" class="screen-title">${esc(t(l, 'levelTopicTitle'))}</h1>
      <p class="muted">${esc(t(l, 'levelTopicHint'))}</p>
      <div class="choice-group" role="group" aria-labelledby="level-group-label">
        <h2 id="level-group-label" class="field-label">${esc(t(l, 'levelGroupLabel'))}</h2>
        <div class="chip-row">
          ${LEVELS.map(
            (n) =>
              `<button type="button" class="chip ${level === n ? 'is-active' : ''}" data-action="set-level" data-level="${n}" aria-pressed="${level === n}">${esc(t(l, 'levelLabel', { n }))}</button>`,
          ).join('')}
        </div>
      </div>
      <div class="choice-group" role="group" aria-labelledby="topic-group-label">
        <h2 id="topic-group-label" class="field-label">${esc(t(l, 'topicGroupLabel'))}</h2>
        <div class="chip-row">
          <button type="button" class="chip ${topic === 'all' ? 'is-active' : ''}" data-action="set-topic" data-topic="all" aria-pressed="${topic === 'all'}">${esc(t(l, 'topicAll'))}</button>
          ${TOPICS.map((tp) => {
            const count = topicCount(lang(), level, tp);
            const active = topic === tp;
            return `<button type="button" class="chip ${active ? 'is-active' : ''}" data-action="set-topic" data-topic="${tp}" aria-pressed="${active}"${count === 0 ? ' disabled' : ''}>${esc(t(l, TOPIC_KEY[tp]))} <span class="chip-count" aria-hidden="true">${count}</span></button>`;
          }).join('')}
        </div>
      </div>
      <button type="button" class="btn btn-primary btn-wide" data-action="apply-setup">${esc(t(l, 'applySetup'))}</button>
    </section>`;
}

function renderMicZone(): string {
  const l = lang();
  if (state.micPhase === 'recording') {
    const bars = Array.from({ length: WAVE_BAR_COUNT }, () => '<span class="wave-bar"></span>').join('');
    return `
      <div class="mic-panel is-live">
        <div class="rec-live">
          <div class="waveform" id="waveform" aria-hidden="true">${bars}</div>
          <p class="rec-timer" aria-hidden="true"><span id="rec-timer">0:00</span><span class="rec-limit"> / ${esc(formatSeconds(MAX_RECORD_SECONDS))}</span></p>
          <p class="rec-status" id="rec-status" role="status" aria-live="polite">${esc(t(l, 'recordingNow'))}</p>
        </div>
        <button type="button" class="btn btn-mic is-recording" data-action="stop-recording">
          <span class="mic-orb" aria-hidden="true">${ICON.stopSquare}</span>
          <span class="mic-label">${esc(t(l, 'stop'))}</span>
        </button>
      </div>`;
  }
  if (state.micPhase === 'requesting' || state.micPhase === 'processing') {
    const label = state.micPhase === 'requesting' ? t(l, 'readAloud') : t(l, 'processingAudio');
    return `
      <div class="mic-panel">
        <button type="button" class="btn btn-mic" disabled aria-busy="true">
          <span class="mic-orb" aria-hidden="true"><span class="spinner" aria-hidden="true"></span></span>
          <span class="mic-label">${esc(label)}</span>
        </button>
      </div>`;
  }
  if (state.micFailure) {
    const copy = failureCopy(state.micFailure);
    const canRetry = state.micFailure !== 'unsupported';
    return `
      <div class="mic-fail" role="alert">
        <h2 class="mic-fail-title">${esc(copy.title)}</h2>
        <p class="mic-fail-body">${esc(copy.body)}</p>
        <div class="mic-fail-actions">
          ${canRetry ? `<button type="button" class="btn btn-primary btn-small" data-action="start-recording">${esc(t(l, 'tryAgain'))}</button>` : ''}
          <button type="button" class="btn btn-ghost btn-small" data-action="type-instead">${esc(t(l, 'typeInstead'))}</button>
        </div>
      </div>`;
  }
  const busy = state.loading ? 'disabled' : '';
  return `
    <div class="mic-panel">
      <button type="button" class="btn btn-mic" data-action="start-recording" ${busy}>
        <span class="mic-orb" aria-hidden="true">${ICON.mic}</span>
        <span class="mic-label">${esc(t(l, 'readAloud'))}</span>
      </button>
      <p class="mic-sub">${esc(t(l, 'readAloudSub'))}</p>
      <p class="mic-privacy">${esc(t(l, 'micPrivacy'))}</p>
    </div>`;
}

function failureCopy(kind: MicFailure): { title: string; body: string } {
  const l = lang();
  switch (kind) {
    case 'silent':
      return { title: t(l, 'failSilentTitle'), body: t(l, 'failSilentBody') };
    case 'too_short':
      return { title: t(l, 'failShortTitle'), body: t(l, 'failShortBody') };
    case 'unclear':
      return { title: t(l, 'failUnclearTitle'), body: t(l, 'failUnclearBody') };
    case 'permission_denied':
      return { title: t(l, 'failPermissionTitle'), body: t(l, 'failPermissionBody') };
    case 'unsupported':
      return { title: t(l, 'failUnsupportedTitle'), body: t(l, 'failUnsupportedBody') };
    case 'decode_failed':
    case 'empty':
      return { title: t(l, 'failDecodeTitle'), body: t(l, 'failDecodeBody') };
    default:
      return { title: t(l, 'failUnavailableTitle'), body: t(l, 'failUnavailableBody') };
  }
}

function renderSession(): string {
  const l = lang();
  const paragraph = state.paragraph;
  if (!paragraph) return renderHome();
  const listening = state.speaking;
  const micBusy = state.micPhase !== 'idle';
  const disabled = state.loading || micBusy ? 'disabled' : '';
  const listenDisabled = micBusy ? 'disabled' : '';
  const pos = positionOf(paragraph, state.progress.topic);
  const prev = stepParagraph(paragraph, -1, state.progress.topic);
  const next = stepParagraph(paragraph, 1, state.progress.topic);
  const position = pos.index >= 0 ? t(l, 'paragraphPosition', { index: pos.index + 1, total: pos.total }) : '';
  const tags = t(l, 'currentChoice', { n: paragraph.level, topic: topicLabel(paragraph.topic) });
  return `
    <section class="screen" aria-labelledby="session-title">
      <div class="session-head">
        <button type="button" class="btn-back" data-action="home" aria-label="${esc(t(l, 'back'))}">${ICON.arrowLeft}</button>
        <button type="button" class="pill pill-btn" data-action="setup" aria-label="${esc(t(l, 'chooseSettings'))}: ${esc(tags)}">${esc(tags)}</button>
      </div>
      <h1 id="session-title" class="section-label">${esc(t(l, 'readAloudHeading'))}</h1>
      <article class="sentence-card">
        <p class="sentence" lang="${paragraph.lang}">${esc(paragraph.text)}</p>
      </article>
      <div class="para-nav">
        <button type="button" class="btn btn-ghost btn-nav" data-action="prev-paragraph" ${prev ? '' : 'disabled'}>
          ${ICON.chevronLeft}<span>${esc(t(l, 'prevParagraph'))}</span>
        </button>
        <span class="para-pos" aria-live="polite">${esc(position)}</span>
        <button type="button" class="btn btn-ghost btn-nav" data-action="next-paragraph" ${next ? '' : 'disabled'}>
          <span>${esc(t(l, 'nextParagraph'))}</span>${ICON.chevronRight}
        </button>
      </div>
      <div class="audio-actions">
        <button type="button" class="btn btn-listen" data-action="${listening ? 'stop-speech' : 'listen'}" ${listenDisabled}>
          ${ICON.speaker}<span>${esc(listening ? t(l, 'stop') : t(l, 'listen'))}</span>
        </button>
        <button type="button" class="btn btn-ghost btn-small" data-action="listen-slow" ${listenDisabled}>${esc(t(l, 'listenSlow'))}</button>
      </div>
      <p class="muted center" role="status" aria-live="polite">${listening ? esc(t(l, 'listening')) : ''}</p>
      ${state.ttsMessage ? `<p class="notice">${esc(state.ttsMessage)}</p>` : ''}
      <p class="muted">${esc(t(l, 'readAloudHint'))}</p>
      ${renderMicZone()}
      <section class="read-card" aria-labelledby="type-label">
        <p class="note">${esc(t(l, 'textPracticeNote'))}</p>
        <label id="type-label" class="field-label" for="transcript">${esc(t(l, 'typeLabel'))}</label>
        <textarea id="transcript" class="transcript" rows="3" maxlength="1500" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(t(l, 'typePlaceholder'))}" ${disabled}>${esc(state.transcript)}</textarea>
        <button type="button" class="btn btn-primary btn-wide" data-action="coach" ${disabled}>
          ${state.loading ? '<span class="spinner" aria-hidden="true"></span>' : ICON.speaker}
          <span>${esc(state.loading ? t(l, 'thinking') : t(l, 'askCoach'))}</span>
        </button>
        ${state.errorCode ? `<p class="error" role="alert">${esc(errorText(state.errorCode))}</p>` : ''}
      </section>
      <p class="ai-notice">${esc(t(l, 'aiNotice'))}</p>
    </section>`;
}

function renderCoach(): string {
  const l = lang();
  const coach = state.coach;
  const paragraph = state.paragraph;
  if (!coach) return renderSession();
  const dots = Array.from({ length: coach.words_total }, (_, i) => `<span class="dot${i < coach.words_read_correctly ? ' is-filled' : ''}"></span>`).join('');
  const wordLang = paragraph?.lang ?? l;
  const words = coach.words_to_practice;
  return `
    <section class="screen screen-coach" aria-labelledby="coach-title">
      <p class="eyebrow">${esc(t(l, 'coachTitle'))}</p>
      <h1 id="coach-title" class="coach-praise">${esc(coach.praise)}</h1>
      <p class="count-line">${esc(t(l, 'youRead', { correct: coach.words_read_correctly, total: coach.words_total }))}</p>
      <div class="dots" role="img" aria-label="${esc(t(l, 'youRead', { correct: coach.words_read_correctly, total: coach.words_total }))}">${dots}</div>
      <p class="fluency-line"><span class="muted">${esc(t(l, 'fluencyLabel'))}</span> <span class="badge">${esc(fluencyLabel(coach.fluency))}</span></p>

      <div class="heard-card">
        <h2 class="card-title">${esc(t(l, 'heardTitle'))}</h2>
        <p class="heard" lang="${l}">${coach.heard_text.length > 0 ? `“${esc(coach.heard_text)}”` : esc(t(l, 'heardEmpty'))}</p>
      </div>

      ${
        words.length > 0
          ? `<section class="practice" aria-labelledby="practice-title">
        <h2 id="practice-title" class="card-title">${esc(t(l, 'practiceTitle'))}</h2>
        <p class="muted">${esc(t(l, 'practiceHint'))}</p>
        <div class="word-chips">
          ${words
            .map(
              (word) =>
                `<button type="button" class="word-chip" data-action="say-word" data-word="${esc(word)}" data-lang="${wordLang}" aria-label="${esc(word)} — ${esc(t(l, 'voicesNote'))}">${esc(word)}${ICON.word}</button>`,
            )
            .join('')}
        </div>
      </section>`
          : ''
      }

      <div class="tip-card">
        <span class="tag">${esc(t(l, 'tipLabel'))}</span>
        <p>${esc(coach.one_tip)}</p>
      </div>

      <div class="actions">
        <button type="button" class="btn btn-primary btn-wide" data-action="again">${esc(t(l, 'oneMore'))}</button>
        <button type="button" class="btn btn-ghost btn-wide" data-action="done">${esc(t(l, 'doneForToday'))}</button>
      </div>
      <p class="ai-notice">${esc(t(l, 'aiNotice'))} ${esc(t(l, 'disclaimer'))}</p>
    </section>`;
}

function renderDone(): string {
  const l = lang();
  const p = state.progress;
  const today = localDateString();
  const streak = computeStreak(p.readDates, today);
  const streakNote = streak >= 2 ? t(l, 'doneStreakMany', { n: streak }) : streak === 1 ? t(l, 'doneStreakOne') : t(l, 'doneNoStreak');
  const added = state.sessionAddedWords;
  return `
    <section class="screen screen-done" aria-labelledby="done-title">
      <div class="done-card">
        <div class="done-mark" aria-hidden="true">${ICON.check}</div>
        <h1 id="done-title" class="screen-title">${esc(t(l, 'doneTitle'))}</h1>
        <p class="lead center">${esc(t(l, 'doneBody'))}</p>
        <p class="streak-note">${esc(streakNote)}</p>
        <div class="stats">
          <div class="stat"><span class="stat-num">${streak}</span><span class="stat-label">${esc(t(l, 'streak'))}</span></div>
          <div class="stat"><span class="stat-num">${p.readDates.length}</span><span class="stat-label">${esc(t(l, 'daysRead'))}</span></div>
          <div class="stat"><span class="stat-num">${p.words.length}</span><span class="stat-label">${esc(t(l, 'myWords'))}</span></div>
        </div>
        ${
          added.length > 0
            ? `<div class="done-words">
          <h2 class="card-title">${esc(t(l, 'newWordsLabel'))}</h2>
          <div class="word-chips">
            ${added
              .map(
                (word) =>
                  `<button type="button" class="word-chip" data-action="say-word" data-word="${esc(word)}" data-lang="${state.paragraph?.lang ?? lang()}" aria-label="${esc(word)} — ${esc(t(l, 'voicesNote'))}">${esc(word)}${ICON.word}</button>`,
              )
              .join('')}
          </div>
        </div>`
            : ''
        }
      </div>
      <div class="actions">
        <button type="button" class="btn btn-primary btn-wide" data-action="start">${esc(t(l, 'doneAnother'))}</button>
        <button type="button" class="btn btn-ghost btn-wide" data-action="home">${esc(t(l, 'backHome'))}</button>
      </div>
    </section>`;
}

function renderWords(): string {
  const l = lang();
  const p = state.progress;
  const filter = state.wordsFilter;
  const counts = wordCounts(p.words);
  const words = filterWords(p.words, filter);
  const filters: readonly WordsFilter[] = ['all', 'en', 'es', 'ko'];
  const filterLabel = (f: WordsFilter): string => (f === 'all' ? t(l, 'wordsAll') : LANG_LABEL[f]);
  return `
    <section class="screen" aria-labelledby="words-title">
      <button type="button" class="btn-back" data-action="home" aria-label="${esc(t(l, 'back'))}">${ICON.arrowLeft}</button>
      <h1 id="words-title" class="screen-title">${esc(t(l, 'wordsTitle'))}</h1>
      <p class="muted">${esc(t(l, 'wordsTotal', { n: p.words.length }))}</p>
      ${
        p.words.length === 0
          ? `<p class="muted">${esc(t(l, 'wordsEmpty'))}</p>`
          : `<div class="filter-row" role="group" aria-label="${esc(t(l, 'wordsFilterLabel'))}">
        ${filters
          .map(
            (f) =>
              `<button type="button" class="chip ${filter === f ? 'is-active' : ''}" data-action="words-filter" data-filter="${f}" aria-pressed="${filter === f}">${esc(filterLabel(f))} <span class="chip-count" aria-hidden="true">${counts[f]}</span></button>`,
          )
          .join('')}
      </div>
      ${
        words.length === 0
          ? `<p class="muted">${esc(t(l, 'wordsEmptyFilter'))}</p>`
          : `<p class="muted">${esc(t(l, 'wordsHint'))}</p>
      <ul class="word-list">
        ${words
          .map((w) => {
            const practiced = w.practiced === true;
            return `<li class="word-item${practiced ? ' is-practiced' : ''}">
            <div class="word-item-top">
              <button type="button" class="word-say" data-action="say-word" data-word="${esc(w.word)}" data-lang="${w.lang}" aria-label="${esc(w.word)} — ${esc(t(l, 'voicesNote'))}">
                <span class="word-text">${esc(w.word)}</span>${ICON.word}
              </button>
              <span class="word-lang" aria-hidden="true">${esc(LANG_LABEL[w.lang])}</span>
            </div>
            <div class="word-item-actions">
              <button type="button" class="word-act${practiced ? ' is-done' : ''}" data-action="word-practice" data-word="${esc(w.word)}" data-lang="${w.lang}" aria-pressed="${practiced}" aria-label="${esc(t(l, 'markPracticedAria', { word: w.word }))}">${practiced ? `✓ ${esc(t(l, 'practiced'))}` : esc(t(l, 'markPracticed'))}</button>
              <button type="button" class="word-act word-act-del" data-action="word-delete" data-word="${esc(w.word)}" data-lang="${w.lang}" aria-label="${esc(t(l, 'deleteWordAria', { word: w.word }))}">${ICON.trash}<span>${esc(t(l, 'deleteWord'))}</span></button>
            </div>
          </li>`;
          })
          .join('')}
      </ul>`
      }`
      }
      <button type="button" class="btn btn-danger-ghost btn-wide" data-action="clear">${esc(t(l, 'clearData'))}</button>
    </section>`;
}

function renderPrivacy(): string {
  const l = lang();
  const bullets = [t(l, 'privacy1'), t(l, 'privacy2'), t(l, 'privacy3'), t(l, 'privacy4'), t(l, 'privacy5'), t(l, 'privacy6')];
  return `
    <section class="screen" aria-labelledby="privacy-title">
      <button type="button" class="btn-back" data-action="home" aria-label="${esc(t(l, 'back'))}">${ICON.arrowLeft}</button>
      <h1 id="privacy-title" class="screen-title">${esc(t(l, 'privacyTitle'))}</h1>
      <p class="lead">${esc(t(l, 'privacyLead'))}</p>
      <ul class="bullets">
        ${bullets.map((b) => `<li>${esc(b)}</li>`).join('')}
      </ul>
      <p class="ai-notice">${esc(t(l, 'aiNotice'))} ${esc(t(l, 'disclaimer'))}</p>
      <button type="button" class="btn btn-danger-ghost btn-wide" data-action="clear">${esc(t(l, 'clearData'))}</button>
    </section>`;
}

function renderHidden(): string {
  const l = lang();
  return `
    <main id="main" tabindex="-1" class="notes-screen" aria-labelledby="notes-title">
      <h1 id="notes-title" class="notes-title">${esc(t(l, 'hiddenNotesTitle'))}</h1>
      <ul class="notes-list">
        <li>${esc(t(l, 'hiddenNote1'))}</li>
        <li>${esc(t(l, 'hiddenNote2'))}</li>
        <li>${esc(t(l, 'hiddenNote3'))}</li>
      </ul>
      <button type="button" class="notes-return" data-action="unhide">${esc(t(l, 'hiddenReturn'))}</button>
    </main>`;
}

// ------------------------------------------------------------------- render

function screenHtml(): string {
  switch (state.screen) {
    case 'home':
      return renderHome();
    case 'level':
      return renderLevel();
    case 'setup':
      return renderSetup();
    case 'session':
      return renderSession();
    case 'coach':
      return renderCoach();
    case 'done':
      return renderDone();
    case 'words':
      return renderWords();
    case 'privacy':
      return renderPrivacy();
  }
}

function render(focus = false): void {
  const app = document.getElementById('app');
  if (!app) return;
  const l = lang();
  document.documentElement.lang = l;
  document.title = state.hidden ? t(l, 'hiddenNotesTitle') : BRAND_TITLE;
  app.dataset.theme = state.hidden ? 'notes' : 'readwith';

  if (state.hidden) {
    app.dataset.screen = 'hidden';
    app.innerHTML = renderHidden();
  } else {
    app.dataset.screen = state.screen;
    app.innerHTML = `
      <div class="shell">
        <header class="topbar">
          <span class="brand" aria-hidden="true">Readwith</span>
          <button type="button" class="btn-hide" data-action="hide" aria-label="${esc(t(l, 'hideAria'))}">
            ${ICON.eyeOff}<span>${esc(t(l, 'hide'))}</span>
          </button>
        </header>
        <main id="main" tabindex="-1" class="main">
          ${screenHtml()}
        </main>
        <footer class="footer">${esc(t(l, 'privacyFooter'))}</footer>
      </div>`;
  }

  const target = focusAfterRender ?? (focus ? '#main' : null);
  focusAfterRender = null;
  if (target) {
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(target);
      if (el && !el.hasAttribute('disabled')) el.focus({ preventScroll: false });
      else document.getElementById('main')?.focus({ preventScroll: false });
    });
  }
}

function keepFocus(selector: string): void {
  focusAfterRender = selector;
}

function selectorFor(attr: 'word-practice' | 'words-filter' | 'set-level' | 'set-topic', value: string): string {
  return `[data-action="${attr}"][data-${attr === 'word-practice' ? 'word' : attr === 'words-filter' ? 'filter' : attr === 'set-level' ? 'level' : 'topic'}="${CSS.escape(value)}"]`;
}

// ------------------------------------------------------------------ actions

function go(screen: Screen): void {
  cancelMicrophone();
  stopSpeaking();
  state.speaking = false;
  if (state.pending) {
    state.pending.abort();
    state.pending = null;
    state.loading = false;
  }
  state.screen = screen;
  render(true);
}

/** Load a paragraph into the session and reset everything tied to the last one. */
function loadParagraph(paragraph: Paragraph): void {
  cancelMicrophone();
  stopSpeaking();
  state.speaking = false;
  if (state.pending) {
    state.pending.abort();
    state.pending = null;
    state.loading = false;
  }
  state.paragraph = paragraph;
  rememberParagraph(state.progress, paragraph.id);
  saveProgress(state.progress);
  state.transcript = '';
  state.coach = null;
  state.errorCode = null;
  state.ttsMessage = null;
  state.micFailure = null;
  state.micPhase = 'idle';
}

function startSession(): void {
  const p = state.progress;
  const paragraph = pickParagraph(lang(), p.level ?? 1, p.recentParagraphIds, p.topic);
  if (!paragraph) {
    go('home');
    return;
  }
  state.sessionAddedWords = [];
  loadParagraph(paragraph);
  go('session');
}

/** Move to the previous / next paragraph in the current practice pool. */
function navigateParagraph(direction: -1 | 1): void {
  const current = state.paragraph;
  if (!current || state.screen !== 'session') return;
  const next = stepParagraph(current, direction, state.progress.topic);
  if (!next) return;
  loadParagraph(next);
  const sameSelector = `[data-action="${direction === -1 ? 'prev-paragraph' : 'next-paragraph'}"]`;
  // If the same button is now disabled (end of the pool), keep focus on <main>.
  const after = stepParagraph(next, direction, state.progress.topic);
  keepFocus(after ? sameSelector : '#main');
  render();
}

function speakSentence(rate: number): void {
  const paragraph = state.paragraph;
  if (!paragraph) return;
  const ok = speak(paragraph.text, {
    langTag: SPEECH_LANG[paragraph.lang],
    rate,
    onStart: () => {
      state.speaking = true;
    },
    onEnd: () => {
      state.speaking = false;
      if (!state.hidden && (state.screen === 'session' || state.screen === 'coach')) render();
    },
  });
  if (!ok) {
    state.ttsMessage = t(lang(), 'ttsUnsupported');
    state.speaking = false;
  } else {
    state.ttsMessage = null;
    state.speaking = true;
  }
  render();
}

function speakWord(word: string, wordLang: Lang): void {
  if (!word) return;
  speak(word, { langTag: SPEECH_LANG[wordLang] ?? SPEECH_LANG[lang()], rate: 0.6 });
}

// --------------------------------------------------------------- microphone

function formatSeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function stopMeter(): void {
  if (meterFrame) {
    cancelAnimationFrame(meterFrame);
    meterFrame = 0;
  }
}

function startMeter(): void {
  stopMeter();
  const bars = Array.from(document.querySelectorAll<HTMLElement>('#waveform .wave-bar'));
  const timer = document.getElementById('rec-timer');
  const weights = bars.map((_, i) => 0.45 + 0.55 * Math.abs(Math.sin(i * 1.7 + 0.6)));
  let lastSecond = -1;
  const tick = (): void => {
    if (state.micPhase !== 'recording' || !recorder) {
      meterFrame = 0;
      return;
    }
    const level = recorder.level();
    const elapsed = recorder.elapsedMs();
    if (timer) {
      const second = Math.floor(elapsed / 1000);
      if (second !== lastSecond) {
        lastSecond = second;
        timer.textContent = formatSeconds(elapsed / 1000);
      }
    }
    const phase = performance.now() / 120;
    bars.forEach((bar, i) => {
      const wobble = 0.55 + 0.45 * Math.sin(phase + i * 0.9);
      const height = Math.max(0.12, Math.min(1, level * (weights[i] ?? 0.7) * wobble * 1.15));
      bar.style.height = `${(height * 100).toFixed(1)}%`;
      bar.classList.toggle('is-on', height > 0.18);
    });
    meterFrame = requestAnimationFrame(tick);
  };
  meterFrame = requestAnimationFrame(tick);
}

/** Stop any recording or pending microphone request right now. */
function cancelMicrophone(): void {
  stopMeter();
  if (recorder) {
    const active = recorder;
    recorder = null;
    active.cancel();
  }
  state.micPhase = 'idle';
}

function focusAction(action: string): void {
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(`[data-action="${action}"]`);
    if (el) el.focus({ preventScroll: false });
  });
}

function afterMicFailureFocus(): void {
  focusAction(state.micFailure === 'unsupported' ? 'type-instead' : 'start-recording');
}

function mapMicFailure(code: MicFailureCode): MicFailure {
  if (code === 'permission_denied') return 'permission_denied';
  if (code === 'unsupported') return 'unsupported';
  if (code === 'unavailable') return 'unavailable';
  return 'decode_failed';
}

async function startRecording(): Promise<void> {
  if (state.micPhase !== 'idle' || state.loading) return;
  if (!VoiceRecorder.supported()) {
    state.micFailure = 'unsupported';
    render();
    afterMicFailureFocus();
    return;
  }
  stopSpeaking();
  state.speaking = false;
  state.ttsMessage = null;
  state.errorCode = null;
  state.micFailure = null;
  state.micPhase = 'requesting';
  render();

  const next = new VoiceRecorder({
    onAutoStop: () => {
      void stopRecording();
    },
  });
  recorder = next;
  try {
    await next.start();
  } catch (error) {
    if (recorder === next) recorder = null;
    next.cancel();
    if (state.hidden || state.screen !== 'session') {
      state.micPhase = 'idle';
      return;
    }
    state.micPhase = 'idle';
    state.micFailure = error instanceof MicError ? mapMicFailure(error.code) : 'unsupported';
    render();
    afterMicFailureFocus();
    return;
  }
  // Hidden, Esc or navigating away while the permission prompt was open:
  // stop the tracks that just started and never show the recorder.
  if (recorder !== next || state.hidden || state.screen !== 'session') {
    if (recorder === next) recorder = null;
    next.cancel();
    return;
  }
  state.micPhase = 'recording';
  render();
  startMeter();
  focusAction('stop-recording');
}

async function stopRecording(): Promise<void> {
  if (state.micPhase !== 'recording' || !recorder) return;
  const active = recorder;
  stopMeter();
  state.micPhase = 'processing';
  render();

  let outcome: RecordingOutcome;
  try {
    outcome = await active.stop();
  } catch (error) {
    if (recorder === active) recorder = null;
    active.cancel();
    if (state.hidden || state.screen !== 'session') {
      state.micPhase = 'idle';
      return;
    }
    state.micPhase = 'idle';
    state.micFailure = error instanceof MicError ? mapMicFailure(error.code) : 'decode_failed';
    render();
    afterMicFailureFocus();
    return;
  }
  if (recorder === active) recorder = null;
  // Hide/Esc while the recording was being decoded: throw it away, send nothing.
  if (state.hidden || state.screen !== 'session') {
    state.micPhase = 'idle';
    return;
  }

  const verdict = classifyAttempt(outcome.metrics);
  if (verdict !== 'ok') {
    state.micPhase = 'idle';
    state.micFailure = verdict;
    render();
    afterMicFailureFocus();
    return;
  }
  await submitAudioCoach(outcome.wav);
}

async function submitAudioCoach(wav: Uint8Array): Promise<void> {
  const paragraph = state.paragraph;
  if (!paragraph || state.loading) return;
  state.micPhase = 'processing';
  state.loading = true;
  state.errorCode = null;
  state.coach = null;
  state.micFailure = null;
  render();

  const controller = new AbortController();
  state.pending = controller;
  try {
    const result = await requestCoach(
      {
        targetId: paragraph.id,
        audio: { mimeType: 'audio/wav', dataBase64: uint8ToBase64(wav) },
        lang: lang(),
        ...(state.progress.level ? { level: state.progress.level } : {}),
        recentWords: recentWordsForCoach(state.progress, paragraph.lang),
      },
      controller.signal,
    );
    if (state.pending !== controller) return;
    state.pending = null;
    state.loading = false;
    if (result.heard_text.trim().length === 0) {
      // Nothing was heard: treat it as the warm "let's try a little closer" retry.
      state.micPhase = 'idle';
      state.micFailure = 'unclear';
      render();
      afterMicFailureFocus();
      return;
    }
    state.micPhase = 'idle';
    state.coach = result;
    const added = addWords(state.progress, result.words_to_practice, paragraph.lang);
    state.sessionAddedWords = [...new Set([...state.sessionAddedWords, ...added])];
    saveProgress(state.progress);
    go('coach');
  } catch (error) {
    if (state.pending !== controller) return;
    state.pending = null;
    state.loading = false;
    state.micPhase = 'idle';
    if (error instanceof Error && error.name === 'AbortError') return;
    const code = error instanceof CoachError ? error.code : 'internal_error';
    if (code === 'audio_too_short') {
      state.micFailure = 'too_short';
    } else if (code === 'unsupported_audio' || code === 'payload_too_large') {
      state.micFailure = 'decode_failed';
    } else {
      state.errorCode = code;
    }
    render();
    if (state.micFailure) afterMicFailureFocus();
  }
}

async function submitCoach(): Promise<void> {
  const paragraph = state.paragraph;
  if (!paragraph || state.loading) return;
  const transcript = state.transcript.replace(/\s+/g, ' ').trim();
  if (transcript.length === 0) {
    state.errorCode = 'empty_transcript';
    render();
    const field = document.getElementById('transcript');
    if (field) field.focus();
    return;
  }
  stopSpeaking();
  state.speaking = false;
  state.loading = true;
  state.errorCode = null;
  state.coach = null;
  render();

  const controller = new AbortController();
  state.pending = controller;
  try {
    const result = await requestCoach(
      {
        targetId: paragraph.id,
        transcript,
        lang: lang(),
        ...(state.progress.level ? { level: state.progress.level } : {}),
        recentWords: recentWordsForCoach(state.progress, paragraph.lang),
      },
      controller.signal,
    );
    if (state.pending !== controller) return;
    state.pending = null;
    state.loading = false;
    state.coach = result;
    const added = addWords(state.progress, result.words_to_practice, paragraph.lang);
    state.sessionAddedWords = [...new Set([...state.sessionAddedWords, ...added])];
    saveProgress(state.progress);
    go('coach');
  } catch (error) {
    if (state.pending !== controller) return;
    state.pending = null;
    state.loading = false;
    if (error instanceof Error && error.name === 'AbortError') return;
    state.errorCode = error instanceof CoachError ? error.code : 'internal_error';
    render();
  }
}

function finishSession(): void {
  addReadDate(state.progress, localDateString());
  saveProgress(state.progress);
  state.coach = null;
  state.transcript = '';
  go('done');
}

function clearAll(): void {
  const l = lang();
  if (!window.confirm(t(l, 'clearConfirm'))) return;
  cancelMicrophone();
  clearProgress();
  const fresh = defaultProgress();
  fresh.lang = l;
  state.progress = fresh;
  saveProgress(state.progress);
  state.paragraph = null;
  state.coach = null;
  state.transcript = '';
  state.errorCode = null;
  state.micFailure = null;
  state.wordsFilter = 'all';
  state.sessionAddedWords = [];
  go('home');
}

function hide(): void {
  if (state.hidden) return;
  state.returnScreen = state.screen;
  state.hidden = true;
  state.speaking = false;
  // End any live recording and release the microphone tracks at once.
  cancelMicrophone();
  state.micFailure = null;
  stopSpeaking();
  if (state.pending) {
    state.pending.abort();
    state.pending = null;
    state.loading = false;
  }
  try {
    sessionStorage.setItem(HIDE_KEY, '1');
  } catch {
    // ignore
  }
  render(true);
}

function unhide(): void {
  if (!state.hidden) return;
  state.hidden = false;
  try {
    sessionStorage.removeItem(HIDE_KEY);
  } catch {
    // ignore
  }
  state.screen = state.returnScreen;
  render(true);
}

function handleAction(action: string, element: HTMLElement): void {
  switch (action) {
    case 'hide':
      hide();
      break;
    case 'unhide':
      unhide();
      break;
    case 'home':
      state.errorCode = null;
      go('home');
      break;
    case 'start':
      if (state.progress.level) startSession();
      else go('level');
      break;
    case 'words':
      go('words');
      break;
    case 'privacy':
      go('privacy');
      break;
    case 'set-lang': {
      const next = element.dataset.lang as Lang | undefined;
      if (next && LANG_ORDER.includes(next)) {
        state.progress.lang = next;
        if (state.progress.level && state.progress.topic !== 'all' && topicCount(next, state.progress.level, state.progress.topic) === 0) {
          state.progress.topic = 'all';
        }
        saveProgress(state.progress);
        keepFocus(`[data-action="set-lang"][data-lang="${next}"]`);
        render();
      }
      break;
    }
    case 'pick-level': {
      const value = Number(element.dataset.level);
      if (value >= 1 && value <= 5) {
        const level = Math.round(value) as Level;
        state.progress.level = level;
        if (state.progress.topic !== 'all' && topicCount(lang(), level, state.progress.topic) === 0) {
          state.progress.topic = 'all';
        }
        saveProgress(state.progress);
        startSession();
      }
      break;
    }
    case 'setup':
      if (state.screen !== 'setup') state.setupReturn = state.screen;
      go('setup');
      break;
    case 'setup-back':
      go(state.setupReturn === 'setup' ? 'home' : state.setupReturn);
      break;
    case 'set-level': {
      const value = Number(element.dataset.level);
      if (value >= 1 && value <= 5) {
        const level = Math.round(value) as Level;
        state.progress.level = level;
        if (state.progress.topic !== 'all' && topicCount(lang(), level, state.progress.topic) === 0) {
          state.progress.topic = 'all';
        }
        saveProgress(state.progress);
        keepFocus(selectorFor('set-level', String(level)));
        render();
      }
      break;
    }
    case 'set-topic': {
      const value = element.dataset.topic;
      const next: TopicFilter | null = value === 'all' ? 'all' : (TOPICS as readonly string[]).includes(value ?? '') ? (value as Topic) : null;
      if (next) {
        state.progress.topic = next;
        saveProgress(state.progress);
        keepFocus(selectorFor('set-topic', next));
        render();
      }
      break;
    }
    case 'apply-setup': {
      if (state.progress.level === null) state.progress.level = 1;
      saveProgress(state.progress);
      startSession();
      break;
    }
    case 'prev-paragraph':
      navigateParagraph(-1);
      break;
    case 'next-paragraph':
      navigateParagraph(1);
      break;
    case 'words-filter': {
      const value = element.dataset.filter;
      if (value === 'all' || (value && LANG_ORDER.includes(value as Lang))) {
        state.wordsFilter = value as WordsFilter;
        keepFocus(selectorFor('words-filter', value));
        render();
      }
      break;
    }
    case 'word-practice': {
      const word = element.dataset.word ?? '';
      const wordLang = element.dataset.lang as Lang | undefined;
      if (!word || !wordLang) break;
      const item = state.progress.words.find((w) => w.word.toLowerCase() === word.toLowerCase() && w.lang === wordLang);
      if (!item) break;
      const nowPracticed = !item.practiced;
      setWordPracticed(state.progress, word, wordLang, nowPracticed);
      saveProgress(state.progress);
      keepFocus(`[data-action="word-practice"][data-word="${CSS.escape(word)}"][data-lang="${wordLang}"]`);
      render();
      break;
    }
    case 'word-delete': {
      const word = element.dataset.word ?? '';
      const wordLang = element.dataset.lang as Lang | undefined;
      if (!word || !wordLang) break;
      removeWord(state.progress, word, wordLang);
      saveProgress(state.progress);
      render(true);
      break;
    }
    case 'listen':
      speakSentence(0.8);
      break;
    case 'listen-slow':
      speakSentence(0.6);
      break;
    case 'stop-speech':
      stopSpeaking();
      state.speaking = false;
      render();
      break;
    case 'coach':
      void submitCoach();
      break;
    case 'start-recording':
      void startRecording();
      break;
    case 'stop-recording':
      void stopRecording();
      break;
    case 'type-instead':
      state.micFailure = null;
      render();
      requestAnimationFrame(() => {
        const field = document.getElementById('transcript');
        if (field) field.focus();
      });
      break;
    case 'say-word':
      speakWord(element.dataset.word ?? '', (element.dataset.lang as Lang | undefined) ?? lang());
      break;
    case 'again':
      state.coach = null;
      state.transcript = '';
      state.errorCode = null;
      state.micFailure = null;
      go('session');
      break;
    case 'done':
      finishSession();
      break;
    case 'clear':
      clearAll();
      break;
    default:
      break;
  }
}

function bindEvents(): void {
  const app = document.getElementById('app');
  if (!app) return;

  app.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    const actionEl = target?.closest<HTMLElement>('[data-action]');
    if (!actionEl || !app.contains(actionEl)) return;
    const action = actionEl.dataset.action;
    if (action) handleAction(action, actionEl);
  });

  app.addEventListener('input', (event) => {
    const target = event.target as HTMLTextAreaElement | null;
    if (target && target.id === 'transcript') {
      state.transcript = target.value;
    }
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (state.hidden) unhide();
      else hide();
    }
  });

  // Leaving the page must never leave the microphone open.
  window.addEventListener('pagehide', () => cancelMicrophone());
  window.addEventListener('beforeunload', () => cancelMicrophone());
}

export function bootstrap(): void {
  if (PARAGRAPHS.length === 0) {
    console.error('Readwith: content bank is empty.');
  }
  bindEvents();
  render();
}
