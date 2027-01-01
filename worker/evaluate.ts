import {
  FLUENCY_VALUES,
  type CoachModelOutput,
  type CoachResult,
  type Fluency,
  type Lang,
} from '../shared/types';
import {
  evaluateReading,
  mergePracticeWords,
  splitDisplayWords,
} from '../shared/alignment';

export type CoachMode = 'audio' | 'text';

export interface PromptInput {
  target: string;
  lang: Lang;
  level?: number;
  recentWords: readonly string[];
  mode: CoachMode;
  transcript?: string;
}

const LANGUAGE_NAME: Record<Lang, string> = {
  en: 'English',
  es: 'Spanish',
  ko: 'Korean',
};

/** Build the single prompt sent to the model for one coaching turn. */
export function buildCoachPrompt(input: PromptInput): string {
  const language = LANGUAGE_NAME[input.lang];
  const lines: string[] = [
    'You are Readwith, a patient reading coach for an adult who is learning to read.',
    'The learner was asked to read this sentence aloud:',
    `"${input.target}"`,
    '',
  ];

  if (input.mode === 'audio') {
    lines.push("The learner's recording is attached to this message. Listen to it carefully before answering.");
  } else {
    lines.push(
      'There is no audio in this request. The learner typed the words they read aloud:',
      `"${input.transcript ?? ''}"`,
      'Compare that transcription with the sentence word by word.',
    );
  }

  if (typeof input.level === 'number') {
    lines.push(`The learner's reading level is ${input.level} of 5 (1 is the easiest).`);
  }
  if (input.recentWords.length > 0) {
    lines.push(`Words this learner has been practising lately: ${input.recentWords.join(', ')}.`);
  }

  lines.push(
    '',
    'Rules:',
    '- Never shame, grade or scold. Never use words like "wrong", "incorrect", "mistake", "failed" or "bad".',
    `- praise: one warm, specific sentence in ${language}, spoken to an adult (at most 22 words). Say what the learner did well.`,
    `- one_tip: one short, concrete tip in ${language} (at most 22 words). Name at most one thing to practise.`,
    '- words_to_practice: words copied exactly from the sentence above that the learner missed or stumbled on. Use an empty list if they read every word clearly. Never invent words that are not in the sentence.',
    "- heard_text: exactly what you heard the learner say, word for word, in the learner's language. If the recording is silent or unintelligible, use an empty string.",
    '- fluency: one of "slow and careful", "steady", "fluent".',
    '- If the recording is silent or too short, do not invent praise about reading: be gentle and honest.',
    '- Do not give medical, legal, financial or mental-health advice. You only coach reading.',
    '- Return ONLY JSON that matches the required schema.',
  );
  return lines.join('\n');
}

export function buildRepairPrompt(basePrompt: string, reason: string): string {
  return [
    basePrompt,
    '',
    `Your previous answer could not be used (${reason}).`,
    'Reply again with ONLY a valid JSON object that matches the schema exactly:',
    '{"heard_text": string, "words_to_practice": string[], "praise": string, "one_tip": string, "fluency": "slow and careful" | "steady" | "fluent"}',
  ].join('\n');
}

export type ValidationResult =
  | { ok: true; value: CoachModelOutput }
  | { ok: false; reason: string };

const MAX_PRAISE_CHARS = 260;
const MAX_TIP_CHARS = 260;
const MAX_HEARD_CHARS = 1200;

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

/** Parse + validate the model's JSON. Anything unusable triggers one repair call. */
export function validateModelOutput(rawText: string): ValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(rawText));
  } catch {
    return { ok: false, reason: 'reply was not valid JSON' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'reply was not a JSON object' };
  }
  const value = parsed as Record<string, unknown>;

  if (typeof value.heard_text !== 'string') {
    return { ok: false, reason: 'heard_text must be a string' };
  }
  if (value.heard_text.length > MAX_HEARD_CHARS * 2) {
    return { ok: false, reason: 'heard_text is too long' };
  }
  if (typeof value.praise !== 'string' || value.praise.trim().length === 0) {
    return { ok: false, reason: 'praise must be a non-empty string' };
  }
  if (typeof value.one_tip !== 'string' || value.one_tip.trim().length === 0) {
    return { ok: false, reason: 'one_tip must be a non-empty string' };
  }
  if (!Array.isArray(value.words_to_practice)) {
    return { ok: false, reason: 'words_to_practice must be an array of strings' };
  }
  const words = value.words_to_practice.filter((w): w is string => typeof w === 'string').slice(0, 30);
  if (typeof value.fluency !== 'string' || !(FLUENCY_VALUES as readonly string[]).includes(value.fluency)) {
    return { ok: false, reason: `fluency must be one of: ${FLUENCY_VALUES.join(', ')}` };
  }

  return {
    ok: true,
    value: {
      heard_text: value.heard_text.trim().slice(0, MAX_HEARD_CHARS),
      words_to_practice: words,
      praise: value.praise.trim().slice(0, MAX_PRAISE_CHARS),
      one_tip: value.one_tip.trim().slice(0, MAX_TIP_CHARS),
      fluency: value.fluency,
    },
  };
}

/** Words that would make a coaching line feel like a scolding. */
const SHAMING_PATTERNS: readonly RegExp[] = [
  /\bwrong\b/i,
  /\bincorrect(ly)?\b/i,
  /\bmistake(s)?\b/i,
  /\bfail(ed|ure|ing)?\b/i,
  /\bbad(ly)?\b/i,
  /\bterrible\b/i,
  /\bawful\b/i,
  /\bstupid\b/i,
  /\blazy\b/i,
  /\bshame(ful)?\b/i,
  /\bdisappoint(ed|ing)?\b/i,
  /틀렸|틀리|잘못했|못했|실패|바보|한심|부끄/,
  /\bmal\b|\bincorrect[oa]\b|\berror\b|\btonto\b|\bvergüenza\b|\bverguenza\b|\bfracas/i,
];

export function hasShamingLanguage(text: string): boolean {
  return SHAMING_PATTERNS.some((pattern) => pattern.test(text));
}

function fallbackPraise(lang: Lang, allCorrect: boolean): string {
  if (lang === 'ko') {
    return allCorrect
      ? '문장의 모든 단어를 끝까지 읽으셨어요. 소리 내어 읽어 주셔서 고맙습니다.'
      : '오늘 소리 내어 끝까지 읽어 주셔서 고맙습니다. 그것만으로 충분히 잘하고 계세요.';
  }
  if (lang === 'es') {
    return allCorrect
      ? 'Leíste todas las palabras de la oración en voz alta. Gracias por leer conmigo hoy.'
      : 'Gracias por leer en voz alta hoy. Eso ya es un buen paso.';
  }
  return allCorrect
    ? 'You read every word in that sentence out loud, and you did it calmly.'
    : 'Thank you for reading out loud today. That took courage, and it counts.';
}

function fallbackTip(lang: Lang, practiceWord: string | undefined): string {
  if (lang === 'ko') {
    return practiceWord
      ? `‘${practiceWord}’를 한 번 더 듣고 천천히 따라 읽어 보세요.`
      : '문장을 한 번 더 듣고, 천천히 소리 내어 따라 읽어 보세요.';
  }
  if (lang === 'es') {
    return practiceWord
      ? `Escucha «${practiceWord}» otra vez y repítelo despacio.`
      : 'Escucha la oración una vez más y léela despacio en voz alta.';
  }
  return practiceWord
    ? `Listen to “${practiceWord}” once more, then say it slowly.`
    : 'Listen to the sentence once more, then read it slowly with the speaker.';
}

function cleanLine(text: string, max: number): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

function fallbackFluency(ratio: number): Fluency {
  if (ratio >= 0.6) return 'steady';
  return 'slow and careful';
}

/**
 * Turn the model's answer into the final coach result:
 *  - recount words with deterministic alignment (LCS) against the target;
 *  - keep only practice words that truly exist in the target;
 *  - remove any shaming language from praise/tip;
 *  - fall back to a deterministic fluency label if needed.
 */
export function finalizeCoachResult(model: CoachModelOutput, targetText: string, lang: Lang): CoachResult {
  const evaluation = evaluateReading(targetText, model.heard_text);
  const total = evaluation.words_total;
  const correct = model.heard_text.trim().length === 0 ? 0 : evaluation.words_read_correctly;
  const allCorrect = total > 0 && correct === total;

  const wordsToPractice = mergePracticeWords(targetText, model.words_to_practice, evaluation.missed_words);
  const practiceWord = wordsToPractice.find((word) => word.length >= 3) ?? wordsToPractice[0];

  let praise = cleanLine(model.praise, MAX_PRAISE_CHARS);
  if (praise.length === 0 || hasShamingLanguage(praise)) praise = fallbackPraise(lang, allCorrect);

  let oneTip = cleanLine(model.one_tip, MAX_TIP_CHARS);
  if (oneTip.length === 0 || hasShamingLanguage(oneTip)) oneTip = fallbackTip(lang, practiceWord);

  const fluency: Fluency = (FLUENCY_VALUES as readonly string[]).includes(model.fluency)
    ? (model.fluency as Fluency)
    : fallbackFluency(total === 0 ? 0 : correct / total);

  return {
    heard_text: cleanLine(model.heard_text, MAX_HEARD_CHARS),
    words_total: total,
    words_read_correctly: correct,
    words_to_practice: wordsToPractice,
    praise,
    one_tip: oneTip,
    fluency,
  };
}

/** Used by tests and the content validator to count words the same way the app does. */
export function countWords(text: string): number {
  return splitDisplayWords(text).length;
}
