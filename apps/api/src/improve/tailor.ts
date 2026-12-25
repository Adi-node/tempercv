/**
 * P3.5 — tailor for a job: the part code does.
 *
 * Blueprint: "Tailor for job | Code scores relevance, one LLM call explains
 * | A new version with projects and bullets reordered, plus suggestions".
 * This module only reorders. It never changes, adds or drops any text, so it
 * cannot invent a fact ("The AI never invents facts").
 */
import {
  type JdKeywords,
  type ProfileItem,
  type ProfileSection,
  profileSectionLines,
} from '@tempercv/shared';
import { findSkillLabels } from '../roast/jd/keywords';

/** How the extractor joins the members of an either-will-do entry. */
const EITHER = ' or ';
const REQUIRED_WEIGHT = 2;
const PREFERRED_WEIGHT = 1;

export interface TailorResult {
  /** The reordered copy. Unchanged objects are shared with the input. */
  sections: ProfileSection[];
  /** Keyword entries found on the visible resume, required first. */
  matched: string[];
  /** Keyword entries not found on it, required first. */
  missing: string[];
  /** What moved, in plain words; empty when nothing did. */
  moves: string[];
}

interface Scored<T> {
  value: T;
  from: number;
  score: number;
  /** The skills that earned the score, for the explanation. */
  hits: string[];
}

function score<T>(
  value: T,
  from: number,
  texts: string[],
  keywords: JdKeywords,
): Scored<T> {
  const found = findSkillLabels(texts);
  const hits = new Set<string>();
  let total = 0;
  const count = (entries: string[], weight: number) => {
    for (const entry of entries) {
      const present = entry.split(EITHER).filter((label) => found.has(label));
      if (present.length === 0) continue;
      total += weight;
      for (const label of present) hits.add(label);
    }
  };
  count(keywords.required, REQUIRED_WEIGHT);
  count(keywords.preferred, PREFERRED_WEIGHT);
  return { value, from, score: total, hits: [...hits] };
}

/** Highest score first; ties keep their original order. */
function rank<T>(
  values: T[],
  textsOf: (value: T) => string[],
  keywords: JdKeywords,
): Scored<T>[] {
  return values
    .map((value, from) => score(value, from, textsOf(value), keywords))
    .sort((a, b) => b.score - a.score || a.from - b.from);
}

const itemTexts = (item: ProfileItem): string[] => [
  ...[item.heading, item.subheading].filter((text) => text !== null),
  ...item.bullets,
];

function itemName(item: ProfileItem, noun: string): string {
  const name = (item.heading ?? item.subheading ?? '')
    .replaceAll('**', '')
    .trim();
  return name ? `"${name}"` : `an untitled ${noun}`;
}

export function tailorSections(
  sections: ProfileSection[],
  keywords: JdKeywords,
): TailorResult {
  const moves: string[] = [];

  const tailored = sections.map((section) => {
    const { kind } = section;
    if (section.hidden || (kind !== 'projects' && kind !== 'experience')) {
      return section;
    }
    const noun = kind === 'projects' ? 'project' : 'role';

    // Experience stays in the order given: it is a chronology.
    let items = section.items;
    if (kind === 'projects') {
      const ranked = rank(items, itemTexts, keywords);
      ranked.forEach(({ value, from, hits }, to) => {
        // Only the items that rose; the rest merely made room for them.
        if (to >= from) return;
        const name = itemName(value, noun);
        moves.push(
          `Moved ${name.startsWith('"') ? `the project ${name}` : name} to position ${to + 1} (matches ${hits.join(', ')}).`,
        );
      });
      items = ranked.map((entry) => entry.value);
    }

    const reordered = items.map((item) => {
      const ranked = rank(item.bullets, (bullet) => [bullet], keywords);
      if (ranked.every((entry, to) => entry.from === to)) return item;
      moves.push(`Reordered the bullets of ${itemName(item, noun)}.`);
      return { ...item, bullets: ranked.map((entry) => entry.value) };
    });

    const changed = reordered.some((item, i) => item !== section.items[i]);
    return changed ? { ...section, items: reordered } : section;
  });

  const onResume = findSkillLabels(
    sections.filter((s) => !s.hidden).flatMap(profileSectionLines),
  );
  const entries = [...keywords.required, ...keywords.preferred];
  const has = (entry: string) =>
    entry.split(EITHER).some((label) => onResume.has(label));

  return {
    sections: tailored,
    matched: entries.filter(has),
    missing: entries.filter((entry) => !has(entry)),
    moves,
  };
}
