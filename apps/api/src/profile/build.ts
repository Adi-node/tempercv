import { createHash } from 'node:crypto';
import type {
  Contact,
  ParseWarning,
  ProfileLlmOutput,
  ProfileSection,
  ResumeProfile,
} from '@tempercv/shared';

/**
 * P1.5 — turn the LLM's raw extraction into the stored Resume Profile.
 * Code owns everything the LLM must not decide:
 *
 *   - STABLE IDs: "Each has a stable ID, so findings and suggestions can
 *     point at it" (blueprint). Assigned deterministically as
 *     `<kind>:<n>`, never asked of the model.
 *   - The invented-content guard (golden rule 1: "The AI never invents
 *     facts"): every bullet, heading and subheading must EXIST in the
 *     source text, checked by skeleton containment (all non-alphanumerics
 *     stripped) — robust against pdfjs's mid-word spaces, wrapping and
 *     punctuation drift. Anything the model made up is DROPPED and
 *     counted, not stored.
 */

/**
 * Match skeleton: lowercase, alphanumeric only. "De vOps" and "DevOps"
 * share one skeleton, so pdfjs's mid-word-space artifact (documented in
 * the P1.4 log) cannot make a faithful copy look invented.
 */
export function skeleton(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export interface ProfileBuildResult {
  profile: ResumeProfile;
  /** How many fields the model invented and code dropped. */
  dropped: number;
}

function cleanNullable(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

/** Keep a field only if it exists in the source; count the invention. */
function keepExisting(
  value: string | null,
  sourceSkeleton: string,
  onDrop: () => void,
): string | null {
  if (!value) {
    return null;
  }
  if (!sourceSkeleton.includes(skeleton(value))) {
    onDrop();
    return null;
  }
  return value;
}

export function buildProfile(
  llmOutput: ProfileLlmOutput,
  contact: Contact,
  warnings: ParseWarning[],
  /** The exact text the LLM saw (masked) — the invention check's source. */
  sourceText: string,
): ProfileBuildResult {
  const sourceSkeleton = skeleton(sourceText);
  let dropped = 0;

  const sections: ProfileSection[] = [];
  for (const section of llmOutput.sections) {
    const items: ProfileSection['items'] = [];
    for (const rawItem of section.items) {
      const heading = cleanNullable(rawItem.heading);
      const subheading = cleanNullable(rawItem.subheading);
      const dates = cleanNullable(rawItem.dates);
      const bullets: string[] = [];
      for (const rawBullet of rawItem.bullets) {
        const bullet = cleanNullable(rawBullet);
        if (!bullet) {
          continue; // empty line noise, not an invention
        }
        if (!sourceSkeleton.includes(skeleton(bullet))) {
          dropped += 1; // golden rule 1: never store invented text
          continue;
        }
        bullets.push(bullet);
      }
      // Ditto the three label fields: keep only text that exists.
      const keptHeading = keepExisting(heading, sourceSkeleton, () => {
        dropped += 1;
      });
      const keptSubheading = keepExisting(subheading, sourceSkeleton, () => {
        dropped += 1;
      });
      const keptDates = keepExisting(dates, sourceSkeleton, () => {
        dropped += 1;
      });

      if (
        !keptHeading &&
        !keptSubheading &&
        !keptDates &&
        bullets.length === 0
      ) {
        continue; // nothing real survived — drop the whole item
      }
      items.push({
        id: `${section.kind}:${items.length + 1}`,
        heading: keptHeading,
        subheading: keptSubheading,
        dates: keptDates,
        bullets,
      });
    }
    if (items.length === 0) {
      continue; // a section with no real items is not stored
    }
    // The title is held to the same rule as every other label field
    // (P1.8 review): the prompt defines it as "the section's own heading
    // as written in the resume", so an invented one is an invented fact.
    // The fallback is code's own neutral label, never the LLM's words.
    const keptTitle = keepExisting(
      cleanNullable(section.title),
      sourceSkeleton,
      () => {
        dropped += 1;
      },
    );
    sections.push({
      kind: section.kind,
      title: keptTitle ?? capitalize(section.kind),
      items,
    });
  }

  return {
    profile: { sections, contact, warnings },
    dropped,
  };
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * resume_versions.content_hash — sha256 over the canonical JSON of the
 * stored content (sections + contact, warnings excluded: they describe
 * the parse, not the content). Stable for identical profiles.
 */
export function profileContentHash(profile: ResumeProfile): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        sections: profile.sections,
        contact: profile.contact,
      }),
    )
    .digest('hex');
}
