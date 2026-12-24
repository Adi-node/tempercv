import { describe, expect, it } from 'vitest';
import {
  CONTACT_PLACEHOLDERS,
  looksLikePhone,
  maskContactDetails,
  scanForContactDetails,
} from './masking';

describe('looksLikePhone', () => {
  it('accepts real phone shapes across formats', () => {
    expect(looksLikePhone('+91 98765 43210')).toBe(true);
    expect(looksLikePhone('(555) 123-4567')).toBe(true);
    expect(looksLikePhone('9876543210')).toBe(true);
    expect(looksLikePhone('+1 (415) 555-0134')).toBe(true);
  });

  it('rejects dates, versions and other number noise', () => {
    expect(looksLikePhone('2021-2025')).toBe(false);
    expect(looksLikePhone('2021 - 2025')).toBe(false);
    expect(looksLikePhone('Jun 2021 - May 2025'.slice(4))).toBe(false);
    expect(looksLikePhone('09/01/2021')).toBe(false);
    expect(looksLikePhone('v1.2.3')).toBe(false);
    expect(looksLikePhone('12')).toBe(false);
  });
});

describe('maskContactDetails', () => {
  const RESUME = [
    'Jane Doe',
    'jane.doe@example.com | +91 98765 43210 | github.com/jane-doe',
    'Built my portfolio at https://janedoe.dev and www.janedoe.dev',
    'B.Tech, Computer Science - Sample Institute, 2022-2026',
    'Fixed 12 billing bugs in the payments service.',
    'AWS Cloud Practitioner (2026), Google Data Analytics (2025)',
  ].join('\n');

  it('masks the name, email, phone and every URL shape', () => {
    const { text, masked } = maskContactDetails(RESUME, 'Jane Doe');

    expect(masked).toEqual({ url: 3, email: 1, phone: 1, name: 1 });
    expect(text).toContain(
      `${CONTACT_PLACEHOLDERS.name}\n${CONTACT_PLACEHOLDERS.email} | ${CONTACT_PLACEHOLDERS.phone} | ${CONTACT_PLACEHOLDERS.url}`,
    );
    expect(text).toContain(
      `Built my portfolio at ${CONTACT_PLACEHOLDERS.url} and ${CONTACT_PLACEHOLDERS.url}`,
    );
    for (const secret of [
      'Jane Doe',
      'jane.doe@example.com',
      '98765',
      'github.com/jane-doe',
      'janedoe.dev',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('never touches resume facts: dates, counts, coursework', () => {
    const { text } = maskContactDetails(RESUME, 'Jane Doe');

    expect(text).toContain('2022-2026');
    expect(text).toContain('Fixed 12 billing bugs');
    expect(text).toContain('AWS Cloud Practitioner (2026)');
    expect(text).toContain('B.Tech, Computer Science');
  });

  it('is idempotent: placeholders never re-match a detector', () => {
    const once = maskContactDetails(RESUME, 'Jane Doe');
    const twice = maskContactDetails(once.text, 'Jane Doe');

    expect(scanForContactDetails(once.text)).toEqual({
      urls: 0,
      emails: 0,
      phones: 0,
    });
    expect(twice.text).toBe(once.text);
    expect(twice.masked).toEqual({ url: 0, email: 0, phone: 0, name: 0 });
  });

  it('keeps tech words that merely look domain-ish', () => {
    const { text, masked } = maskContactDetails(
      'Skills: Python, TypeScript, React, Node.js, Postgres, Docker',
      null,
    );

    expect(masked.url).toBe(0);
    expect(text).toContain('Node.js');
  });

  it('skips masking when the name is too short to be safe', () => {
    const { text, masked } = maskContactDetails(
      'Go developer extraordinaire',
      'Go',
    );

    expect(masked.name).toBe(0);
    expect(text).toBe('Go developer extraordinaire');
  });

  it('counts every occurrence, including a repeated email', () => {
    const { text, masked } = maskContactDetails(
      'mail me at a@example.com or again a@example.com',
      null,
    );

    // Emails are masked before bare domains, so both full addresses are
    // caught by the email pass — nothing leaks via their domains.
    expect(masked).toEqual({ url: 0, email: 2, phone: 0, name: 0 });
    expect(text).toBe(
      `mail me at ${CONTACT_PLACEHOLDERS.email} or again ${CONTACT_PLACEHOLDERS.email}`,
    );
  });

  it('masks mailto: and tel: scheme links', () => {
    const { text, masked } = maskContactDetails(
      'mailto:hi@example.com · tel:+919876543210',
      null,
    );

    // The email pass eats the address; the scheme shells and the tel:
    // number fall to the URL pass. Both contact shapes are gone.
    expect(masked).toEqual({ url: 2, email: 1, phone: 0, name: 0 });
    expect(text).not.toContain('example.com');
    expect(text).not.toContain('9876543210');
  });

  it('does not treat degree names like B.Com as URLs', () => {
    const { text, masked } = maskContactDetails(
      'B.Com, Finance - Sample College, 2022-2025',
      null,
    );

    expect(masked.url).toBe(0);
    expect(text).toContain('B.Com, Finance');
  });
});

describe('scanForContactDetails (the outgoing-prompt audit)', () => {
  it('reports zeros on clean text and counts on contact text', () => {
    expect(
      scanForContactDetails('B.Tech 2022-2026. Fixed 12 bugs in Node.js.'),
    ).toEqual({ urls: 0, emails: 0, phones: 0 });

    const scan = scanForContactDetails(
      'jane@example.com +91 98765 43210 github.com/jane',
    );
    expect(scan.emails).toBe(1);
    expect(scan.phones).toBe(1);
    // Fail-closed by design: the bare-domain detector also sees the
    // domain inside the email — a nonzero count refuses the send anyway.
    expect(scan.urls).toBeGreaterThanOrEqual(1);
  });
});

describe('technology names shaped like domains', () => {
  const zero = { urls: 0, emails: 0, phones: 0 };

  it.each([
    'Socket.io, ASP.NET, Draw.io, VB.NET, ADO.NET and ML.NET',
    'Built with (Socket.IO); deployed ASP.NET.',
    'Tools: draw.io',
  ])('keeps %s', (text) => {
    expect(scanForContactDetails(text)).toEqual(zero);
    expect(maskContactDetails(text, null).text).toBe(text);
  });

  it.each([
    'john.asp.net',
    'socket.io/u/john',
    'a@draw.io',
    'https://socket.io',
    'www.asp.net',
    'asp.net.in',
    'socket.io:8080/john',
    'site.com/?u=draw.io',
  ])('still masks %s', (text) => {
    const scan = scanForContactDetails(text);
    expect(scan.urls + scan.emails).toBeGreaterThan(0);
    expect(maskContactDetails(text, null).text).toMatch(/\[(LINK|EMAIL)\]/);
  });
});

describe('name masking ignores case and spacing', () => {
  const masked = (text: string, name: string) =>
    maskContactDetails(text, name).text;

  it('masks every casing and spacing of the name', () => {
    expect(
      masked('ASHA RAO KUMAR\nMade by Asha  Rao Kumar.', 'ASHA RAO KUMAR'),
    ).toBe('[NAME]\nMade by [NAME].');
  });

  it('bounds non-Latin names and leaves longer words alone', () => {
    expect(masked('आशा राव wrote it', 'आशा राव')).toBe('[NAME] wrote it');
    expect(masked('Ashanti library', 'Asha')).toBe('Ashanti library');
  });
});
