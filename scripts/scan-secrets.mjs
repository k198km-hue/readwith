#!/usr/bin/env node
/**
 * Scans the repository (tracked + untracked, minus build output and deps) for
 * anything that looks like a secret. Never prints a matched value.
 * Run: npm run scan:secrets
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.wrangler', 'coverage', '.cache']);
const SKIP_FILES = new Set(['.dev.vars', 'package-lock.json']);

const PATTERNS = [
  { name: 'Google API key', regex: /AIza[0-9A-Za-z_-]{30,}/ },
  { name: 'GitHub token', regex: /\b(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|gho_[A-Za-z0-9]{30,})\b/ },
  { name: 'OpenAI-style key', regex: /\bsk-[A-Za-z0-9_-]{24,}\b/ },
  { name: 'Slack token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'Private key block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
];

const findings = [];
let scanned = 0;

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full);
    } else if (stat.isFile()) {
      if (SKIP_FILES.has(entry)) continue;
      if (stat.size > 2_000_000) continue;
      const text = readFileSync(full, 'utf8');
      scanned += 1;
      for (const pattern of PATTERNS) {
        if (pattern.regex.test(text)) {
          findings.push(`${relative(root, full)}: ${pattern.name}`);
        }
      }
      const envKey = process.env.GEMINI_API_KEY;
      if (envKey && envKey.length >= 16 && text.includes(envKey)) {
        findings.push(`${relative(root, full)}: contains the live GEMINI_API_KEY value`);
      }
    }
  }
}

walk(root);

if (findings.length > 0) {
  console.error('Secret scan found potential leaks:');
  for (const finding of findings) console.error(` - ${finding}`);
  process.exit(1);
}
console.log(`Secret scan clean: ${scanned} files checked, 0 findings.`);
