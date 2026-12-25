import { CONTACT_PLACEHOLDERS, findContactDetails } from '../masking';
import type {
  Contact,
  ContactLink,
  ProfileItem,
  ProfileSection,
} from '../profile';
import { parseBold } from './bold';

/**
 * P3.2 — the single resume template.
 *
 * Blueprint: "Preview and PDF use the same HTML and CSS template. The server
 * builds the PDF with headless Chromium, with real selectable text and
 * clickable links." / "Bullets are plain text with simple bold markers. There
 * is no rich text editor." / "The AI never invents facts" — so the template
 * prints only what the user's data holds, and never guesses a masked value.
 */

/** US Letter in CSS px. */
export const RESUME_PAGE = { width: 816, height: 1056, margin: 20 } as const;

export interface RenderResumeOptions {
  /** Highlight leftover masking placeholders (preview only, not the PDF). */
  markPlaceholders?: boolean;
}

const STYLE = `
@page { size: letter; margin: ${RESUME_PAGE.margin}px; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { background: #fff; }
body { width: ${RESUME_PAGE.width}px; padding: ${RESUME_PAGE.margin}px; background: #fff; color: #000;
  font-family: Tinos, "Liberation Serif", "Times New Roman", serif; font-size: 15.5px; line-height: 19px;
  overflow-wrap: break-word; }
@media print { body { width: auto; padding: 0; } }
a { color: inherit; text-decoration: none; }
mark { background: #fde68a; color: inherit; }
h1 { font-size: 34px; line-height: 40px; font-weight: 700; text-align: center; }
.contact { margin-top: 4px; display: flex; flex-wrap: wrap; justify-content: center; column-gap: 20px; }
.contact span { display: inline-flex; align-items: center; gap: 5px; }
.contact svg { width: 12px; height: 12px; flex: none; }
h2 { font-size: 18px; line-height: 22px; font-weight: 700; text-transform: uppercase; border-bottom: 1px solid #000;
  padding-bottom: 4px; margin: 13px 0 6px; break-after: avoid; }
header + section h2 { margin-top: 9px; }
.items { padding-left: 2px; }
.item + .item { margin-top: 12px; }
.row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; break-inside: avoid; break-after: avoid; }
.title { font-size: 18px; line-height: 22px; min-width: 0; }
.dates { margin-left: auto; text-align: right; flex: none; max-width: 50%; }
.sub { font-style: italic; }
ul { list-style: disc; padding-left: 16px; }
li { break-inside: avoid; }
.tech { break-inside: avoid; }
.tech strong { font-style: italic; }
.skill { display: flex; margin-left: -2px; break-inside: avoid; }
.skill .label { width: 208px; flex: none; padding-right: 8px; font-weight: 700; }
.skill .values { flex: 1; min-width: 0; }
`;

const ICONS = {
  phone:
    '<path d="M4 1l2.5 4-1.5 1.5c1 2 2.500 3.500 4.500 4.500L11 9.500l4 2.500-1.500 3C7 15 1 9 1 2.500z"/>',
  email:
    '<path fill="none" stroke="currentColor" stroke-width="1.5" d="M1 3h14v10H1zM1 3.500l7 5.500 7-5.500"/>',
  link: '<path fill="none" stroke="currentColor" stroke-width="1.5" d="M7 9a3 3 0 004 0l3-3a2.800 2.800 0 00-4-4L8.500 3.500M9 7a3 3 0 00-4 0l-3 3a2.800 2.800 0 004 4l1.500-1.500"/>',
} as const;

const icon = (name: keyof typeof ICONS): string =>
  `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">${ICONS[name]}</svg>`;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (ch) => ESCAPES[ch] as string);

const isBlank = (text: string | null): boolean =>
  text === null || text.trim() === '';

/** The text, or '' when the field holds nothing. */
const clean = (text: string | null): string =>
  isBlank(text) ? '' : (text as string).trim();

const PLACEHOLDER_RE = /(\[(?:NAME|EMAIL|PHONE|LINK)\])/;

interface Ctx {
  name: string;
  mark: boolean;
}

/**
 * Plain (marker-free) text to HTML. Only [NAME] is filled in: it was masked by
 * name alone, so it is exact. The others are never guessed.
 */
function plain(text: string, ctx: Ctx): string {
  return text
    .split(PLACEHOLDER_RE)
    .map((part, i) => {
      if (i % 2 === 0) {
        return escapeHtml(part);
      }
      if (part === CONTACT_PLACEHOLDERS.name && ctx.name !== '') {
        return escapeHtml(ctx.name);
      }
      return ctx.mark ? `<mark>${part}</mark>` : part;
    })
    .join('');
}

/** One text field to HTML, with `**bold**` as <strong>. */
const rich = (text: string, ctx: Ctx): string =>
  parseBold(text)
    .map((s) =>
      s.bold ? `<strong>${plain(s.text, ctx)}</strong>` : plain(s.text, ctx),
    )
    .join('');

/** This package's TS config has no DOM or Node globals; URL exists in both. */
interface WebUrl {
  protocol: string;
  hostname: string;
  pathname: string;
  search: string;
  hash: string;
  href: string;
}

const Url = (globalThis as unknown as { URL: new (url: string) => WebUrl }).URL;

function parseUrl(url: string): WebUrl | null {
  try {
    return new Url(url);
  } catch {
    return null;
  }
}

const isWeb = (url: WebUrl): boolean =>
  url.protocol === 'http:' || url.protocol === 'https:';

const anchor = (href: string, html: string): string =>
  `<a href="${escapeHtml(href)}">${html}</a>`;

const hostOf = (url: WebUrl): string =>
  url.hostname.toLowerCase().replace(/^www\./, '');

const onHost = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

function shortLabel(url: WebUrl): string {
  const host = hostOf(url);
  if (onHost(host, 'linkedin.com')) return 'LinkedIn';
  if (host === 'github.com') return 'GitHub';
  if (onHost(host, 'leetcode.com')) return 'LeetCode';
  if (onHost(host, 'codeforces.com')) return 'Codeforces';
  return 'Portfolio';
}

const PROFILE_PATHS: Record<string, RegExp> = {
  'linkedin.com': /^\/in\/[^/]+\/?$/,
  'github.com': /^\/[^/]+\/?$/,
  'leetcode.com': /^\/(?:u\/[^/]+|(?!u\/?$)[^/]+)\/?$/,
  'codeforces.com': /^\/profile\/[^/]+\/?$/,
};

function isProfileRoot(url: WebUrl): boolean {
  const host = hostOf(url);
  const key = onHost(host, 'linkedin.com') ? 'linkedin.com' : host;
  return PROFILE_PATHS[key]?.test(url.pathname) ?? false;
}

const normalise = (text: string): string =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The heading's title as a match key, or '' when too short to be safe. */
function headingKey(heading: string): string {
  const title = heading
    .replaceAll('**', '')
    .replace(new RegExp(PLACEHOLDER_RE, 'g'), '')
    .split('|')[0] as string;
  const key = normalise(title);
  return key.length >= 4 ? key : '';
}

interface WebLink {
  link: ContactLink;
  url: WebUrl;
}

/** A stored or typed address, with "https://" added when left out. */
function typedUrl(text: string): WebUrl | null {
  const value = text.trim();
  // An email address is not a web link; "host:8080" is not a URL scheme.
  if (/^[^/]*@/.test(value)) return null;
  const url = parseUrl(
    /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(value) ? value : `https://${value}`,
  );
  return url !== null && isWeb(url) && url.hostname.includes('.') ? url : null;
}

/** Whether a PDF line with a link is this entry's line under its heading. */
function isOwnLine(item: ProfileItem, label: string): boolean {
  const line = normalise(label);
  return [item.subheading ?? '', ...item.bullets]
    .map((text) => normalise(text.replaceAll('**', '')))
    .some(
      (text) =>
        (line.length >= 8 && text.includes(line)) ||
        (text.length >= 12 && line.includes(text)),
    );
}

/** Each link goes to at most one item. Hidden sections claim too. */
function claimLinks(
  sections: ProfileSection[],
  links: WebLink[],
): { claims: Map<ProfileItem, WebLink[]>; claimed: Set<WebLink> } {
  const claims = new Map<ProfileItem, WebLink[]>();
  const claimed = new Set<WebLink>();
  // An entry's stored links come first and are never matched again.
  // Skill rows print no links, so they must not take one.
  const printing = sections.filter((s) => s.kind !== 'skills');
  for (const item of printing.flatMap((s) => s.items)) {
    if (item.links === undefined) continue;
    const own = item.links.flatMap((text): WebLink[] => {
      const url = typedUrl(text);
      if (url === null) return [];
      const known = links.find((l) => l.url.href === url.href);
      if (known !== undefined) claimed.add(known);
      return [known ?? { link: { label: null, url: url.href }, url }];
    });
    if (own.length > 0) claims.set(item, own);
  }
  for (const section of sections) {
    // Skill rows print no links, so they must not take one.
    if (section.kind === 'skills') continue;
    for (const item of section.items) {
      if (item.links !== undefined) continue;
      const key = headingKey(item.heading ?? '');
      if (key === '') continue;
      const own = links.filter(
        (l) =>
          !claimed.has(l) &&
          !isProfileRoot(l.url) &&
          normalise(l.link.label ?? '').includes(key),
      );
      if (own.length > 0) {
        claims.set(item, own);
        for (const l of own) claimed.add(l);
      }
    }
  }
  // Then "Source: GitHub" style lines under the heading.
  for (const section of sections) {
    if (section.kind === 'skills') continue;
    for (const item of section.items) {
      if (item.links !== undefined || claims.has(item)) continue;
      if (headingKey(item.heading ?? '') === '') continue;
      const own = links.filter(
        (l) =>
          !claimed.has(l) &&
          !isProfileRoot(l.url) &&
          isOwnLine(item, l.link.label ?? ''),
      );
      if (own.length > 0) {
        claims.set(item, own);
        for (const l of own) claimed.add(l);
      }
    }
  }
  return { claims, claimed };
}

/** The contact links that can be a href. */
const webLinks = (contact: Contact): WebLink[] =>
  contact.links.flatMap((link) => {
    const url = parseUrl(link.url);
    return url !== null && isWeb(url) ? [{ link, url }] : [];
  });

/**
 * P3.9 — write each entry's matched links onto it, so that renaming its
 * heading in the editor cannot drop them. Entries that already have the
 * field, and entries with no link, are returned unchanged.
 */
export function withItemLinks(
  sections: ProfileSection[],
  contact: Contact,
): ProfileSection[] {
  const { claims } = claimLinks(sections, webLinks(contact));
  return sections.map((section) => ({
    ...section,
    items: section.items.map((item) => {
      const own = claims.get(item);
      return item.links !== undefined || own === undefined
        ? item
        : { ...item, links: own.slice(0, 6).map((l) => l.url.href) };
    }),
  }));
}

const GENERIC_LINK_WORDS = new Set([
  'live',
  'demo',
  'link',
  'website',
  'code',
  'repo',
]);
/** Words that mean a source repository rather than a running site. */
const REPO_WORDS = new Set(['code', 'repo']);

/** The claimed link a trailing heading segment names, if any. */
function linkForSegment(
  segment: string,
  unused: WebLink[],
): WebLink | undefined {
  const word = normalise(segment);
  const named = unused.find(
    (l) => normalise(shortLabel(l.url)) === word && word !== 'portfolio',
  );
  if (named !== undefined) return named;
  if (word === 'portfolio') {
    return unused.find((l) => shortLabel(l.url) === 'Portfolio');
  }
  if (!GENERIC_LINK_WORDS.has(word)) return undefined;
  const isRepo = (l: WebLink) => hostOf(l.url) === 'github.com';
  return unused.find((l) => isRepo(l) === REPO_WORDS.has(word)) ?? unused[0];
}

/** "Title | rest | GitHub": bold title, the rest regular, links in place. */
function titleHtml(heading: string, links: WebLink[], ctx: Ctx): string {
  const unused = [...links];
  const take = (link: WebLink): string => {
    unused.splice(unused.indexOf(link), 1);
    return link.url.href;
  };
  const segments = heading
    .split('|')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  // A link placeholder inside the heading stands for one of the claimed links.
  const filled = segments.map((segment) => {
    const parts = segment.split(CONTACT_PLACEHOLDERS.url);
    return parts
      .map((part, i) => {
        if (i === 0) return rich(part, ctx);
        const link = unused[0];
        const slot =
          link === undefined
            ? plain(CONTACT_PLACEHOLDERS.url, ctx)
            : anchor(take(link), shortLabel(link.url));
        return slot + rich(part, ctx);
      })
      .join('');
  });
  for (let i = segments.length - 1; i > 0; i -= 1) {
    const link = linkForSegment(segments[i] as string, unused);
    if (link !== undefined) {
      filled[i] = anchor(take(link), filled[i] as string);
    }
  }
  let [title = '', ...rest] = filled;
  if (unused.length === links.length && links[0] !== undefined) {
    title = anchor(take(links[0]), title);
  }
  // A link no part of the heading names still prints, after it.
  for (const link of [...unused]) {
    rest.push(anchor(take(link), shortLabel(link.url)));
  }
  return [`<strong>${title}</strong>`, ...rest].join(' | ');
}

const TECH_LINE = /^(?:technolog|tech stack|tools)[^:]{0,40}:/i;

/** Bullets in order; "Technologies: …" lines stand outside the lists. */
function bulletsHtml(bullets: string[], ctx: Ctx): string {
  const out: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length > 0) out.push(`<ul>${list.join('')}</ul>`);
    list = [];
  };
  for (const bullet of bullets.map((b) => b.trim()).filter((b) => b !== '')) {
    // Match on the unmarked text: "**Tools:** Git" is a tools line too.
    const unmarked = bullet.replaceAll('**', '');
    if (TECH_LINE.test(unmarked)) {
      flush();
      const colon = unmarked.indexOf(':');
      const label = unmarked.slice(0, colon + 1);
      const value = bullet.startsWith(label)
        ? bullet.slice(label.length)
        : bullet.replace(/^(?:\*\*)?[^:]*:(?:\*\*)?/, '');
      out.push(
        `<p class="tech"><strong>${plain(label, ctx)}</strong>${rich(value, ctx)}</p>`,
      );
    } else {
      list.push(`<li>${rich(bullet, ctx)}</li>`);
    }
  }
  flush();
  return out.join('');
}

function itemHtml(item: ProfileItem, links: WebLink[], ctx: Ctx): string {
  const heading = clean(item.heading);
  const dates = clean(item.dates);
  const subheading = clean(item.subheading);
  let html = '';
  // With no heading to carry them, the links get their own line.
  if (heading === '' && links.length > 0) {
    html += `<div class="sub">${links
      .map((l) => anchor(l.url.href, shortLabel(l.url)))
      .join(' | ')}</div>`;
  }
  if (heading !== '' || dates !== '') {
    const title =
      heading === ''
        ? ''
        : `<div class="title">${titleHtml(heading, links, ctx)}</div>`;
    const when =
      dates === '' ? '' : `<div class="dates">${rich(dates, ctx)}</div>`;
    html += `<div class="row">${title}${when}</div>`;
  }
  if (subheading !== '') {
    html += `<div class="sub">${rich(subheading, ctx)}</div>`;
  }
  html += bulletsHtml(item.bullets, ctx);
  return html === '' ? '' : `<div class="item">${html}</div>`;
}

const skillRow = (label: string, values: string, ctx: Ctx): string =>
  `<div class="skill"><div class="label">${rich(label, ctx)} :</div><div class="values">${rich(values, ctx)}</div></div>`;

function skillHtml(item: ProfileItem, links: WebLink[], ctx: Ctx): string {
  const heading = clean(item.heading);
  const extra = [clean(item.subheading), clean(item.dates)].filter(Boolean);
  const bullets = item.bullets.map((b) => b.trim()).filter((b) => b !== '');
  if (heading === '') {
    return itemHtml(item, links, ctx);
  }
  // Bold around the label is dropped: the label column is bold already.
  const unmarked = heading.replaceAll('**', '');
  if (bullets.length > 0) {
    const label = unmarked.replace(/\s*:\s*$/, '');
    return skillRow(label, [...bullets, ...extra].join(', '), ctx);
  }
  const colon = heading.indexOf(':');
  if (colon >= 0) {
    const label = heading.slice(0, colon).replaceAll('**', '').trim();
    const rest = heading
      .slice(colon + 1)
      .replace(/^\*\*(?=\s|$)/, '')
      .trim();
    return skillRow(label, [rest, ...extra].filter(Boolean).join(', '), ctx);
  }
  return [heading, ...extra].map((t) => `<div>${rich(t, ctx)}</div>`).join('');
}

const LIST_KINDS = new Set(['awards', 'certifications', 'other']);

function sectionHtml(
  section: ProfileSection,
  claims: Map<ProfileItem, WebLink[]>,
  ctx: Ctx,
): string {
  const out: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length > 0) {
      out.push(`<div class="item"><ul>${list.join('')}</ul></div>`);
    }
    list = [];
  };
  for (const item of section.items) {
    const links = claims.get(item) ?? [];
    const headingOnly =
      !isBlank(item.heading) &&
      isBlank(item.subheading) &&
      isBlank(item.dates) &&
      item.bullets.every((b) => b.trim() === '');
    if (LIST_KINDS.has(section.kind) && headingOnly) {
      // Regular weight: the whole line, linked when an item link is claimed.
      const text = rich(clean(item.heading), ctx);
      const [link, ...extra] = links;
      const line = link === undefined ? text : anchor(link.url.href, text);
      const after = extra.map((l) => anchor(l.url.href, shortLabel(l.url)));
      list.push(`<li>${[line, ...after].join(' | ')}</li>`);
      continue;
    }
    flush();
    out.push(
      section.kind === 'skills'
        ? skillHtml(item, links, ctx)
        : itemHtml(item, links, ctx),
    );
  }
  flush();
  // A section with nothing in it would print a bare heading.
  if (out.every((html) => html === '')) return '';
  // Skill rows sit flush together; other entries are spaced by .item.
  return `<section><h2>${rich(section.title, ctx)}</h2><div class="items">${out.join('')}</div></section>`;
}

/** Unclaimed profile links, plus those printed in the resume's own header. */
function headerLinks(
  links: WebLink[],
  claimed: Set<WebLink>,
  ctx: Ctx,
): WebLink[] {
  const name = normalise(ctx.name);
  const seen = new Set<string>();
  return links.filter((l) => {
    if (claimed.has(l)) return false;
    const label = l.link.label;
    let header = isProfileRoot(l.url);
    if (!header && label === null) {
      header = l.url.pathname === '/' && l.url.search === '' && !l.url.hash;
    } else if (!header && label !== null) {
      const found = findContactDetails(label);
      header =
        found.emails.length > 0 ||
        found.phones.length > 0 ||
        (name.length >= 4 && normalise(label).includes(name));
    }
    if (!header || seen.has(l.url.href)) return false;
    seen.add(l.url.href);
    return true;
  });
}

function contactHtml(contact: Contact, links: WebLink[]): string {
  const items: string[] = [];
  const phone = clean(contact.phone);
  if (phone !== '') {
    const dial = phone.replace(/[^\d+]/g, '');
    const text = escapeHtml(phone);
    items.push(
      icon('phone') + (dial === '' ? text : anchor(`tel:${dial}`, text)),
    );
  }
  const email = clean(contact.email);
  if (email !== '') {
    items.push(icon('email') + anchor(`mailto:${email}`, escapeHtml(email)));
  }
  for (const l of links) {
    items.push(icon('link') + anchor(l.url.href, shortLabel(l.url)));
  }
  return items.length === 0
    ? ''
    : `<div class="contact">${items.map((i) => `<span>${i}</span>`).join('')}</div>`;
}

export function renderResumeHtml(
  sections: ProfileSection[],
  contact: Contact,
  options: RenderResumeOptions = {},
): string {
  const ctx: Ctx = {
    name: clean(contact.name),
    mark: options.markPlaceholders === true,
  };
  // Only web links are ever hrefs; mailto and tel come from the contact fields.
  const links = webLinks(contact);
  const { claims, claimed } = claimLinks(sections, links);
  const header =
    (ctx.name === '' ? '' : `<h1>${escapeHtml(ctx.name)}</h1>`) +
    contactHtml(contact, headerLinks(links, claimed, ctx));
  const body = sections
    .filter((section) => section.hidden !== true)
    .map((section) => sectionHtml(section, claims, ctx))
    .join('\n');
  const title = ctx.name === '' ? 'Resume' : escapeHtml(ctx.name);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<header>${header}</header>
${body}
</body>
</html>
`;
}
