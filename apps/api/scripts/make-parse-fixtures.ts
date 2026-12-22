/**
 * P1.4 — generates the committed parse fixtures (synthetic, no personal
 * data) with the hand-rolled minimal PDF builder verified in
 * docs/notes/pdfjs-dist.md. Run: `pnpm --filter @tempercv/api fixtures:parse`
 *
 * - sample-resume.pdf — a plausible resume whose content stream deliberately
 *   emits lines OUT of visual order, plus two link annotations. Proves
 *   position-based reading order and link->line mapping.
 * - evidence-resume.pdf — P1.6: a clean single-column resume carrying
 *   one link per platform, real public accounts (torvalds / lee215 /
 *   the verified Codeforces handle) plus one deliberately dead GitHub
 *   link, so the end-to-end proof shows real tagged evidence rows AND a
 *   "could not be checked" row that blocks nothing. Fake identity.
 * - scanned.pdf — an image-only page (the scanned-PDF error path).
 * - essay.pdf — a long text with no resume signals (the not-a-resume path).
 */

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

type PdfObject = string | { dict: string; stream: Buffer };

/** The verified minimal PDF writer (xref offsets computed by hand of code). */
function buildPdf(objects: PdfObject[]): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n', 'latin1')];
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(parts.reduce((n, p) => n + p.length, 0));
    parts.push(Buffer.from(`${i + 1} 0 obj\n`, 'latin1'));
    const obj = objects[i];
    if (typeof obj === 'string') {
      parts.push(Buffer.from(`${obj}\nendobj\n`, 'latin1'));
    } else {
      const stream = obj.stream ?? Buffer.alloc(0);
      parts.push(
        Buffer.from(
          `${obj.dict.replace('<LEN>', String(stream.length))}\nstream\n`,
          'latin1',
        ),
        stream,
        Buffer.from('\nendstream\nendobj\n', 'latin1'),
      );
    }
  }
  const xrefPos = parts.reduce((n, p) => n + p.length, 0);
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  parts.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(parts);
}

const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

/** One text line as its own BT/ET block with an absolute text matrix. */
function line(x: number, y: number, size: number, text: string): string {
  return `BT /F1 ${size} Tf 1 0 0 1 ${x} ${y} Tm (${text}) Tj ET`;
}

const PAGE_BOX = '/MediaBox [0 0 612 792]';

// --- sample-resume.pdf: lines drawn in a deliberately scrambled stream order.
const RESUME_LINES: Array<[number, number, number, string]> = [
  // Emitted: PROJECTS, EDUCATION, EXPERIENCE, CERTIFICATIONS, name,
  // contact, SKILLS, AWARDS — the parsed order must still come out
  // top-to-bottom, and the scramble must be REPORTED (over 20 items, the
  // detector's noise floor).
  [72, 570, 12, 'PROJECTS'],
  [
    72,
    550,
    11,
    'Resume Roaster - parses resumes with position data; 120 unit tests.',
  ],
  [
    72,
    530,
    11,
    'Inventory Tracker - CLI tool with CSV export and a 3-star repo.',
  ],
  [
    72,
    510,
    11,
    'Campus Cart - a delivery route planner with a live map and rider chat.',
  ],
  [
    72,
    490,
    11,
    'Quiz Whiz - a spaced-repetition quiz app, 400 downloads in week one.',
  ],
  [72, 670, 12, 'EDUCATION'],
  [
    72,
    650,
    11,
    'B.Tech, Computer Science - Sample Institute of Technology, 2024-2028',
  ],
  [
    72,
    630,
    11,
    'Coursework: data structures, operating systems, databases, networks.',
  ],
  [72, 460, 12, 'EXPERIENCE'],
  [
    72,
    440,
    11,
    'Intern, Sample Corp - fixed 12 billing bugs in the payments service.',
  ],
  [
    72,
    420,
    11,
    'Teaching assistant, first-year programming labs for two semesters.',
  ],
  [72, 720, 16, 'Sample Student'],
  [
    72,
    700,
    11,
    'sample@example.com | github.com/sample-student | linkedin.com/in/sample-student',
  ],
  [72, 620, 12, 'SKILLS'],
  [72, 600, 11, 'Python, TypeScript, React, Node.js, Postgres, Docker'],
  [72, 380, 12, 'CERTIFICATIONS'],
  [72, 360, 11, 'AWS Cloud Practitioner (2026), Google Data Analytics (2025)'],
  [72, 330, 12, 'AWARDS'],
  [72, 310, 11, 'Winner, Sample Hackathon 2026 - campus logistics track.'],
  [72, 290, 11, 'Merit list 2025 - top of the second-year cohort.'],
];

const RESUME_CONTENT = RESUME_LINES.map(([x, y, size, text]) =>
  line(x, y, size, text),
).join('\n');

const sampleResume = buildPdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  `<< /Type /Page /Parent 2 0 R ${PAGE_BOX} /Contents 4 0 R /Annots [6 0 R 7 0 R 8 0 R] /Resources << /Font << /F1 5 0 R >> >> >>`,
  {
    dict: '<< /Length <LEN> >>',
    stream: Buffer.from(RESUME_CONTENT, 'latin1'),
  },
  FONT,
  // Link over the github segment of the contact line (the label hides the URL).
  '<< /Type /Annot /Subtype /Link /Rect [190 690 330 710] /Border [0 0 0] /A << /S /URI /URI (https://github.com/sample-student) >> >>',
  '<< /Type /Annot /Subtype /Link /Rect [350 690 470 710] /Border [0 0 0] /A << /S /URI /URI (https://linkedin.com/in/sample-student) >> >>',
  // Scheme-less URI, as seen on a real resume (docs/notes/pdfjs-dist.md Q4):
  // pdfjs only fills unsafeUrl for these — the normalizer must catch it.
  '<< /Type /Annot /Subtype /Link /Rect [68 588 190 612] /Border [0 0 0] /A << /S /URI /URI (leetcode.com/sample-student) >> >>',
]);

// --- evidence-resume.pdf — P1.6: a clean, in-order resume with all three
// platforms linked (REAL public accounts, so the end-to-end proof
// produces real tagged rows) plus one deliberately dead GitHub link (so
// the same proof shows a "could not be checked" row that blocks
// nothing). Fake identity, no personal data. Handle notes:
// - torvalds: few public repos — a light, stable unauthenticated fetch.
// - lee215: live-verified via graphql (docs/notes/evidence/leetcode.md).
// - Otomachi_Una: live-verified Codeforces handle with 2,955 submissions
//   (docs/notes/evidence/codeforces.md) — under the 5,000 scan cap, so a
//   live end-to-end run reports the true solved count, uncapped.
const EVIDENCE_CONTACT_LINE =
  'Evidence Sample | github.com/torvalds | leetcode.com/lee215 | codeforces.com/profile/Otomachi_Una';
const EVIDENCE_PROJECT_LINE =
  'Broken Link Demo - a repo link that 404s: github.com/this-handle-does-not-exist-tempcv/no-such-repo.';

const EVIDENCE_LINES: Array<[number, number, number, string]> = [
  [72, 720, 16, 'Evidence Sample'],
  [72, 700, 11, EVIDENCE_CONTACT_LINE],
  [72, 650, 12, 'EDUCATION'],
  [
    72,
    630,
    11,
    'B.Tech, Computer Science - Sample Institute of Technology, 2024-2028',
  ],
  [72, 580, 12, 'SKILLS'],
  [72, 560, 11, 'Python, TypeScript, React, Node.js, Postgres'],
  [72, 510, 12, 'PROJECTS'],
  [
    72,
    490,
    11,
    'Resume Roaster - parses resumes with position data; 120 unit tests.',
  ],
  [72, 470, 11, EVIDENCE_PROJECT_LINE],
  [72, 420, 12, 'EXPERIENCE'],
  [
    72,
    400,
    11,
    'Intern, Sample Corp - fixed 12 billing bugs in the payments service.',
  ],
];

const EVIDENCE_CONTENT = EVIDENCE_LINES.map(([x, y, size, text]) =>
  line(x, y, size, text),
).join('\n');

// Rect extents over each platform segment of the contact line (x offsets
// are approximate Helvetica widths — detection reads the annotation URL,
// and the parse maps links to lines by rect overlap, which these all do).
const evidenceResume = buildPdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  `<< /Type /Page /Parent 2 0 R ${PAGE_BOX} /Contents 4 0 R /Annots [6 0 R 7 0 R 8 0 R 9 0 R] /Resources << /Font << /F1 5 0 R >> >> >>`,
  {
    dict: '<< /Length <LEN> >>',
    stream: Buffer.from(EVIDENCE_CONTENT, 'latin1'),
  },
  FONT,
  '<< /Type /Annot /Subtype /Link /Rect [180 690 300 710] /Border [0 0 0] /A << /S /URI /URI (https://github.com/torvalds) >> >>',
  '<< /Type /Annot /Subtype /Link /Rect [305 690 430 710] /Border [0 0 0] /A << /S /URI /URI (https://leetcode.com/lee215) >> >>',
  '<< /Type /Annot /Subtype /Link /Rect [435 690 570 710] /Border [0 0 0] /A << /S /URI /URI (https://codeforces.com/profile/Otomachi_Una) >> >>',
  '<< /Type /Annot /Subtype /Link /Rect [260 460 560 480] /Border [0 0 0] /A << /S /URI /URI (https://github.com/this-handle-does-not-exist-tempcv/no-such-repo) >> >>',
]);

// --- scanned.pdf: one page that is nothing but an image.
const SCANNED_IMAGE = Buffer.from([
  0x80, 0x80, 0x80, 0x90, 0x90, 0x90, 0xa0, 0xa0, 0xa0, 0xb0, 0xb0, 0xb0,
]);

const scanned = buildPdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  `<< /Type /Page /Parent 2 0 R ${PAGE_BOX} /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>`,
  {
    dict: '<< /Length <LEN> >>',
    stream: Buffer.from('q 612 0 0 792 0 0 cm /Im0 Do Q', 'latin1'),
  },
  {
    dict: '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length <LEN> >>',
    stream: SCANNED_IMAGE,
  },
]);

// --- scanned-footer.pdf: an image page with a small REAL text layer
// (30–99 chars — the shape a phone-scanning app leaves behind). The P1.8
// review case: this must report scanned_pdf with tips, not the generic
// invalid_pdf, so the op-counting gate matches the scanned branch's
// total-text threshold instead of a per-page 30.
const scannedFooter = buildPdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  `<< /Type /Page /Parent 2 0 R ${PAGE_BOX} /Contents 4 0 R /Resources << /Font << /F1 6 0 R >> /XObject << /Im0 5 0 R >> >> >>`,
  {
    dict: '<< /Length <LEN> >>',
    stream: Buffer.from(
      `q 612 0 0 792 0 0 cm /Im0 Do Q\n${line(72, 740, 8, 'Scanned by a phone app - the only real text is this footer.')}`,
      'latin1',
    ),
  },
  {
    dict: '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length <LEN> >>',
    stream: SCANNED_IMAGE,
  },
  FONT,
]);

// --- essay.pdf: long prose with no resume-signal words.
const ESSAY_SENTENCES = [
  'The harbor wakes before the sun does, and the first thing to move is always the mist.',
  'Cranes stand over the berths like patient herons, their cables taut with overnight dew.',
  'A bell rings somewhere past the breakwater, and the gulls answer it in loose spirals.',
  'Merchants arrive with ledgers under their arms, trading rumors as freely as coin.',
  'The smell of pitch and salt mixes with cardamom from a freighter just come in from the east.',
  'Every manifest tells a small story: timber for a river town, salt for a valley, cloth for the capital.',
  'Tariffs are argued over in low voices near the customs shed, where the lamplight never quite fails.',
  'An old sailor coaxes a rope through a rusted pulley and mutters at it in three dialects.',
  'By mid-morning the quay is a market of echoes, each hatch cover dropping like a drum.',
  'Carts rattle off toward the inland road, and the tide keeps its own schedule regardless.',
  'The lighthouse keeper logs the departures in a hand so small it barely troubles the page.',
  'Somewhere in every cargo there is a promise, and somewhere in every promise, a delay.',
  'Noon brings the inspectors, starched and unhurried, marking crates with blue chalk.',
  'The afternoon wind shifts and the whole bay exhales, spinnakers filling like held breath released.',
  'Dusk settles the accounts; the ledgers close with the quiet satisfaction of a day honestly bargained.',
  'And the harbor keeps its ledger too, written in wakes and worn rope, balanced every night.',
];

const ESSAY_LINES = ESSAY_SENTENCES.map((s, i) =>
  line(72, 720 - i * 20, 11, s),
);
const essayContent = ESSAY_LINES.join('\n');
const essayText = ESSAY_SENTENCES.join(' ');
if (essayText.length <= 1200) {
  throw new Error(`essay fixture too short (${essayText.length} chars)`);
}

const essay = buildPdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  `<< /Type /Page /Parent 2 0 R ${PAGE_BOX} /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
  { dict: '<< /Length <LEN> >>', stream: Buffer.from(essayContent, 'latin1') },
  FONT,
]);

const fixturesDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
);
writeFileSync(join(fixturesDir, 'sample-resume.pdf'), sampleResume);
writeFileSync(join(fixturesDir, 'evidence-resume.pdf'), evidenceResume);
writeFileSync(join(fixturesDir, 'scanned.pdf'), scanned);
writeFileSync(join(fixturesDir, 'scanned-footer.pdf'), scannedFooter);
writeFileSync(join(fixturesDir, 'essay.pdf'), essay);
console.log(
  `fixtures written: sample-resume.pdf (${sampleResume.length} B), evidence-resume.pdf (${evidenceResume.length} B), scanned.pdf (${scanned.length} B), scanned-footer.pdf (${scannedFooter.length} B), essay.pdf (${essay.length} B)`,
);
