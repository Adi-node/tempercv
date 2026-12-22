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
});
