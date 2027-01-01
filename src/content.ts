import content from '../content/paragraphs.json';
import type { Lang, Level, Paragraph } from '../shared/types';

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
 * Pick today's sentence: the learner's language and level when available,
 * then the nearest level, then English. Recently read paragraphs are avoided
 * until the bank is exhausted.
 */
export function pickParagraph(lang: Lang, level: Level, recentIds: readonly string[]): Paragraph | null {
  let pool = PARAGRAPHS.filter((p) => p.lang === lang);
  if (pool.length === 0) pool = PARAGRAPHS.filter((p) => p.lang === 'en');
  if (pool.length === 0) pool = [...PARAGRAPHS];
  if (pool.length === 0) return null;

  const atLevel = pool.filter((p) => p.level === level);
  const levelPool = atLevel.length > 0 ? atLevel : nearestLevel(pool, level);
  let fresh = levelPool.filter((p) => !recentIds.includes(p.id));
  if (fresh.length === 0) {
    // Everything at this level was just read: take the nearest fresh paragraph
    // anywhere in the bank before repeating one.
    const wholeFresh = pool.filter((p) => !recentIds.includes(p.id));
    if (wholeFresh.length > 0) fresh = nearestLevel(wholeFresh, level);
  }
  const choices = fresh.length > 0 ? fresh : levelPool;
  return choices[Math.floor(Math.random() * choices.length)] ?? choices[0] ?? null;
}
