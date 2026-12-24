import type {
  ParsedResume,
  ProfileLlmOutput,
  ResumeProfile,
} from '@tempercv/shared';
import { maskContactDetails, ProfileLlmOutputSchema } from '@tempercv/shared';
import type { LlmClient } from '../llm/client';
import { LlmInvalidOutputError } from '../llm/errors';
import { loadPrompt } from '../llm/prompts';
import type { ResumesStore } from '../resumes/store';
import type { VersionsStore } from '../versions/store';
import { buildProfile, profileContentHash } from './build';
import { extractContact } from './extract-contact';

/**
 * P1.5 — the profile-extraction pipeline step (blueprint: "An LLM turns
 * the text into the Resume Profile. Zod validates the output."). Runs as
 * a pg-boss job: parse result in, base resume_versions row out.
 *
 * The privacy chain, enforced here and in the LLM client:
 *   1. Contact is extracted by CODE (never the LLM).
 *   2. The text is masked before it goes anywhere near a prompt.
 *   3. The client scans the outgoing prompt and refuses on any hit.
 *   4. This step asserts the known name did not survive masking.
 */

/** The data boundary markers — drawn by code, documented in the prompt file. */
export const RESUME_DATA_BEGIN = '<<<BEGIN_RESUME_DATA';
export const RESUME_DATA_END = 'END_RESUME_DATA>>>';

/** Data must not be able to close its own block and speak as instructions. */
const DATA_MARKER_RE = /(?:BEGIN|END)_RESUME_DATA/gi;

export function wrapResumeAsData(text: string): string {
  return `${RESUME_DATA_BEGIN}\n${text.replace(DATA_MARKER_RE, ' ')}\n${RESUME_DATA_END}`;
}

export interface ProfileExtractionDeps {
  resumes: ResumesStore;
  versions: VersionsStore;
  llm: LlmClient;
  log?: (line: string) => void;
}

export async function extractProfile(
  deps: ProfileExtractionDeps,
  resumeId: string,
  signal?: AbortSignal,
): Promise<void> {
  const log = deps.log ?? ((line: string) => console.log(line));

  const parse: ParsedResume | null =
    await deps.resumes.getParseResult(resumeId);
  if (!parse) {
    // The resume was deleted before the job ran — nothing to do, and
    // nothing to fail: deleting must never produce stuck jobs.
    log(`profile: resume=${shortId(resumeId)} no longer exists, skipping`);
    return;
  }

  const contact = extractContact(parse);
  const { text: maskedText, masked } = maskContactDetails(
    parse.text,
    contact.name,
  );
  if (
    contact.name &&
    maskedText.toLowerCase().includes(contact.name.toLowerCase())
  ) {
    // The masker replaces every occurrence — a survivor is a bug. Fail
    // loudly rather than send anything.
    throw new Error(
      'profile: masking failed — the person name survived it; refusing to call the LLM',
    );
  }
  log(
    `profile: resume=${shortId(resumeId)} masked ` +
      `(name=${masked.name} email=${masked.email} phone=${masked.phone} url=${masked.url})`,
  );

  const llmOut: ProfileLlmOutput = await deps.llm.generate({
    kind: 'profile',
    schema: ProfileLlmOutputSchema,
    system: loadPrompt('profile'),
    user: wrapResumeAsData(maskedText),
    // Blueprint: "Analysis and judging use low temperature" — extraction
    // is the most deterministic call we make.
    temperature: 0,
    signal,
  });

  const { profile, dropped } = buildProfile(
    llmOut,
    contact,
    parse.warnings,
    maskedText,
  );
  if (profile.sections.length === 0) {
    // A resume that passed P1.4's not-a-resume gate always has content;
    // zero surviving sections means the output was garbage all the way
    // down — permanent, with the honest message.
    throw new LlmInvalidOutputError(
      new Error('no section of the resume survived validation'),
    );
  }

  await deps.versions.createBaseVersion(
    resumeId,
    profile,
    profileContentHash(profile),
  );
  await deps.resumes.setProfileStatus(resumeId, 'ready', null);
  log(
    `profile: resume=${shortId(resumeId)} stored — ` +
      `sections=${profile.sections.length} items=${countItems(profile)} ` +
      `dropped=${dropped}`,
  );
}

function shortId(id: string): string {
  return id.slice(0, 8);
}

function countItems(profile: ResumeProfile): number {
  return profile.sections.reduce((n, s) => n + s.items.length, 0);
}
