import {
  findContactDetails,
  maskContactDetails,
  type ProfileSection,
} from '@tempercv/shared';

/**
 * P2.9 — the eval's INDEPENDENT checks over a finished roast. Deliberately
 * shares no quote logic with report.ts: a bug there must not hide itself
 * here. Pure functions; nothing is logged.
 *
 * Blueprint: "Every quote is checked to exist in the source text, by
 * code." · "Report nothing when nothing is wrong. Findings per section
 * are capped." · contact details are masked before any LLM call.
 */

export interface EvalFinding {
  category: string;
  quote: string | null;
  itemRef: string | null;
  neutralReason: string;
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

function sectionLines(section: ProfileSection): string[] {
  const lines = [section.title];
  for (const item of section.items) {
    for (const field of [item.heading, item.subheading, item.dates]) {
      if (field !== null) lines.push(field);
    }
    lines.push(...item.bullets);
  }
  return lines.map(collapse).filter((l) => l !== '');
}

export interface QuoteCheck {
  /** Findings that carry a non-empty quote. */
  quoted: number;
  verified: number;
  /** Indexes of findings whose quote is no line of the source (invented). */
  invented: number[];
  /** Of the invented, how many do appear in the UNMASKED parse text. */
  onlyUnmasked: number;
}

/**
 * A quote must sit within ONE line of the stored profile sections or of
 * the contact-masked parse text.
 */
export function checkQuotes(
  findings: ReadonlyArray<EvalFinding>,
  sections: ProfileSection[],
  parseText: string,
  name: string | null,
): QuoteCheck {
  const source = [
    ...sections.flatMap(sectionLines),
    ...maskContactDetails(parseText, name).text.split('\n').map(collapse),
  ];
  const unmasked = parseText.split('\n').map(collapse);
  const result: QuoteCheck = {
    quoted: 0,
    verified: 0,
    invented: [],
    onlyUnmasked: 0,
  };
  findings.forEach((finding, index) => {
    const quote = collapse(finding.quote ?? '');
    if (quote === '') return;
    result.quoted += 1;
    if (source.some((line) => line.includes(quote))) {
      result.verified += 1;
      return;
    }
    result.invented.push(index);
    if (unmasked.some((line) => line.includes(quote))) {
      result.onlyUnmasked += 1;
    }
  });
  return result;
}

/** How many entries repeat an earlier key (empty keys never count). */
function repeats(keys: string[]): number {
  const present = keys.filter((k) => k !== '');
  return present.length - new Set(present).size;
}

export function countDuplicates(findings: ReadonlyArray<EvalFinding>): {
  sameQuoteAndCategory: number;
  sameReason: number;
} {
  return {
    sameQuoteAndCategory: repeats(
      findings.map((f) => {
        const quote = collapse(f.quote ?? '');
        return quote === '' ? '' : JSON.stringify([quote, f.category]);
      }),
    ),
    sameReason: repeats(findings.map((f) => collapse(f.neutralReason))),
  };
}

/** The section a finding shows under, or null = global. */
export function sectionIndexOf(
  finding: EvalFinding,
  sections: ProfileSection[],
): number | null {
  const quote = collapse(finding.quote ?? '');
  const holdsQuote = (lines: string[]) =>
    quote !== '' && lines.some((line) => line.includes(quote));
  if (finding.itemRef !== null) {
    // Item ids can repeat across same-kind sections: the quote decides.
    const withId = sections.flatMap((section, index) =>
      section.items.some((item) => item.id === finding.itemRef) ? [index] : [],
    );
    const match = withId.find((i) => holdsQuote(sectionLines(sections[i])));
    if (match !== undefined) return match;
    if (withId.length > 0) return withId[0];
  }
  const index = sections.findIndex((s) => holdsQuote(sectionLines(s)));
  return index === -1 ? null : index;
}

export function countPerSection(
  findings: ReadonlyArray<EvalFinding>,
  sections: ProfileSection[],
  cap: number,
): { max: number; overCap: number; global: number } {
  const counts = sections.map(() => 0);
  let global = 0;
  for (const finding of findings) {
    const index = sectionIndexOf(finding, sections);
    if (index === null) global += 1;
    else counts[index] += 1;
  }
  return {
    max: Math.max(0, ...counts),
    overCap: counts.filter((c) => c > cap).length,
    global,
  };
}

export interface ContactSecrets {
  name: string | null;
  emails: string[];
  phones: string[];
}

/** Every contact value the raw resume holds, plus the extracted ones. */
export function contactSecrets(
  parseText: string,
  contact: {
    name: string | null;
    email: string | null;
    phone: string | null;
  },
): ContactSecrets {
  const found = findContactDetails(parseText);
  const unique = (values: (string | null)[]) => [
    ...new Set(values.flatMap((v) => (v?.trim() ? [v.trim()] : []))),
  ];
  return {
    name: contact.name?.trim() || null,
    emails: unique([contact.email, ...found.emails]),
    phones: unique([contact.phone, ...found.phones]),
  };
}

/** How many distinct contact values appear in an outgoing prompt. */
export function countPrivacyHits(
  prompt: string,
  secrets: ContactSecrets,
): number {
  const haystack = prompt.toLowerCase();
  let hits = [...secrets.emails, ...secrets.phones].filter((v) =>
    haystack.includes(v.toLowerCase()),
  ).length;
  // Under 3 characters a "name" matches ordinary words.
  if (secrets.name && secrets.name.length >= 3) {
    const escaped = collapse(secrets.name).replace(
      /[.*+?^${}()|[\]\\]/g,
      '\\$&',
    );
    const name = new RegExp(
      `(?<![\\p{L}\\p{N}])${escaped.replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}])`,
      'iu',
    );
    if (name.test(prompt)) hits += 1;
  }
  return hits;
}
