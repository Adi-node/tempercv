import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * P1.5 — versioned prompt files (locked stack: "Prompts: versioned files
 * under apps/api/prompts/ — never inline prompt strings. Bump PROMPT_VERSION
 * to bust caches"). The directory name IS the version: bumping
 * PROMPT_VERSIONS.profile to 'v2' makes the loader read v2.md, and future
 * cache keys pick the new version up without touching call sites.
 *
 * Each file is the SYSTEM prompt of its call; the user message is composed
 * by code (the masked data wrapped in markers) so no prompt string lives in
 * TS and the data boundary is always drawn by code, never by the model.
 */

const PROMPTS_ROOT = fileURLToPath(new URL('../../prompts/', import.meta.url));

export const PROMPT_VERSIONS = {
  profile: 'v1',
} as const;

export type PromptKind = keyof typeof PROMPT_VERSIONS;

export function promptVersion(kind: PromptKind): string {
  return PROMPT_VERSIONS[kind];
}

/** Load a prompt file. Throws loudly if it is missing — fail fast. */
export function loadPrompt(kind: PromptKind): string {
  const path = join(PROMPTS_ROOT, kind, `${PROMPT_VERSIONS[kind]}.md`);
  const text = readFileSync(path, 'utf8');
  if (!text.trim()) {
    throw new Error(`prompt file is empty: ${path}`);
  }
  return text;
}
