#!/usr/bin/env node
/**
 * Validates content/paragraphs.json against the Readwith content rules.
 * Run: npm run validate:content
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = join(root, 'content', 'paragraphs.json');

const LANGS = ['en', 'es', 'ko'];
const TOPICS = ['work', 'home', 'money', 'neighbors', 'everyday'];
const MAX_WORDS = { 1: 10, 2: 13, 3: 17, 4: 22, 5: 28 };
const MIN_WORDS = 3;
const ID_PATTERN = /^(en|es|ko)-l([1-5])-([a-z]+)-(\d{2})$/;
// Tone guard: Readwith is written for adults, never in a childlike voice.
const CHILDLIKE = /\b(bunny|teddy|mommy|daddy|kiddo|yay|woohoo|oopsie)\b|아가|토끼야|냠냠/iu;

const errors = [];
const warnings = [];

let data;
try {
  data = JSON.parse(readFileSync(file, 'utf8'));
} catch (error) {
  console.error(`Could not read ${file}: ${error.message}`);
  process.exit(1);
}

if (data.schema_version !== 1) errors.push('schema_version must be 1');
if (!Array.isArray(data.paragraphs)) {
  errors.push('paragraphs must be an array');
} else {
  const ids = new Set();
  const counts = {};
  for (const [index, p] of data.paragraphs.entries()) {
    const where = `paragraphs[${index}] (${p && p.id ? p.id : 'no id'})`;
    if (typeof p !== 'object' || p === null) {
      errors.push(`${where}: not an object`);
      continue;
    }
    const idMatch = typeof p.id === 'string' ? ID_PATTERN.exec(p.id) : null;
    if (!idMatch) errors.push(`${where}: id must look like en-l1-home-01`);
    if (ids.has(p.id)) errors.push(`${where}: duplicate id`);
    ids.add(p.id);
    if (!LANGS.includes(p.lang)) errors.push(`${where}: lang must be one of ${LANGS.join(', ')}`);
    if (!Number.isInteger(p.level) || p.level < 1 || p.level > 5) errors.push(`${where}: level must be 1-5`);
    if (!TOPICS.includes(p.topic)) errors.push(`${where}: topic must be one of ${TOPICS.join(', ')}`);
    if (idMatch) {
      if (idMatch[1] !== p.lang) errors.push(`${where}: id language does not match lang`);
      if (Number(idMatch[2]) !== p.level) errors.push(`${where}: id level does not match level`);
      if (idMatch[3] !== p.topic) errors.push(`${where}: id topic does not match topic`);
    }

    if (typeof p.text !== 'string') {
      errors.push(`${where}: text must be a string`);
      continue;
    }
    const text = p.text;
    if (text !== text.trim() || text !== text.replace(/\s+/g, ' ')) {
      errors.push(`${where}: text must be single-spaced and trimmed`);
    }
    if (/[\u0000-\u001f\u007f]/.test(text)) errors.push(`${where}: text has control characters`);
    if (!/[.!?]$/.test(text)) errors.push(`${where}: text should end with . ! or ?`);
    if (CHILDLIKE.test(text)) errors.push(`${where}: text sounds childlike — write for an adult`);
    const words = text.split(' ').filter(Boolean).length;
    if (words < MIN_WORDS) errors.push(`${where}: too short (${words} words)`);
    if (words > (MAX_WORDS[p.level] ?? 99)) {
      errors.push(`${where}: ${words} words is over the level ${p.level} limit of ${MAX_WORDS[p.level]}`);
    }
    const key = `${p.lang}-l${p.level}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }

  for (const lang of LANGS) {
    if (!data.paragraphs.some((p) => p.lang === lang)) warnings.push(`no paragraphs for language "${lang}"`);
  }
  for (let level = 1; level <= 5; level += 1) {
    if (!data.paragraphs.some((p) => p.level === level)) warnings.push(`no paragraphs for level ${level}`);
  }
  console.log(`Paragraphs: ${data.paragraphs.length}`);
  console.table(counts);
}

for (const warning of warnings) console.warn(`warn: ${warning}`);
if (errors.length > 0) {
  for (const error of errors) console.error(`error: ${error}`);
  console.error(`\nContent validation failed with ${errors.length} error(s).`);
  process.exit(1);
}
console.log('Content validation passed.');
