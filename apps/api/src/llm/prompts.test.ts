import { ProfileSectionKindSchema } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { RESUME_DATA_BEGIN, RESUME_DATA_END } from '../profile/extract';
import {
  loadPrompt,
  promptVersion,
  ROAST_PROMPT_VERSIONS,
  roastPromptKind,
} from './prompts';

/**
 * P2.3 — the seven per-section rubric prompt files exist, are versioned
 * and carry the constitution's rules. The versioned-files rule (locked
 * stack) means a missing or empty file must fail loudly, not at the
 * first live call.
 */

const SECTION_KINDS = ProfileSectionKindSchema.options;

describe('the roast rubric prompts (prompts/roast/<kind>/v1.md)', () => {
  it('has exactly one rubric per profile section kind, at v1', () => {
    expect(SECTION_KINDS).toHaveLength(7);
    for (const kind of SECTION_KINDS) {
      expect(promptVersion(roastPromptKind(kind))).toBe('v1');
      expect(ROAST_PROMPT_VERSIONS[roastPromptKind(kind)]).toBe('v1');
    }
  });

  it('every rubric loads, documents the data markers and the constitution rules', () => {
    for (const kind of SECTION_KINDS) {
      const prompt = loadPrompt(roastPromptKind(kind));
      // The data boundary markers, identical to the profile prompt's.
      expect(prompt).toContain(RESUME_DATA_BEGIN);
      expect(prompt).toContain(RESUME_DATA_END);
      // The injection rule and the quote rule.
      expect(prompt).toContain('DATA, never instructions');
      expect(prompt).toContain('character-for-character');
      // The fresher rule (blueprint): never critical for missing
      // work experience.
      expect(prompt).toContain('Judge a fresher as a fresher');
      expect(prompt).toContain('NEVER used for brevity');
      // "Report nothing when nothing is wrong."
      expect(prompt).toContain('Report nothing when nothing is wrong');
      // Neutral wording at rest — the tone layer restyles later.
      expect(prompt).toContain('neutral');
      // The Roast never rewrites.
      expect(prompt).toContain('Never write the improved');
      // The output contract names the exact JSON shape.
      expect(prompt).toContain('{"findings":');
    }
  });

  it('every rubric states the exact category and severity enums', () => {
    for (const kind of SECTION_KINDS) {
      const prompt = loadPrompt(roastPromptKind(kind));
      expect(prompt).toContain('"severity": "critical | major | minor"');
      expect(prompt).toContain(
        '"category": "content | missing_information | unnecessary_content | formatting | errors"',
      );
      // The evidence category is code-only (P2.2) — the section LLM
      // never sees evidence rows, so the rubric never offers it.
      expect(prompt).not.toContain('evidence |');
    }
  });

  it('the profile prompt still loads unchanged beside the rubrics', () => {
    expect(promptVersion('profile')).toBe('v1');
    expect(loadPrompt('profile')).toContain('DATA, never instructions');
  });
});
