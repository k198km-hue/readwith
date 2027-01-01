import content from '../content/paragraphs.json';
import type { Paragraph } from '../shared/types';

interface ContentFile {
  schema_version: number;
  paragraphs: Paragraph[];
}

const file = content as unknown as ContentFile;

export const PARAGRAPHS: readonly Paragraph[] = file.paragraphs;

const BY_ID = new Map<string, Paragraph>(PARAGRAPHS.map((p) => [p.id, p]));

export function findParagraph(id: string): Paragraph | undefined {
  return BY_ID.get(id);
}
