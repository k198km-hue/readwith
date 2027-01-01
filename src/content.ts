import content from '../content/paragraphs.json';
import type { Lang, Level, Paragraph, Topic, TopicFilter } from '../shared/types';

interface ContentFile {
  schema_version: number;
  paragraphs: Paragraph[];
}

const file = content as unknown as ContentFile;

export const PARAGRAPHS: readonly Paragraph[] = file.paragraphs;

function nearestLevel(candidates: readonly Paragraph[], level: Level): Paragraph[] {
  if (candidates.length === 0) return [];
  const distance = (p: Paragraph): number => Math.abs(p.level - level);
  const minDistance = Math.min(...candidates.map(distance));
  return candidates.filter((p) => distance(p) === minDistance);
}

/**
 * The reading pool for a language, level and topic, in bank order.
 * Falls back gracefully: a topic with no paragraph at that level uses the whole
 * level; a level with no paragraph uses the nearest level; a language with none
 * uses English.
 */
export function poolFor(lang: Lang, level: Level, topic: TopicFilter = 'all'): Paragraph[] {
  const sameLang = PARAGRAPHS.filter((p) => p.lang === lang);
  const byLang = sameLang.length > 0 ? sameLang : PARAGRAPHS.filter((p) => p.lang === 'en');
  const pool = byLang.length > 0 ? byLang : [...PARAGRAPHS];
  if (pool.length === 0) return [];

  const atLevel = pool.filter((p) => p.level === level);
  const levelPool = atLevel.length > 0 ? atLevel : nearestLevel(pool, level);
  if (topic !== 'all') {
    const withTopic = levelPool.filter((p) => p.topic === topic);
    if (withTopic.length > 0) return withTopic;
  }
  return levelPool;
}

/** How many paragraphs a topic has at a language + level (0 = not offered there). */
export function topicCount(lang: Lang, level: Level, topic: Topic): number {
  const sameLang = PARAGRAPHS.filter((p) => p.lang === lang);
  const pool = sameLang.length > 0 ? sameLang : PARAGRAPHS.filter((p) => p.lang === 'en');
  return pool.filter((p) => p.level === level && p.topic === topic).length;
}

/**
 * Pick today's paragraph: the learner's language, level and topic when
 * available, then the nearest level, then English. Recently read paragraphs
 * are avoided until the bank is exhausted.
 */
export function pickParagraph(
  lang: Lang,
  level: Level,
  recentIds: readonly string[],
  topic: TopicFilter = 'all',
): Paragraph | null {
  const pool = poolFor(lang, level, topic);
  if (pool.length === 0) return null;

  let fresh = pool.filter((p) => !recentIds.includes(p.id));
  if (fresh.length === 0) {
    // Everything in this pool was just read: take a fresh paragraph from the
    // same language (keeping the topic when it can) before repeating one.
    const langPool = PARAGRAPHS.filter((p) => p.lang === pool[0]!.lang);
    const withTopic = topic !== 'all' ? langPool.filter((p) => p.topic === topic) : [];
    const wholeFresh = (withTopic.length > 0 ? withTopic : langPool).filter((p) => !recentIds.includes(p.id));
    if (wholeFresh.length > 0) fresh = nearestLevel(wholeFresh, level);
  }
  const choices = fresh.length > 0 ? fresh : pool;
  return choices[Math.floor(Math.random() * choices.length)] ?? choices[0] ?? null;
}

export interface ParagraphPosition {
  index: number;
  total: number;
  pool: Paragraph[];
}

/** Where a paragraph sits in its practice pool (1-based index is `index + 1`). */
export function positionOf(paragraph: Paragraph, topic: TopicFilter = 'all'): ParagraphPosition {
  const pool = poolFor(paragraph.lang, paragraph.level, topic);
  const index = pool.findIndex((p) => p.id === paragraph.id);
  if (index >= 0) return { index, total: pool.length, pool };
  // The current paragraph is outside the chosen topic (e.g. the topic changed):
  // still let Previous / Next move through its level.
  const levelPool = poolFor(paragraph.lang, paragraph.level, 'all');
  return { index: levelPool.findIndex((p) => p.id === paragraph.id), total: levelPool.length, pool: levelPool };
}

/** Previous (-1) or next (+1) paragraph in the same practice pool, or null at the ends. */
export function stepParagraph(paragraph: Paragraph, direction: -1 | 1, topic: TopicFilter = 'all'): Paragraph | null {
  const { index, pool } = positionOf(paragraph, topic);
  if (index < 0) return null;
  return pool[index + direction] ?? null;
}

