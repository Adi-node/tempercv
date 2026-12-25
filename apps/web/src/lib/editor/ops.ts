/**
 * P3.1 — pure edits over the profile's sections. Nothing mutates, and a call
 * that changes nothing returns the SAME array, so history and autosave can
 * compare references. Sections are addressed by array index: item ids can
 * repeat across sections of the same kind.
 */
import {
  isSummaryTitle,
  type ProfileItem,
  type ProfileSection,
  type ProfileSectionKind,
} from '@tempercv/shared';

function replaceAt<T>(list: T[], index: number, next: T): T[] {
  return list.map((value, i) => (i === index ? next : value));
}

function updateSection(
  sections: ProfileSection[],
  index: number,
  change: (section: ProfileSection) => ProfileSection,
): ProfileSection[] {
  const section = sections[index];
  if (section === undefined) {
    return sections;
  }
  const next = change(section);
  return next === section ? sections : replaceAt(sections, index, next);
}

function updateItem(
  sections: ProfileSection[],
  sectionIndex: number,
  itemIndex: number,
  change: (item: ProfileItem) => ProfileItem,
): ProfileSection[] {
  return updateSection(sections, sectionIndex, (section) => {
    const item = section.items[itemIndex];
    if (item === undefined) {
      return section;
    }
    const next = change(item);
    return next === item
      ? section
      : { ...section, items: replaceAt(section.items, itemIndex, next) };
  });
}

export function moveSection(
  sections: ProfileSection[],
  index: number,
  direction: -1 | 1,
): ProfileSection[] {
  const section = sections[index];
  const other = sections[index + direction];
  if (section === undefined || other === undefined) {
    return sections;
  }
  return replaceAt(
    replaceAt(sections, index, other),
    index + direction,
    section,
  );
}

export function toggleHidden(
  sections: ProfileSection[],
  index: number,
): ProfileSection[] {
  return updateSection(sections, index, (section) => {
    const { hidden, ...rest } = section;
    return hidden ? rest : { ...rest, hidden: true };
  });
}

export function deleteSection(
  sections: ProfileSection[],
  index: number,
): ProfileSection[] {
  return sections[index] === undefined
    ? sections
    : sections.filter((_, i) => i !== index);
}

/** A blank title is ignored: the schema requires a non-empty one. */
export function setSectionTitle(
  sections: ProfileSection[],
  index: number,
  title: string,
): ProfileSection[] {
  return updateSection(sections, index, (section) =>
    title.trim() === '' || title === section.title
      ? section
      : { ...section, title },
  );
}

export function setItemField(
  sections: ProfileSection[],
  sectionIndex: number,
  itemIndex: number,
  field: 'heading' | 'subheading' | 'dates',
  value: string,
): ProfileSection[] {
  const next = value === '' ? null : value;
  return updateItem(sections, sectionIndex, itemIndex, (item) =>
    item[field] === next ? item : { ...item, [field]: next },
  );
}

export function setBullet(
  sections: ProfileSection[],
  sectionIndex: number,
  itemIndex: number,
  bulletIndex: number,
  text: string,
): ProfileSection[] {
  const line = text.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ');
  return updateItem(sections, sectionIndex, itemIndex, (item) => {
    const current = item.bullets[bulletIndex];
    return current === undefined || current === line
      ? item
      : { ...item, bullets: replaceAt(item.bullets, bulletIndex, line) };
  });
}

export function addBullet(
  sections: ProfileSection[],
  sectionIndex: number,
  itemIndex: number,
): ProfileSection[] {
  return updateItem(sections, sectionIndex, itemIndex, (item) => ({
    ...item,
    bullets: [...item.bullets, ''],
  }));
}

export function removeBullet(
  sections: ProfileSection[],
  sectionIndex: number,
  itemIndex: number,
  bulletIndex: number,
): ProfileSection[] {
  return updateItem(sections, sectionIndex, itemIndex, (item) =>
    item.bullets[bulletIndex] === undefined
      ? item
      : { ...item, bullets: item.bullets.filter((_, i) => i !== bulletIndex) },
  );
}

export function deleteItem(
  sections: ProfileSection[],
  sectionIndex: number,
  itemIndex: number,
): ProfileSection[] {
  return updateSection(sections, sectionIndex, (section) =>
    section.items[itemIndex] === undefined
      ? section
      : { ...section, items: section.items.filter((_, i) => i !== itemIndex) },
  );
}

/** A new entry's id: `<kind>:<n>`, unused anywhere in the resume. */
function newItemId(sections: ProfileSection[], kind: string): string {
  const used = new Set(sections.flatMap((s) => s.items.map((i) => i.id)));
  let n = 1;
  while (used.has(`${kind}:${n}`)) n += 1;
  return `${kind}:${n}`;
}

const blankItem = (id: string): ProfileItem => ({
  id,
  heading: null,
  subheading: null,
  dates: null,
  bullets: [''],
});

export const SECTION_TITLES: Record<ProfileSectionKind, string> = {
  education: 'Education',
  experience: 'Experience',
  projects: 'Projects',
  skills: 'Skills',
  certifications: 'Certifications',
  awards: 'Awards',
  other: 'Additional',
};

/** A new section at the end, with one empty entry to type into. */
export function addSection(
  sections: ProfileSection[],
  kind: ProfileSectionKind,
): ProfileSection[] {
  const item = blankItem(newItemId(sections, kind));
  return [...sections, { kind, title: SECTION_TITLES[kind], items: [item] }];
}

export function addItem(
  sections: ProfileSection[],
  sectionIndex: number,
): ProfileSection[] {
  return updateSection(sections, sectionIndex, (section) => ({
    ...section,
    items: [...section.items, blankItem(newItemId(sections, section.kind))],
  }));
}

/** What the roast and the template treat the section as. */
export function setSectionKind(
  sections: ProfileSection[],
  index: number,
  kind: ProfileSectionKind,
): ProfileSection[] {
  return updateSection(sections, index, (section) =>
    section.kind === kind ? section : { ...section, kind },
  );
}

/** `[]` is kept: it says the entry has no link, so none is matched again. */
export function setItemLinks(
  sections: ProfileSection[],
  sectionIndex: number,
  itemIndex: number,
  links: string[],
): ProfileSection[] {
  return updateItem(sections, sectionIndex, itemIndex, (item) => ({
    ...item,
    links,
  }));
}

/** The section an accepted headline or summary lives in (the api matches it). */
export const SUMMARY_TITLE = 'Summary';

/** Put the text at the top of the resume, replacing an earlier one. */
export function setSummary(
  sections: ProfileSection[],
  text: string,
): ProfileSection[] {
  const summary: ProfileSection = {
    kind: 'other',
    title: SUMMARY_TITLE,
    items: [
      {
        id: 'summary:1',
        heading: null,
        subheading: null,
        dates: null,
        bullets: [text],
      },
    ],
  };
  const at = sections.findIndex((s) => isSummaryTitle(s.title));
  return at < 0
    ? [summary, ...sections]
    : sections.map((s, i) => (i === at ? summary : s));
}

/**
 * Apply a skills cleanup to its section, only if the section still reads as
 * it did when the cleanup was computed.
 */
export function applyCleanup(
  sections: ProfileSection[],
  index: number,
  before: ProfileSection,
  after: ProfileSection,
): ProfileSection[] {
  return JSON.stringify(sections[index]) === JSON.stringify(before)
    ? sections.map((s, i) => (i === index ? after : s))
    : sections;
}
