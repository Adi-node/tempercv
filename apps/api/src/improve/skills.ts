/**
 * P3.5 — skills cleanup. Code only, no LLM.
 *
 * Blueprint: "Skills cleanup | Mostly code | Aliases merged, duplicates
 * removed, skills grouped, unproven skills flagged". "The AI never invents
 * facts" — nothing is ever added or reworded; a skill is only removed when
 * the same skill is listed twice.
 *
 * Rules:
 * - A list line is a bullet, or the heading of an item with no bullets. It is
 *   split on list separators outside brackets ("/", "and" and "&" never split).
 * - A line that is not plainly a list (prose, lead-ins such as "Familiar
 *   with", level notes, contact placeholders, broken brackets) is left as is.
 * - Duplicates: same name or same ALIASES entry. A bracketed note is never
 *   lost: the noted spelling wins, two different notes are both kept.
 * - Grouping: only skills in no category (no item heading, no "Label:").
 */

import type {
  EvidenceItem,
  ProfileItem,
  ProfileSection,
  SkillsCleanupSection,
} from '@tempercv/shared';
import {
  createUnprovenSkillFinder,
  SHORT_TOKEN_MAX_CHARS,
} from '../roast/checks/evidence';

/** Spellings of one skill. Only pairs nobody would argue about. */
const ALIASES: readonly (readonly string[])[] = [
  ['javascript', 'js'],
  ['typescript', 'ts'],
  ['postgresql', 'postgres'],
  ['node.js', 'nodejs', 'node js', 'node'],
  ['react.js', 'reactjs', 'react'],
  ['vue.js', 'vuejs', 'vue'],
  ['next.js', 'nextjs'],
  ['express.js', 'expressjs', 'express'],
  ['mongodb', 'mongo db', 'mongo'],
  ['kubernetes', 'k8s'],
  ['golang', 'go'],
  ['c++', 'cpp'],
  ['c#', 'csharp', 'c sharp'],
  ['amazon web services', 'aws'],
  ['google cloud platform', 'google cloud', 'gcp'],
  ['tailwind css', 'tailwindcss', 'tailwind'],
  ['scikit-learn', 'scikit learn', 'sklearn'],
  ['machine learning', 'ml'],
  ['data structures and algorithms', 'data structures & algorithms', 'dsa'],
  ['object-oriented programming', 'object oriented programming', 'oop'],
];

const ALIAS_GROUP = new Map(
  ALIASES.flatMap((group) => group.map((name) => [name, group] as const)),
);

const GROUPS: readonly (readonly [string, string])[] = [
  [
    'Languages',
    'python|java|javascript|typescript|c|c++|c#|golang|rust|ruby|php|kotlin|swift|dart|r|scala|matlab|sql|html|html5|css|css3|bash',
  ],
  [
    'Frameworks & Libraries',
    'react.js|react native|next.js|vue.js|angular|svelte|node.js|express.js|django|flask|fastapi|spring|spring boot|.net|flutter|tailwind css|bootstrap|redux|jquery|numpy|pandas|scikit-learn|tensorflow|pytorch|keras|opencv',
  ],
  [
    'Databases',
    'postgresql|mysql|mongodb|sqlite|redis|firebase|oracle|dynamodb|cassandra|mariadb',
  ],
  [
    'Tools & Platforms',
    'git|github|gitlab|github actions|docker|kubernetes|amazon web services|google cloud platform|azure|linux|postman|jenkins|vercel|netlify|figma|jira|vs code|visual studio code|nginx|terraform',
  ],
];
const OTHER = 'Other';

const GROUP_OF = new Map(
  GROUPS.flatMap(([group, names]) =>
    names.split('|').map((name) => [name, group] as const),
  ),
);

/** Fewer ungrouped skills than this are not worth regrouping. */
const MIN_TO_GROUP = 3;
const MAX_SKILL_WORDS = 5;

const SEPARATOR = /[,;|•‣◦▪●■·]/u;
const PLACEHOLDER_OR_LINK = /\[(?:LINK|EMAIL|PHONE|NAME)\]|:\/\/|www\.|@\w/i;
const LEAD_IN =
  /^(?:and\b|&|familiar|proficient|experienced?\b|knowledge|basic|learning|currently|exposure|working|good\b|strong|skilled|comfortable|hands[- ]on)/i;
const NOT_A_SKILL =
  /^(?:beginner|elementary|novice|intermediate|advanced|expert|fluent|native|conversant|etc|others?|languages|databases?|frameworks?|libraries|tools|technologies|\d+\+?\s*(?:years?|yrs?|months?).*)$/i;

/** One entry of a list line, spelled so the line rebuilds exactly. */
interface Segment {
  sep: string;
  lead: string;
  /** "Languages: " when this entry opens a labelled category. */
  label: string;
  value: string;
  /** Item heading or label; null when the skill is in no category. */
  category: string | null;
  dropped: boolean;
}

interface Line {
  item: number;
  /** Bullet index; null for the heading of an item without bullets. */
  bullet: number | null;
  segments: Segment[];
  period: string;
  changed: boolean;
}

const plain = (text: string): string => text.replaceAll('**', '').trim();

/** "Python (basic)" → name "python", note "(basic)". */
function parseSkill(value: string): { name: string; note: string } {
  const text = plain(value).replace(/\.$/, '');
  const match = /^(.*?)\s*(\(.*\)|\[.*\])$/.exec(text);
  return {
    name: (match?.[1] ?? text).toLowerCase().replace(/\s+/g, ' '),
    note: (match?.[2] ?? '').toLowerCase().replace(/\s+/g, ''),
  };
}

const canonical = (name: string): string => ALIAS_GROUP.get(name)?.[0] ?? name;

/** Splits on separators outside brackets; null when brackets do not pair up. */
function splitTopLevel(text: string): { sep: string; raw: string }[] | null {
  const parts = [{ sep: '', raw: '' }];
  let depth = 0;
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (depth < 0) return null;
    if (depth === 0 && SEPARATOR.test(ch)) {
      parts.push({ sep: ch, raw: '' });
    } else {
      (parts[parts.length - 1] as { raw: string }).raw += ch;
    }
  }
  return depth === 0 ? parts : null;
}

/** The line as a list of skills, or null when it is not safe to touch. */
function parseList(
  text: string,
  heading: string | null,
): { segments: Segment[]; period: string } | null {
  if (PLACEHOLDER_OR_LINK.test(text)) return null;
  const period = /\.\s*$/.exec(text)?.[0] ?? '';
  const parts = splitTopLevel(text.slice(0, text.length - period.length));
  if (parts === null) return null;

  let category = heading;
  const segments: Segment[] = [];
  for (const { sep, raw } of parts) {
    const match = /^(\s*)((?:[^:()[\]]{1,40}:(?:\*\*)?\s*)?)(.*)$/su.exec(raw);
    if (match === null) return null;
    const [, lead = '', label = '', value = ''] = match;
    if (label !== '') category = plain(label).replace(/\s*:$/, '');
    const { name } = parseSkill(value);
    const outsideBrackets = value.replace(/\(.*\)|\[.*\]/g, '');
    if (
      (label !== '' && name === '') ||
      value.includes(':') ||
      (raw.split('**').length - 1) % 2 !== 0 ||
      /[.!?]\s+\S/.test(outsideBrackets) ||
      name.split(' ').length > MAX_SKILL_WORDS ||
      LEAD_IN.test(name) ||
      NOT_A_SKILL.test(name)
    ) {
      return null;
    }
    segments.push({ sep, lead, label, value, category, dropped: false });
  }
  return { segments, period };
}

function parseLines(items: ProfileItem[]): Line[] {
  return items.flatMap((item, index) => {
    const heading = item.heading === null ? '' : plain(item.heading);
    const texts: [string, number | null, string | null][] =
      item.bullets.length > 0
        ? item.bullets.map((bullet, i) => [
            bullet,
            i,
            heading === '' ? null : heading.replace(/\s*:$/, ''),
          ])
        : [[item.heading ?? '', null, null]];
    return texts.flatMap(([text, bullet, category]) => {
      const list = text.trim() === '' ? null : parseList(text, category);
      return list === null
        ? []
        : [{ item: index, bullet, changed: false, ...list }];
    });
  });
}

/** Marks repeats as dropped and says so. */
function dropDuplicates(lines: Line[]): string[] {
  const changes: string[] = [];
  const kept = new Map<
    string,
    { line: Line; segment: Segment; note: string }[]
  >();
  const drop = (line: Line, segment: Segment, keep: Segment) => {
    segment.dropped = true;
    line.changed = true;
    const gone = plain(segment.value);
    const stays = plain(keep.value);
    changes.push(
      gone.toLowerCase() === stays.toLowerCase()
        ? `Removed a repeated "${gone}".`
        : `Removed "${gone}": already listed as "${stays}".`,
    );
  };
  for (const line of lines) {
    for (const segment of line.segments) {
      const { name, note } = parseSkill(segment.value);
      if (name === '') continue;
      const key = canonical(name);
      const seen = kept.get(key) ?? [];
      kept.set(key, seen);
      const same = seen.find((s) => s.note === note || note === '');
      if (same !== undefined) {
        drop(line, segment, same.segment);
        continue;
      }
      const bare = seen.findIndex((s) => s.note === '');
      const old = seen[bare];
      if (old !== undefined) {
        drop(old.line, old.segment, segment);
        seen.splice(bare, 1);
      }
      seen.push({ line, segment, note });
    }
  }
  return changes;
}

/** The line without its dropped entries; '' when no skill is left. */
function rebuild(line: Line): string {
  const out: Segment[] = [];
  let orphan: Segment | null = null;
  for (const segment of line.segments) {
    if (segment.label !== '') orphan = null;
    if (segment.dropped) {
      // A dropped entry hands its label to the next one in its category.
      if (segment.label !== '') orphan = segment;
      continue;
    }
    if (orphan !== null) {
      const { sep, lead, label } = orphan;
      out.push({ ...segment, sep, lead, label });
      orphan = null;
    } else {
      out.push(segment);
    }
  }
  if (!out.some((s) => s.value.trim() !== '')) return '';
  const text = out
    .map((s, i) => `${i === 0 ? '' : s.sep + s.lead}${s.label}${s.value}`)
    .join('');
  return text + line.period;
}

/** Writes changed lines back; items left with nothing are removed. */
function applyLines(
  items: ProfileItem[],
  lines: Line[],
): (ProfileItem | null)[] {
  return items.map((item, index) => {
    const changed = lines.filter((l) => l.item === index && l.changed);
    if (changed.length === 0) return item;
    let heading = item.heading;
    const bullets: (string | null)[] = [...item.bullets];
    for (const line of changed) {
      const text = rebuild(line);
      if (line.bullet === null) heading = text === '' ? null : text;
      else bullets[line.bullet] = text === '' ? null : text;
    }
    const left = bullets.filter((b): b is string => b !== null);
    const emptied =
      left.length === 0 && (item.bullets.length > 0 || heading === null);
    if (emptied && item.subheading === null && item.dates === null) return null;
    return { ...item, heading, bullets: left };
  });
}

function groupOf(value: string): string {
  const { name } = parseSkill(value);
  const whole = GROUP_OF.get(canonical(name));
  if (whole !== undefined) return whole;
  // "HTML/CSS", "Java and C++": grouped only when every part agrees.
  const groups = new Set(
    name
      .split(/\/|\s+and\s+|\s*&\s*/)
      .map((part) => GROUP_OF.get(canonical(part))),
  );
  return groups.size === 1 ? ([...groups][0] ?? OTHER) : OTHER;
}

/** A new id in the style of `like` that no item anywhere uses. */
function freshId(like: string, used: Set<string>): string {
  const prefix = like.replace(/:?\d+$/, '') || 'skills';
  let n = 1;
  while (used.has(`${prefix}:${n}`)) n += 1;
  const id = `${prefix}:${n}`;
  used.add(id);
  return id;
}

/** Puts the skills that are in no category under a few plain headings. */
function groupLoose(
  items: ProfileItem[],
  used: Set<string>,
): { items: ProfileItem[]; changes: string[] } {
  const lines = parseLines(items);
  // Only items whose every line is an unlabelled list can be taken apart.
  const loose = new Set(
    items.flatMap((item, index) => {
      const own = lines.filter((l) => l.item === index);
      const whole =
        (item.bullets.length === 0 || item.heading === null) &&
        item.subheading === null &&
        item.dates === null &&
        own.length === Math.max(item.bullets.length, 1) &&
        own.every((l) => l.segments.every((s) => s.category === null));
      return whole ? [index] : [];
    }),
  );
  const values = lines
    .filter((l) => loose.has(l.item))
    .flatMap((l) => l.segments.map((s) => s.value.trim()))
    .filter((v) => v !== '');
  const known = values.filter((v) => groupOf(v) !== OTHER).length;
  if (values.length < MIN_TO_GROUP || known * 2 < values.length) {
    return { items, changes: [] };
  }

  const out = [...items];
  const added: ProfileItem[] = [];
  const names: string[] = [];
  const spareIds = [...loose].map((i) => (items[i] as ProfileItem).id);
  const likeId = spareIds[0] as string;
  for (const group of [...GROUPS.map(([g]) => g), OTHER]) {
    const members = values.filter((v) => groupOf(v) === group);
    if (members.length === 0) continue;
    names.push(group);
    // Join the user's own category of the same name rather than repeat it.
    const target = parseLines(out)
      .filter((l) => !loose.has(l.item))
      .findLast(
        (l) =>
          l.segments.at(-1)?.category?.toLowerCase() === group.toLowerCase(),
      );
    if (target !== undefined) {
      const item = out[target.item] as ProfileItem;
      const extend = (text: string) =>
        `${text.slice(0, text.length - target.period.length)}, ${members.join(', ')}${target.period}`;
      out[target.item] =
        target.bullet === null
          ? { ...item, heading: extend(item.heading as string) }
          : {
              ...item,
              bullets: item.bullets.map((b, i) =>
                i === target.bullet ? extend(b) : b,
              ),
            };
      continue;
    }
    added.push({
      id: spareIds.shift() ?? freshId(likeId, used),
      heading: group,
      subheading: null,
      dates: null,
      bullets: [members.join(', ')],
    });
  }
  const at = Math.min(...loose);
  const result = out.flatMap((item, i) => {
    if (i === at) return added;
    return loose.has(i) ? [] : [item];
  });
  return {
    items: result,
    changes: [`Grouped uncategorised skills under ${names.join(', ')}.`],
  };
}

export function cleanupSkills(
  sections: ProfileSection[],
  evidence: EvidenceItem[],
): SkillsCleanupSection[] {
  const findUnproven = createUnprovenSkillFinder(sections, evidence);
  const used = new Set(sections.flatMap((s) => s.items.map((i) => i.id)));
  // A skill is shown if any longer spelling of it is ("JS" by "JavaScript").
  // Short spellings are skipped: "go" or "ts" in prose would prove too much.
  const shownByAlias = (token: string): boolean =>
    (ALIAS_GROUP.get(parseSkill(token).name) ?? []).some(
      (alias) =>
        alias.length > SHORT_TOKEN_MAX_CHARS &&
        findUnproven(alias).length === 0,
    );

  return sections.flatMap((section, index) => {
    if (section.kind !== 'skills' || section.hidden === true) return [];

    const lines = parseLines(section.items);
    const removed = dropDuplicates(lines);
    const deduped = applyLines(section.items, lines).filter(
      (item): item is ProfileItem => item !== null,
    );
    const grouped = groupLoose(deduped, used);
    const changes = [...removed, ...grouped.changes];

    const unproven = new Map<string, string>();
    for (const item of grouped.items) {
      const texts = item.bullets.length > 0 ? item.bullets : [item.heading];
      for (const text of texts) {
        for (const token of findUnproven(plain(text ?? ''))) {
          const key = canonical(token.toLowerCase());
          if (!unproven.has(key) && !shownByAlias(token)) {
            unproven.set(key, token);
          }
        }
      }
    }

    if (changes.length === 0 && unproven.size === 0) return [];
    return [
      {
        section: index,
        before: section,
        after: { ...section, items: grouped.items },
        changes,
        unproven: [...unproven.values()],
      },
    ];
  });
}
