/**
 * P3.9 — the Phase-3 gate eval: fix every finding of a real roast, export,
 * parse back.
 *
 *   pnpm --filter @tempercv/api eval:improve -- <dir-with-pdfs> [--only=r3,r5]
 *
 * PRIVACY: stdout carries counts, ids (r1..rN), check / category / severity /
 * outcome / action labels and error class names ONLY — never file names,
 * resume text, quotes, reasons, headings or names. Every console method is
 * silenced; all output goes through `out`. Full detail for the owner goes to
 * the gitignored resume/eval-out/improve-*.md.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAILY_SUGGESTION_LIMIT } from '@tempercv/shared';
import { createDbPool } from '../src/db/pool';
import { loadRepoEnv } from '../src/env';
import { createPdfRenderer } from '../src/export/pdf';
import {
  gatePasses,
  hasFixPath,
  type Outcome,
  tally,
} from '../src/improve/eval/classify';
import { type FixResult, fixFindings } from '../src/improve/eval/fix';
import { createAiSdkLlmClient, llmEnvConfig } from '../src/llm/client';
import { pgLlmDailyCounter } from '../src/llm/counter';
import {
  createWorld,
  errorName,
  extractResume,
  fetchEvidence,
  listPdfs,
  meterClient,
  openResume,
  roast,
} from '../src/roast/eval/pipeline';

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

function detail(id: string, result: FixResult): string {
  const lines = [`# ${id}`, ''];
  result.records.forEach((r, i) => {
    const f = r.finding;
    lines.push(
      `## ${i + 1}. [${f.severity}] [${f.category}] ${f.check} → ${r.outcome}`,
      `Action: ${r.action}; AI: ${r.ai ?? '-'}${r.error ? ` (${r.error})` : ''}`,
      `Quote: ${f.quote}`,
      `Reason: ${f.neutralReason}`,
      `Fix: ${f.fixDirection}`,
      `Before: ${r.before ?? '-'}`,
      `After: ${r.after ?? '-'}`,
      '',
    );
  });
  lines.push('```json', JSON.stringify(result.sections, null, 2), '```');
  return `${lines.join('\n')}\n`;
}

const noPath = (result: FixResult): string[] =>
  result.records
    .filter((r) => r.outcome === 'no_fix_path')
    .map((r) => r.finding.category);

const aiResults = (result: FixResult): string[] =>
  result.records.flatMap((r) => (r.ai ? [r.ai] : []));

function printResume(id: string, result: FixResult, calls: number): void {
  const { records, before, after } = result;
  out(`\n${id}: findings ${records.length}, llm requests ${calls}`);
  out(`  outcomes: ${tally(records.map((r) => r.outcome))}`);
  out(`  actions: ${tally(records.map((r) => r.action))}`);
  out(`  ai answers: ${tally(aiResults(result))}`);
  out(`  no fix path by category: ${tally(noPath(result))}`);
  out(
    `  accepted rewrites: ${result.accepted}, invented facts accepted: ${result.invented}`,
  );
  out(
    `  parse-back before/after: ${before.parseBack}/${after.parseBack}; pages: ${before.pages ?? '-'}/${after.pages ?? '-'}; placeholders: ${before.placeholders}/${after.placeholders}`,
  );
  for (const r of records.filter((r) => !hasFixPath(r.outcome))) {
    out(
      `  blocker: ${r.finding.check} ${r.finding.category} ${r.finding.severity} ${r.outcome}${r.error ? ` ${r.error}` : ''}`,
    );
  }
}

async function main(): Promise<boolean> {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const only = args
    .find((a) => a.startsWith('--only='))
    ?.slice('--only='.length)
    .split(',');
  const dirArg = args.find((a) => !a.startsWith('--'));
  if (!dirArg) {
    out('usage: eval:improve -- <dir-with-pdfs> [--only=r3,r5]');
    return false;
  }
  // pnpm --filter runs in apps/api: resolve from where the user typed.
  const pdfs = await listPdfs(
    resolve(process.env.INIT_CWD ?? process.cwd(), dirArg),
  );
  const selected = only ? pdfs.filter((p) => only.includes(p.id)) : pdfs;
  if (selected.length === 0) {
    out(
      pdfs.length === 0
        ? 'eval: no PDFs there'
        : 'eval: --only matched nothing',
    );
    return false;
  }
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(
    join(OUT_DIR, 'improve-files.md'),
    `${pdfs.map((p) => `- ${p.id}: ${p.file}`).join('\n')}\n`,
  );

  loadRepoEnv();
  const db = createDbPool();
  const meter = meterClient(
    createAiSdkLlmClient({
      ...llmEnvConfig(),
      counter: pgLlmDailyCounter(db),
      log: () => {},
    }),
  );
  const renderPdf = createPdfRenderer();
  const results: FixResult[] = [];
  let failed = 0;
  let overDailyLimit = 0;

  for (const pdf of selected) {
    if (meter.capacityHit) {
      failed += 1;
      out(`\n${pdf.id}: NOT RUN (LlmCapacityError)`);
      continue;
    }
    const callsBefore = meter.calls;
    try {
      const world = createWorld(meter.client);
      const { parse } = await openResume(
        meter,
        new Uint8Array(await readFile(pdf.path)),
      );
      const { userId, resumeId, version } = await extractResume(
        world,
        meter.client,
        pdf.id,
        parse,
      );
      await fetchEvidence(world, resumeId, parse);
      const { run, findings } = await roast(
        world,
        meter,
        userId,
        resumeId,
        null,
      );
      // The engine is called directly, so the per-user daily limit does not
      // stop the eval; the count of resumes over it is reported below.
      const result = await fixFindings({
        world,
        llm: meter.client,
        resumeId,
        version,
        parse,
        run,
        findings,
        renderPdf,
        capacityHit: () => meter.capacityHit,
      });
      results.push(result);
      if (result.records.filter((r) => r.ai).length > DAILY_SUGGESTION_LIMIT) {
        overDailyLimit += 1;
      }
      printResume(pdf.id, result, meter.calls - callsBefore);
      await writeFile(
        join(OUT_DIR, `improve-${pdf.id}.md`),
        detail(pdf.id, result),
      );
    } catch (err) {
      failed += 1;
      out(
        `\n${pdf.id}: FAILED (${errorName(err)}), llm requests ${meter.calls - callsBefore}`,
      );
    }
  }

  const outcomes: Outcome[] = results.flatMap((r) =>
    r.records.map((x) => x.outcome),
  );
  const invented = results.reduce((n, r) => n + r.invented, 0);
  const before = results.map((r) => r.before.parseBack);
  const after = results.map((r) => r.after.parseBack);

  out('\nTOTALS');
  out(`resumes completed: ${results.length}, failed: ${failed}`);
  out(`findings: ${outcomes.length}`);
  out(`outcomes: ${tally(outcomes)}`);
  out(`ai answers: ${tally(results.flatMap(aiResults))}`);
  out(`no fix path by category: ${tally(results.flatMap(noPath))}`);
  out(
    `blockers where only the AI declined (the textarea still edits the line): ${outcomes.filter((o) => o === 'no_change' || o === 'refused').length}`,
  );
  out(`privacy hits in outgoing prompts: ${meter.privacyHits}`);
  out(`invented facts accepted: ${invented}`);
  out(`parse-back before: ${tally(before)}`);
  out(`parse-back after: ${tally(after)}`);
  out(
    `leftover placeholders before/after: ${results.reduce((n, r) => n + r.before.placeholders, 0)}/${results.reduce((n, r) => n + r.after.placeholders, 0)}`,
  );
  out(
    `resumes needing over ${DAILY_SUGGESTION_LIMIT} suggestions: ${overDailyLimit}`,
  );
  out(`llm requests: ${meter.calls}`);
  out('detail written to resume/eval-out/');

  await db.end();
  return gatePasses({
    resumes: results.length,
    failed,
    outcomes,
    privacyHits: meter.privacyHits,
    invented,
    parseBacks: [...before, ...after],
  });
}

main().then((passed) => {
  out(passed ? 'GATE PASS' : 'GATE FAIL');
  process.exit(passed ? 0 : 1);
}, die);
