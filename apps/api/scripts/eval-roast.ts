/**
 * P2.9 — the roast eval over the real pipeline.
 *
 *   pnpm --filter @tempercv/api eval:roast -- <dir-with-pdfs> [--only=r3,r5]
 *   pnpm --filter @tempercv/api eval:roast -- --clean-only
 *
 * PRIVACY: stdout carries counts, ids (r1..rN), category / severity /
 * rating labels and error class names ONLY — never file names, resume
 * text, quotes, reasons or names. Every console method is silenced so no
 * library or module line can leak; all output goes through `out`. Full
 * detail for the owner's manual review is written to the gitignored
 * resume/eval-out/. Nothing about a resume is stored in Postgres (only
 * the shared daily LLM counter is touched).
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type ParsedResume,
  ParsedResumeSchema,
  type ReportFinding,
  type ResumeProfile,
  ResumeProfileSchema,
} from '@tempercv/shared';
import { createDbPool } from '../src/db/pool';
import { loadRepoEnv } from '../src/env';
import { createAiSdkLlmClient, llmEnvConfig } from '../src/llm/client';
import { pgLlmDailyCounter } from '../src/llm/counter';
import {
  createWorld,
  type EvalPdf,
  errorName,
  extractResume,
  fetchEvidence,
  listPdfs,
  meterClient,
  openResume,
  roast,
} from '../src/roast/eval/pipeline';
import {
  checkQuotes,
  countDuplicates,
  countPerSection,
  sectionIndexOf,
} from '../src/roast/eval/verify';
import { ROAST_PER_SECTION_CAP } from '../src/roast/report';
import type { StoredRoastRun } from '../src/roast/runs-store';

const out = (line = ''): void => {
  process.stdout.write(`${line}\n`);
};
for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  console[method] = () => {};
}
function die(err: unknown): never {
  out(`eval: aborted (${errorName(err)})\nGATE FAIL`);
  process.exit(1);
}
process.on('uncaughtException', die);
process.on('unhandledRejection', die);

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const OUT_DIR = join(REPO_ROOT, 'resume', 'eval-out');

/** Synthetic, contact-free. */
const SYNTHETIC_JD = `Backend Engineering Intern

We are looking for a student to join our backend team for six months.

Requirements:
- Python or Java
- REST APIs, SQL and PostgreSQL
- Git and Linux basics
- Data structures and algorithms

Nice to have:
- Docker, Redis, CI/CD
- AWS

You will build and test API endpoints, write database queries and fix bugs with a mentor.`;

/** A fake student whose resume should give the roast nothing to report. */
function cleanResume(): { parse: ParsedResume; profile: ResumeProfile } {
  const item = (
    id: string,
    heading: string | null,
    subheading: string | null,
    dates: string | null,
    bullets: string[],
  ) => ({ id, heading, subheading, dates, bullets });
  const sections: ResumeProfile['sections'] = [
    {
      kind: 'education',
      title: 'Education',
      items: [
        item(
          'education:1',
          'B.Tech in Computer Science and Engineering',
          'Northfield Institute of Technology',
          'Aug 2022 - May 2026',
          [
            'CGPA 8.7 out of 10; coursework in data structures, operating systems and databases.',
          ],
        ),
      ],
    },
    {
      kind: 'experience',
      title: 'Experience',
      items: [
        item(
          'experience:1',
          'Backend Developer Intern',
          'Larkspur Labs',
          'May 2025 - Jul 2025',
          [
            'Built 6 REST endpoints in Python and FastAPI that replaced a manual spreadsheet used by 14 support staff.',
            'Cut the slowest report query from 4.2 s to 300 ms by adding two PostgreSQL indexes and rewriting its SQL.',
            'Added 45 pytest cases to the billing module, which caught 3 rounding bugs before release.',
          ],
        ),
      ],
    },
    {
      kind: 'projects',
      title: 'Projects',
      items: [
        item(
          'projects:1',
          'Campus Library Seat Booking',
          'Python, FastAPI, PostgreSQL, React, TypeScript | [LINK]',
          'Jan 2025 - Apr 2025',
          [
            'Built a booking service used by 320 students that stopped double bookings with a database constraint.',
            'Reduced average booking time from 3 minutes to 20 seconds with a React and TypeScript seat map.',
          ],
        ),
        item(
          'projects:2',
          'Log Search Tool',
          'Python, Docker, Git | [LINK]',
          'Aug 2024 - Nov 2024',
          [
            'Wrote a command line tool that indexes 2 GB of server logs and answers keyword searches in under 1 second.',
            'Packaged it with Docker and set up Git based releases, so 5 classmates installed it with one command.',
          ],
        ),
      ],
    },
    {
      kind: 'skills',
      title: 'Skills',
      items: [
        item('skills:1', null, null, null, [
          'Languages: Python, TypeScript, SQL',
          'Frameworks and tools: FastAPI, React, PostgreSQL, Docker, Git',
        ]),
      ],
    },
  ];
  const lines = sections.flatMap((s) => [
    s.title,
    ...s.items.flatMap((i) => [
      ...[i.heading, i.subheading, i.dates].flatMap((f) => (f ? [f] : [])),
      ...i.bullets,
    ]),
  ]);
  return {
    parse: ParsedResumeSchema.parse({
      pages: [{ number: 1, lines }],
      text: lines.join('\n'),
      links: [],
      warnings: [],
    }),
    profile: ResumeProfileSchema.parse({
      sections,
      contact: { name: null, email: null, phone: null, links: [] },
      warnings: [],
    }),
  };
}

interface Row {
  id: string;
  variant: 'nojd' | 'jd';
  warnings: number;
  sections: number;
  items: number;
  evidenceOk: number;
  evidenceError: number;
  run: StoredRoastRun;
  findings: ReportFinding[];
  rawFindings: number;
}

// --------------------------------------------------------------------- output

const severityCounts = (findings: ReportFinding[]): string =>
  (['critical', 'major', 'minor'] as const)
    .map((s) => findings.filter((f) => f.severity === s).length)
    .join('/');

const ratingLabels = (run: StoredRoastRun): string =>
  run.ratings
    ? (['impact', 'clarity', 'relevance', 'structure'] as const)
        .map((d) => run.ratings?.[d])
        .join('/')
    : '-';

const isJdOnly = (f: ReportFinding): boolean => f.check.startsWith('jd.');

function detail(row: Row, profile: ResumeProfile, invented: number[]): string {
  const lines = [
    `# ${row.id} — ${row.variant}`,
    '',
    `Ratings (impact/clarity/relevance/structure): ${ratingLabels(row.run)}`,
    '',
    `Verdict: ${row.run.verdict ?? ''}`,
    '',
    'Strengths:',
    ...(row.run.strengths ?? []).map((s) => `- ${s}`),
    '',
    `## Findings (${row.findings.length})`,
  ];
  row.findings.forEach((f, i) => {
    const index = sectionIndexOf(f, profile.sections);
    lines.push(
      '',
      `### ${i + 1}. [${f.severity}] [${f.category}] ${f.check}${invented.includes(i) ? ' — UNVERIFIED QUOTE' : ''}`,
      `Section: ${index === null ? '(global)' : profile.sections[index].title}`,
      `Quote: ${f.quote}`,
      `Reason: ${f.neutralReason}`,
      `Fix: ${f.fixDirection}`,
    );
  });
  lines.push(
    '',
    '## Stored profile (masked)',
    '',
    '```json',
    JSON.stringify(profile.sections, null, 2),
    '```',
  );
  return `${lines.join('\n')}\n`;
}

// ----------------------------------------------------------------------- main

async function main(): Promise<boolean> {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const cleanOnly = args.includes('--clean-only');
  const only = args
    .find((a) => a.startsWith('--only='))
    ?.slice('--only='.length)
    .split(',');
  const dirArg = args.find((a) => !a.startsWith('--'));
  if (!cleanOnly && !dirArg) {
    out('usage: eval:roast -- <dir-with-pdfs> [--only=r3,r5] | --clean-only');
    return false;
  }

  let pdfs: EvalPdf[] = [];
  if (!cleanOnly && dirArg) {
    // pnpm --filter runs in apps/api: resolve from where the user typed.
    const dir = resolve(process.env.INIT_CWD ?? process.cwd(), dirArg);
    pdfs = await listPdfs(dir);
    if (pdfs.length === 0) {
      out('eval: no PDFs in that directory');
      return false;
    }
  }
  const selected = only ? pdfs.filter((p) => only.includes(p.id)) : pdfs;
  if (!cleanOnly && selected.length === 0) {
    out('eval: --only matched nothing');
    return false;
  }

  await mkdir(OUT_DIR, { recursive: true });
  if (pdfs.length > 0) {
    await writeFile(
      join(OUT_DIR, 'files.md'),
      `${pdfs.map((p) => `- ${p.id}: ${p.file}`).join('\n')}\n`,
    );
  }

  loadRepoEnv();
  const db = createDbPool();
  const meter = meterClient(
    createAiSdkLlmClient({
      ...llmEnvConfig(),
      counter: pgLlmDailyCounter(db),
      log: () => {},
    }),
  );

  const totals = {
    findings: 0,
    raw: 0,
    quoted: 0,
    verified: 0,
    invented: 0,
    onlyUnmasked: 0,
    dupQuote: 0,
    dupReason: 0,
    maxPerSection: 0,
    overCap: 0,
    failed: 0,
    runs: 0,
  };

  /** Verify one finished run, print its row, write its detail file. */
  const report = async (
    row: Row,
    profile: ResumeProfile,
    parse: ParsedResume,
    name: string | null,
  ): Promise<void> => {
    const quotes = checkQuotes(
      row.findings,
      profile.sections,
      parse.text,
      name,
    );
    const dups = countDuplicates(row.findings);
    const caps = countPerSection(
      row.findings,
      profile.sections,
      ROAST_PER_SECTION_CAP,
    );
    totals.runs += 1;
    totals.findings += row.findings.length;
    totals.raw += row.rawFindings;
    totals.quoted += quotes.quoted;
    totals.verified += quotes.verified;
    totals.invented += quotes.invented.length;
    totals.onlyUnmasked += quotes.onlyUnmasked;
    totals.dupQuote += dups.sameQuoteAndCategory;
    totals.dupReason += dups.sameReason;
    totals.maxPerSection = Math.max(totals.maxPerSection, caps.max);
    totals.overCap += caps.overCap;
    out(
      [
        row.id,
        row.variant,
        row.warnings,
        `${row.sections}/${row.items}`,
        `${row.evidenceOk}/${row.evidenceError}`,
        severityCounts(row.findings),
        row.rawFindings,
        ratingLabels(row.run),
        `${quotes.verified}/${quotes.quoted}`,
        `${dups.sameQuoteAndCategory}/${dups.sameReason}`,
        caps.max,
        row.findings.filter(isJdOnly).length,
      ].join(' | '),
    );
    await writeFile(
      join(OUT_DIR, `${row.id}-${row.variant}.md`),
      detail(row, profile, quotes.invented),
    );
  };

  out(
    'id | jd | warnings | sections/items | evidence ok/err | critical/major/minor | raw llm | impact/clarity/relevance/structure | quotes ok/total | dup quote/reason | max per section | jd-only',
  );

  // The synthetic clean resume.
  let cleanFindings: ReportFinding[] | null = null;
  if (!only) {
    try {
      const world = createWorld(meter.client);
      const { parse, profile } = cleanResume();
      const userId = randomUUID();
      const resume = await world.resumes.createResume(userId, 'clean', parse);
      await world.versions.createBaseVersion(resume.id, profile, 'clean');
      await world.resumes.setProfileStatus(resume.id, 'ready', null);
      meter.secrets = { name: null, emails: [], phones: [] };
      const result = await roast(world, meter, userId, resume.id, null);
      cleanFindings = result.findings;
      await report(
        {
          id: 'clean',
          variant: 'nojd',
          warnings: 0,
          sections: profile.sections.length,
          items: profile.sections.reduce((n, s) => n + s.items.length, 0),
          evidenceOk: 0,
          evidenceError: 0,
          ...result,
          rawFindings: meter.rawFindings,
        },
        profile,
        parse,
        null,
      );
    } catch (err) {
      totals.failed += 1;
      out(`clean | FAILED (${errorName(err)})`);
    }
  }

  let namesMissing = 0;
  for (const pdf of selected) {
    if (meter.capacityHit) {
      totals.failed += 1;
      out(`${pdf.id} | FAILED (LlmCapacityError)`);
      continue;
    }
    try {
      const world = createWorld(meter.client);
      const { parse, contact } = await openResume(
        meter,
        new Uint8Array(await readFile(pdf.path)),
      );
      if (!contact.name) namesMissing += 1;
      const { userId, resumeId, version } = await extractResume(
        world,
        meter.client,
        pdf.id,
        parse,
      );
      const profile: ResumeProfile = {
        sections: version.sections,
        contact: version.contact,
        warnings: parse.warnings,
      };
      await fetchEvidence(world, resumeId, parse);
      const evidence = await world.evidence.listForResume(resumeId);
      const evidenceError = evidence.filter(
        (e) => e.kind === 'fetch_error',
      ).length;
      for (const variant of ['nojd', 'jd'] as const) {
        try {
          const result = await roast(
            world,
            meter,
            userId,
            resumeId,
            variant === 'jd' ? SYNTHETIC_JD : null,
          );
          await report(
            {
              id: pdf.id,
              variant,
              warnings: parse.warnings.length,
              sections: profile.sections.length,
              items: profile.sections.reduce((n, s) => n + s.items.length, 0),
              evidenceOk: evidence.length - evidenceError,
              evidenceError,
              ...result,
              rawFindings: meter.rawFindings,
            },
            profile,
            parse,
            contact.name,
          );
        } catch (err) {
          totals.failed += 1;
          out(`${pdf.id} | ${variant} | FAILED (${errorName(err)})`);
        }
      }
    } catch (err) {
      totals.failed += 1;
      out(`${pdf.id} | FAILED (${errorName(err)})`);
    }
  }

  if (cleanFindings) {
    out(`\nclean resume findings: ${cleanFindings.length}`);
    for (const f of cleanFindings) {
      // Synthetic resume: its text is safe to print.
      out(`- ${f.check} [${f.category}] [${f.severity}]`);
      out(`  quote: ${f.quote}`);
      out(`  reason: ${f.neutralReason}`);
      out(`  fix: ${f.fixDirection}`);
    }
  }

  const percent = (part: number, whole: number): string =>
    whole === 0 ? 'n/a' : `${((100 * part) / whole).toFixed(1)}%`;
  out('\nTOTALS');
  out(`runs completed: ${totals.runs}, failed: ${totals.failed}`);
  out(`findings: ${totals.findings} (raw llm findings: ${totals.raw})`);
  out(
    `quotes verified: ${totals.verified}/${totals.quoted} (${percent(totals.verified, totals.quoted)})`,
  );
  out(
    `invented lines: ${totals.invented} (of which only in unmasked text: ${totals.onlyUnmasked})`,
  );
  out(
    `duplicate rate: quote+category ${percent(totals.dupQuote, totals.findings)}, reason ${percent(totals.dupReason, totals.findings)}`,
  );
  out(
    `max findings in a section: ${totals.maxPerSection} (cap ${ROAST_PER_SECTION_CAP}, sections over: ${totals.overCap})`,
  );
  out(`privacy hits in outgoing prompts: ${meter.privacyHits}`);
  out(`resumes with no name detected: ${namesMissing}`);
  out(`llm calls: ${meter.calls}`);
  out('detail written to resume/eval-out/');

  await db.end();
  return (
    totals.invented === 0 &&
    totals.overCap === 0 &&
    totals.failed === 0 &&
    meter.privacyHits === 0 &&
    (cleanFindings?.length ?? 0) === 0
  );
}

main().then((passed) => {
  out(passed ? 'GATE PASS' : 'GATE FAIL');
  process.exit(passed ? 0 : 1);
}, die);
