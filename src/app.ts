import type { CoachSuccess, Lang, Level, Paragraph } from '../shared/types';
import { CoachError, requestCoach } from './api';
import { PARAGRAPHS, pickParagraph } from './content';
import { SPEECH_LANG, t } from './i18n';
import {
  addReadDate,
  addWords,
  clearProgress,
  computeStreak,
  defaultProgress,
  loadProgress,
  localDateString,
  recentWordsForCoach,
  rememberParagraph,
  saveProgress,
  type Progress,
} from './storage';
import { speak, stopSpeaking } from './tts';

type Screen = 'home' | 'level' | 'session' | 'coach' | 'done' | 'words' | 'privacy';

const HIDE_KEY = 'readwith.hidden';
const BRAND_TITLE = 'Readwith — a reading coach that never sighs';
const LANG_LABEL: Record<Lang, string> = { en: 'English', es: 'Español', ko: '한국어' };
const LANG_ORDER: readonly Lang[] = ['en', 'es', 'ko'];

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
}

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
  return `
    <section class="screen screen-home" aria-labelledby="home-title">
      <p class="eyebrow">Readwith</p>
      <h1 id="home-title" class="hero-title">${esc(t(l, 'tagline'))}</h1>
      <p class="lead">${esc(t(l, 'homeNote'))}</p>
      <button type="button" class="btn btn-primary btn-jumbo" data-action="start">
        ${ICON.play}
        <span>${esc(p.level ? t(l, 'continueReading') : t(l, 'startReading'))}</span>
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

function renderSession(): string {
  const l = lang();
  const paragraph = state.paragraph;
  if (!paragraph) return renderHome();
  const listening = state.speaking;
  const disabled = state.loading ? 'disabled' : '';
  return `
    <section class="screen" aria-labelledby="session-title">
      <div class="session-head">
        <button type="button" class="btn-back" data-action="home" aria-label="${esc(t(l, 'back'))}">${ICON.arrowLeft}</button>
        <span class="pill">${esc(t(l, 'levelLabel', { n: paragraph.level }))}</span>
      </div>
      <h1 id="session-title" class="section-label">${esc(t(l, 'readAloudHeading'))}</h1>
      <article class="sentence-card">
        <p class="sentence" lang="${paragraph.lang}">${esc(paragraph.text)}</p>
      </article>
      <div class="audio-actions">
        <button type="button" class="btn btn-listen" data-action="${listening ? 'stop-speech' : 'listen'}">
          ${ICON.speaker}<span>${esc(listening ? t(l, 'stop') : t(l, 'listen'))}</span>
        </button>
        <button type="button" class="btn btn-ghost btn-small" data-action="listen-slow">${esc(t(l, 'listenSlow'))}</button>
      </div>
      <p class="muted center" role="status" aria-live="polite">${listening ? esc(t(l, 'listening')) : ''}</p>
      ${state.ttsMessage ? `<p class="notice">${esc(state.ttsMessage)}</p>` : ''}
      <p class="muted">${esc(t(l, 'readAloudHint'))}</p>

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
  return `
    <section class="screen screen-done" aria-labelledby="done-title">
      <div class="done-mark" aria-hidden="true">${ICON.check}</div>
      <h1 id="done-title" class="screen-title">${esc(t(l, 'doneTitle'))}</h1>
      <p class="lead">${esc(t(l, 'doneBody'))}</p>
      <div class="stats">
        <div class="stat"><span class="stat-num">${p.readDates.length}</span><span class="stat-label">${esc(t(l, 'daysRead'))}</span></div>
        <div class="stat"><span class="stat-num">${streak}</span><span class="stat-label">${esc(t(l, 'streak'))}</span></div>
      </div>
      <button type="button" class="btn btn-primary btn-wide" data-action="home">${esc(t(l, 'backHome'))}</button>
    </section>`;
}

function renderWords(): string {
  const l = lang();
  const words = [...state.progress.words].reverse();
  return `
    <section class="screen" aria-labelledby="words-title">
      <button type="button" class="btn-back" data-action="home" aria-label="${esc(t(l, 'back'))}">${ICON.arrowLeft}</button>
      <h1 id="words-title" class="screen-title">${esc(t(l, 'wordsTitle'))}</h1>
      ${
        words.length === 0
          ? `<p class="muted">${esc(t(l, 'wordsEmpty'))}</p>`
          : `<p class="muted">${esc(t(l, 'wordsHint'))}</p>
      <div class="word-chips">
        ${words
          .map(
            (w) =>
              `<button type="button" class="word-chip" data-action="say-word" data-word="${esc(w.word)}" data-lang="${w.lang}" aria-label="${esc(w.word)} — ${esc(t(l, 'voicesNote'))}">${esc(w.word)}${ICON.word}</button>`,
          )
          .join('')}
      </div>`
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

  if (focus) {
    requestAnimationFrame(() => {
      const main = document.getElementById('main');
      if (main) main.focus({ preventScroll: false });
    });
  }
}

// ------------------------------------------------------------------ actions

function go(screen: Screen): void {
  stopSpeaking();
  state.speaking = false;
  state.screen = screen;
  render(true);
}

function startSession(): void {
  const p = state.progress;
  const paragraph = pickParagraph(lang(), p.level ?? 1, p.recentParagraphIds);
  if (!paragraph) {
    go('home');
    return;
  }
  state.paragraph = paragraph;
  rememberParagraph(p, paragraph.id);
  saveProgress(p);
  state.transcript = '';
  state.coach = null;
  state.errorCode = null;
  state.ttsMessage = null;
  go('session');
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
    addWords(state.progress, result.words_to_practice, paragraph.lang);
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
  clearProgress();
  const fresh = defaultProgress();
  fresh.lang = l;
  state.progress = fresh;
  saveProgress(state.progress);
  state.paragraph = null;
  state.coach = null;
  state.transcript = '';
  state.errorCode = null;
  go('home');
}

function hide(): void {
  if (state.hidden) return;
  state.returnScreen = state.screen;
  state.hidden = true;
  state.speaking = false;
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
        saveProgress(state.progress);
        render();
      }
      break;
    }
    case 'pick-level': {
      const value = Number(element.dataset.level);
      if (value >= 1 && value <= 5) {
        state.progress.level = Math.round(value) as Level;
        saveProgress(state.progress);
        startSession();
      }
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
    case 'say-word':
      speakWord(element.dataset.word ?? '', (element.dataset.lang as Lang | undefined) ?? lang());
      break;
    case 'again':
      state.coach = null;
      state.transcript = '';
      state.errorCode = null;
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
}

export function bootstrap(): void {
  if (PARAGRAPHS.length === 0) {
    console.error('Readwith: content bank is empty.');
  }
  bindEvents();
  render();
}
