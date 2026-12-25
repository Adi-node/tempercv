/**
 * P3.4 — improve a whole section: which bullets run, and the estimate.
 *
 * Blueprint: "Improving a whole section counts each bullet suggestion
 * individually, with an estimate shown before it runs." Contact details are
 * masked before any LLM call, so a bullet that holds them never runs.
 *
 * Pure: the web shows the estimate from the same code the server runs.
 */
import { maskSections, roastSections } from './editor';
import type { ProfileSection } from './profile';

/** The longest bullet CreateSuggestionRequestSchema takes. */
const MAX_BULLET_LENGTH = 2000;

export interface SectionTarget {
  itemId: string;
  /** The stored string, unchanged. */
  bullet: string;
}

const isBlank = (bullet: string): boolean =>
  bullet
    .replace(/\*\*/g, '')
    .replace(/^\s*[-•▪●]\s*/, '')
    .trim() === '';

/** The same test the engine makes before it throws ContactInBulletError. */
function holdsContact(
  section: ProfileSection,
  bullet: string,
  name: string | null,
): boolean {
  const clean = roastSections([
    {
      ...section,
      items: [{ ...section.items[0], bullets: [bullet] }],
    },
  ]);
  const [plain] = clean[0].items[0].bullets;
  const [masked] = maskSections(clean, name)[0].items[0].bullets;
  return masked === undefined || masked !== plain;
}

/** The bullets a section run would rewrite, in document order. */
export function sectionTargets(
  section: ProfileSection,
  name: string | null,
): SectionTarget[] {
  if (section.hidden === true) return [];
  const targets: SectionTarget[] = [];
  const seen = new Set<string>();
  for (const item of section.items) {
    for (const bullet of item.bullets) {
      const key = JSON.stringify([item.id, bullet]);
      if (
        seen.has(key) ||
        isBlank(bullet) ||
        bullet.length > MAX_BULLET_LENGTH ||
        holdsContact(section, bullet, name)
      ) {
        continue;
      }
      seen.add(key);
      targets.push({ itemId: item.id, bullet });
    }
  }
  return targets;
}

/** How many of `targets` bullets today's limit still covers. */
export function sectionEstimate(
  targets: number,
  used: number,
  limit: number,
): { run: number; skipped: number; remaining: number } {
  const remaining = Math.max(limit - used, 0);
  const run = Math.min(targets, remaining);
  return { run, skipped: targets - run, remaining };
}
