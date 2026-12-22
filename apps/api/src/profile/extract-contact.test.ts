import type { ParsedLink, ParsedResume } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import { extractContact, looksLikePersonName } from './extract-contact';

function parse(lines: string[], links: ParsedLink[] = []): ParsedResume {
  const text = lines.join('\n');
  return {
    pages: [{ number: 1, lines }],
    text,
    links,
    warnings: [],
  };
}

describe('looksLikePersonName', () => {
  it('accepts plausible header names', () => {
    expect(looksLikePersonName('Jane Doe')).toBe(true);
    expect(looksLikePersonName('A. R. Rahman')).toBe(true);
    expect(looksLikePersonName('Mary-Jane O’Connor')).toBe(true);
    expect(looksLikePersonName('अनु शर्मा')).toBe(true);
  });

  it('rejects contact, sections and junk lines', () => {
    expect(looksLikePersonName('EDUCATION')).toBe(false);
    expect(looksLikePersonName('jane@example.com')).toBe(false);
    expectLooksFalse('B.Tech, Computer Science');
    expect(looksLikePersonName('github.com/jane-doe')).toBe(false);
    expect(looksLikePersonName('2024-2028')).toBe(false);
    expect(looksLikePersonName('References available on request')).toBe(false);
    expect(looksLikePersonName('Sample Institute of Technology')).toBe(true);
  });
});

function expectLooksFalse(line: string): void {
  // 6 words — over the 4-word cap — or punctuation-heavy: either way not
  // a name line.
  expect(looksLikePersonName(line)).toBe(false);
}

describe('extractContact', () => {
  it('pulls name, email, phone and the annotation links apart', () => {
    const parsed = parse(
      [
        'Jane Doe',
        'jane@example.com | +91 98765 43210 | github.com/jane-doe',
        'EDUCATION',
        'B.Tech - Sample Institute, 2024-2028',
      ],
      [
        {
          url: 'https://github.com/jane-doe',
          text: 'jane@example.com | +91 98765 43210 | github.com/jane-doe',
          page: 1,
        },
        { url: 'https://linkedin.com/in/jane-doe', text: null, page: 1 },
      ],
    );

    const contact = extractContact(parsed);
    expect(contact.name).toBe('Jane Doe');
    expect(contact.email).toBe('jane@example.com');
    expect(contact.phone).toBe('+91 98765 43210');
    expect(contact.links).toEqual([
      {
        label: 'jane@example.com | +91 98765 43210 | github.com/jane-doe',
        url: 'https://github.com/jane-doe',
      },
      { label: null, url: 'https://linkedin.com/in/jane-doe' },
    ]);
  });

  it('returns nulls when nothing matches instead of guessing', () => {
    const contact = extractContact(
      parse(['EXPERIENCE', 'Intern at Sample Corp, 2025']),
    );

    expect(contact).toEqual({
      name: null,
      email: null,
      phone: null,
      links: [],
    });
  });

  it('never treats a section heading as the name', () => {
    const contact = extractContact(parse(['SKILLS', 'Python, React']));
    expect(contact.name).toBeNull();
  });

  it('captures a mailto-only email and a tel-only phone from annotations', () => {
    const parsed = parse(
      ['Contact', 'Icon links only'],
      [
        { url: 'mailto:icon@example.com', text: null, page: 1 },
        { url: 'tel:+919876543210', text: null, page: 1 },
        { url: 'https://github.com/icon-dev', text: 'GitHub', page: 1 },
      ],
    );

    const contact = extractContact(parsed);
    expect(contact.email).toBe('icon@example.com');
    expect(contact.phone).toBe('+919876543210');
    expect(contact.links).toEqual([
      { label: 'GitHub', url: 'https://github.com/icon-dev' },
    ]);
  });

  it('keeps the text-level email over an annotation duplicate', () => {
    const parsed = parse(
      ['Jane Doe', 'jane@example.com'],
      [{ url: 'mailto:jane@example.com', text: 'jane@example.com', page: 1 }],
    );

    expect(extractContact(parsed).email).toBe('jane@example.com');
  });

  // P1.8 review: a crafted PDF can carry a mailto:/tel: annotation that
  // decodeURIComponent cannot parse — skipping it must never throw the
  // whole profile job away.
  it('skips malformed mailto:/tel: annotations instead of throwing', () => {
    const parsed = parse(
      ['Jane Doe', 'Contact'],
      [
        { url: 'mailto:%', text: null, page: 1 },
        { url: 'tel:%zz', text: null, page: 1 },
        { url: 'mailto:', text: null, page: 1 },
        { url: 'mailto:good@example.com', text: null, page: 1 },
      ],
    );

    const contact = extractContact(parsed);
    expect(contact.email).toBe('good@example.com');
    // Malformed contact annotations never become plain links either.
    expect(contact.links).toEqual([]);
  });

  // P1.8 gate: the modern composite header "Name | Title | site" — the
  // name must still be detected, because an undetected name is never
  // masked before the LLM call.
  it('detects the name inside a pipe-delimited composite header', () => {
    const composite = parse([
      'Asha K. Rao | Software Engineer asharao.co.in',
      'asha@ashrao.dev | github.com/ashrao | Redmond, WA',
    ]);

    expect(extractContact(composite).name).toBe('Asha K. Rao');
  });

  it('does not mistake title-only pipe segments for names', () => {
    // Digits, commas, domains and @ keep every segment out — a links /
    // location composite header must yield no name at all. (A bare job
    // title segment stays as name-tolerant as a bare title line always
    // was — wrong names are visible and fixable in the profile view.)
    const junk = parse(['Raleigh, NC | github.com/jane | jane@example.com']);
    expect(extractContact(junk).name).toBeNull();
  });
});
