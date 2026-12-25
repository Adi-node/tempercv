/**
 * P3.9 — fix every finding of one roast the way a student could in the
 * editor, then export and parse back.
 *
 * The app's own code does the work: `fixFor` + `suggestBullet` (the "fix a
 * finding" route), the editor's pure ops, `renderResumeHtml` as the PDF route
 * calls it, the PDF renderer and the parse-back. Nothing here prints; the
 * returned records hold resume text and belong only in resume/eval-out/.
 *
 * One bullet with several findings: fixed once per finding, in report order,
 * as the badges offer it. When an earlier fix already changed the quoted
 * line, the editor offers no button, so the later finding is
 * `fixed_by_earlier` and costs no call.
 */
import {
  type Contact,
  exportPlaceholders,
  fillPlaceholders,
  GithubRepoDataSchema,
  locateBullet,
  maskSections,
  type ParseBack,
  type ParsedResume,
  type ProfileSection,
  type ReportFinding,
  type ResumeProfile,
  renderResumeHtml,
  withItemLinks,
} from '@tempercv/shared';
import {
  addItem,
  addSection,
  applyCleanup,
  deleteItem,
  deleteSection,
  removeBullet,
  setBullet,
  setItemField,
  setItemLinks,
  setSectionKind,
  setSectionTitle,
  toggleHidden,
} from '../../../../web/src/lib/editor/ops';
import { checkParseBack } from '../../export/parse-back';
import type { PdfRenderer } from '../../export/pdf';
import type { LlmClient } from '../../llm/client';
import { parseResumePdf } from '../../parse/parse-resume';
import {
  checkEvidence,
  createUnprovenSkillFinder,
} from '../../roast/checks/evidence';
import { checkStructure } from '../../roast/checks/structure';
import { checkText } from '../../roast/checks/text';
import { errorName, type World } from '../../roast/eval/pipeline';
import { dropFalseLinkClaims } from '../../roast/links';
import type { StoredRoastRun } from '../../roast/runs-store';
import type { StoredVersion } from '../../versions/store';
import {
  bulletContext,
  ContactInBulletError,
  plainLine,
  suggestBullet,
  UnverifiedSuggestionError,
} from '../engine';
import { checkSuggestion } from '../fact-check';
import type { ImproveMount } from '../routes';
import { cleanupSkills } from '../skills';
import { type Ctx, fixFor } from '../workflow-routes';
import {
  type AiResult,
  handEdit,
  locateFinding,
  missingKind,
  type Outcome,
  repoFor,
  retypeCandidate,
  routeFinding,
  STAND_IN_DATES,
  STAND_IN_LINK,
  STAND_IN_TEXT,
  STAND_IN_TITLE,
  stillFlagged,
  swapRange,
  type Target,
  visibleSections,
} from './classify';

export interface FixRecord {
  finding: ReportFinding;
  outcome: Outcome;
  /** The editor action used: a label, never text. */
  action: string;
  ai: AiResult | null;
  /** Class name when the call failed. */
  error: string | null;
  before: string | null;
  after: string | null;
}

export interface FixInput {
  world: World;
  llm: LlmClient;
  resumeId: string;
  version: StoredVersion;
  parse: ParsedResume;
  run: StoredRoastRun;
  /** The report's findings, in the same order as `run.findings`. */
  findings: ReportFinding[];
  renderPdf: PdfRenderer;
  parsePdf?: typeof parseResumePdf;
  /** Set once the shared daily capacity is gone: no more calls. */
  capacityHit: () => boolean;
}

export interface ExportResult {
  parseBack: ParseBack['status'];
  placeholders: number;
  pages: number | null;
}

export interface FixResult {
  records: FixRecord[];
  /** Accepted rewrites the fact check rejects on re-check. Must be 0. */
  invented: number;
  accepted: number;
  before: ExportResult;
  after: ExportResult;
  sections: ProfileSection[];
}

interface Exported {
  result: ExportResult;
  /** Our parser's reading of the export; null when it could not be read. */
  parsed: ParsedResume | null;
}

async function exportResume(
  input: FixInput,
  sections: ProfileSection[],
  contact: Contact,
): Promise<Exported> {
  const parsePdf = input.parsePdf ?? parseResumePdf;
  const result: ExportResult = {
    parseBack: 'unchecked',
    placeholders: exportPlaceholders(sections, contact).length,
    pages: null,
  };
  let parsed: ParsedResume | null = null;
  try {
    // Exactly as the PDF route does it.
    const html = renderResumeHtml(sections, contact);
    const pdf = await input.renderPdf(html);
    // A parser may take the buffer it is given: each reader gets its own.
    const copy = new Uint8Array(pdf);
    result.parseBack = (await checkParseBack(pdf, html, parsePdf)).status;
    parsed = await parsePdf(copy);
    result.pages = parsed.pages.length;
  } catch {
    // Reported through the status and the missing page count.
  }
  return { result, parsed };
}

/** The text of the field a target names; null when it is gone. */
function textAt(sections: ProfileSection[], target: Target): string | null {
  const section = sections[target.section];
  if (!section) return null;
  if (target.kind === 'title') return section.title;
  const item = section.items[target.item];
  if (!item) return null;
  return target.kind === 'bullet'
    ? (item.bullets[target.bullet] ?? null)
    : item[target.kind];
}

function setText(
  sections: ProfileSection[],
  target: Target,
  text: string,
): ProfileSection[] {
  if (target.kind === 'title') {
    return setSectionTitle(sections, target.section, text);
  }
  return target.kind === 'bullet'
    ? setBullet(sections, target.section, target.item, target.bullet, text)
    : setItemField(sections, target.section, target.item, target.kind, text);
}

/** The editor's delete for what the target names. */
function remove(sections: ProfileSection[], target: Target) {
  switch (target.kind) {
    case 'title':
      return {
        sections: deleteSection(sections, target.section),
        action: 'delete_section',
      };
    case 'bullet':
      return {
        sections: removeBullet(
          sections,
          target.section,
          target.item,
          target.bullet,
        ),
        action: 'delete_bullet',
      };
    case 'heading':
      return {
        sections: deleteItem(sections, target.section, target.item),
        action: 'delete_item',
      };
    default:
      return {
        sections: setText(sections, target, ''),
        action: 'clear_field',
      };
  }
}

export async function fixFindings(input: FixInput): Promise<FixResult> {
  const { world, version, parse, findings } = input;
  const contact = version.contact;
  const evidence = await world.evidence.listForResume(input.resumeId);
  // The editor's GET stores each entry's links on it before any edit.
  const original = withItemLinks(version.sections, contact);
  let sections = original;
  let invented = 0;
  let accepted = 0;

  const before = await exportResume(input, version.sections, contact);

  const exports = new Map<string, Exported>();
  const exported = async (): Promise<Exported> => {
    const key = JSON.stringify(sections);
    const known = exports.get(key);
    if (known) return known;
    const made = await exportResume(input, sections, contact);
    exports.set(key, made);
    return made;
  };

  /**
   * The code checks as a re-roast of an edited version runs them: on the
   * parse of our own export, the upload's parse only if that fails.
   */
  const recheck = async () => {
    const read = (await exported()).parsed ?? parse;
    const profile: ResumeProfile = {
      sections: visibleSections(sections),
      contact,
      warnings: read.warnings,
    };
    return [
      ...checkStructure({ profile, parse: read }),
      ...checkText({ profile, parse: read }),
      ...checkEvidence({ profile, parse: read, evidence }),
    ];
  };

  const flagged = async (finding: ReportFinding, lines: string[]) =>
    stillFlagged(await recheck(), finding, lines);

  /** For findings with no line of their own: the same check says the same. */
  const reportedAgain = async (
    finding: ReportFinding,
    same: (reason: string, severity: string) => boolean = (reason) =>
      reason === finding.neutralReason,
  ) =>
    (await recheck()).some(
      (f) => f.check === finding.check && same(f.neutralReason, f.severity),
    );

  /** Code findings re-run their check; LLM findings need the line changed. */
  const resolved = async (
    finding: ReportFinding,
    oldLine: string,
    newLine: string | null,
  ): Promise<boolean> => {
    if (
      finding.check.startsWith('text.') ||
      finding.check.startsWith('evidence.')
    ) {
      return !(await flagged(finding, newLine === null ? [] : [newLine]));
    }
    return newLine !== oldLine;
  };

  /** The "fix a finding" route, then Accept with no answers typed. */
  const askAi = async (
    record: FixRecord,
    index: number,
    target: Target & { kind: 'bullet' },
  ): Promise<void> => {
    const stored = input.run.findings[index];
    const section = sections[target.section];
    const item = section.items[target.item];
    const bullet = item.bullets[target.bullet];
    const fix = stored
      ? await fixFor(
          {
            runs: world.runs,
            versions: world.versions,
          } as Pick<ImproveMount, 'runs' | 'versions'> as ImproveMount,
          { resumeId: input.resumeId, version } as Ctx,
          stored.id,
          { section, itemId: item.id, bullet },
        )
      : null;
    // The editor shows no button for a finding the route would turn away.
    if (!fix) return;
    const bulletInput = {
      section,
      item,
      bullet,
      name: contact.name,
      evidence,
      parse,
      previous: [],
      fix,
    };
    try {
      const out = await suggestBullet({ llm: input.llm }, bulletInput);
      const text = fillPlaceholders(out.suggestedText, {});
      if (plainLine(text) === plainLine(bullet)) {
        record.ai = 'no_change';
        return;
      }
      const context = bulletContext(bulletInput);
      const check = checkSuggestion({
        suggestion: text,
        facts: context.facts,
        numberFacts: context.numberFacts,
        original: context.original,
        questions: out.questions,
      });
      if (!check.ok) invented += 1;
      accepted += 1;
      record.ai = 'rewrite';
      record.action = 'ai_rewrite';
      const at = locateBullet(sections, item.id, bullet);
      if (at) {
        sections = setBullet(sections, at.section, at.item, at.bullet, text);
      }
    } catch (err) {
      if (
        err instanceof UnverifiedSuggestionError ||
        err instanceof ContactInBulletError
      ) {
        record.ai = 'refused';
      } else {
        record.ai = 'error';
        record.error = errorName(err);
      }
    }
  };

  const fixBullet = async (
    record: FixRecord,
    index: number,
    target: Target & { kind: 'bullet' },
  ): Promise<void> => {
    const { finding } = record;
    const oldLine = textAt(sections, target) as string;
    record.before = oldLine;
    if (input.capacityHit()) {
      record.outcome = 'not_run';
      return;
    }
    await askAi(record, index, target);
    record.after = textAt(sections, target);
    if (record.error === 'LlmCapacityError') {
      record.outcome = 'not_run';
      return;
    }
    if (
      record.ai === 'rewrite' &&
      (await resolved(finding, oldLine, record.after))
    ) {
      record.outcome = 'fixed';
      return;
    }

    // The AI did not settle it. Skills cleanup first, then the textarea.
    const section = sections[target.section];
    if (section.kind === 'skills') {
      const cleanup = cleanupSkills(sections, evidence).find(
        (c) => c.section === target.section && c.changes.length > 0,
      );
      if (cleanup) {
        const next = applyCleanup(
          sections,
          cleanup.section,
          cleanup.before,
          cleanup.after,
        );
        const items = next[target.section].items;
        const gone = !items.some((i) => i.bullets.includes(record.after ?? ''));
        if (gone && (await resolved(finding, oldLine, null))) {
          sections = next;
          record.outcome = 'fixed_by_hand';
          record.action = 'skills_cleanup';
          record.after = null;
          return;
        }
      }
    }
    const line = textAt(sections, target) as string;
    const unproven =
      finding.check === 'evidence.unproven_skills'
        ? createUnprovenSkillFinder(
            visibleSections(sections),
            evidence,
          )(line.replaceAll('**', ''))
        : [];
    const edit = handEdit(finding, line, unproven);
    if (edit) {
      const previous = sections;
      if (edit.action === 'delete') {
        const out = remove(sections, target);
        sections = out.sections;
        record.action = out.action;
      } else {
        sections = setText(sections, target, edit.text);
        record.action = 'edit_bullet';
      }
      const newLine = edit.action === 'delete' ? null : edit.text;
      if (await resolved(finding, oldLine, newLine)) {
        record.outcome = 'fixed_by_hand';
        record.after = newLine;
        return;
      }
      sections = previous;
    }
    // A missing fact that is not a number: the AI will not invent it, so the
    // student types it. A synthetic stand-in shows the line takes it.
    if (
      finding.category === 'missing_information' &&
      record.ai !== 'error' &&
      textAt(sections, target) === oldLine
    ) {
      const typed = `${oldLine} (${STAND_IN_TEXT})`;
      sections = setText(sections, target, typed);
      record.action = 'type_stand_in_bullet';
      record.outcome = 'fixed_by_hand';
      record.after = typed;
      return;
    }
    record.outcome =
      record.ai === 'no_change' ||
      record.ai === 'refused' ||
      record.ai === 'error'
        ? record.ai
        : 'still_flagged';
  };

  /** An entry field or section title: edit it or delete it. */
  const fixField = async (record: FixRecord, target: Target): Promise<void> => {
    const { finding } = record;
    const line = textAt(sections, target) ?? '';
    record.before = line;
    const edit = handEdit(finding, line, []);
    let next: string | null;
    let byHand = false;
    if (edit?.action === 'delete') {
      const out = remove(sections, target);
      sections = out.sections;
      record.action = out.action;
      next = null;
    } else {
      if (edit) {
        next = edit.text;
        record.action = `edit_${target.kind}`;
      } else {
        // Only the student knows the right words: a stand-in shows the
        // field takes them.
        byHand = true;
        next =
          target.kind === 'title'
            ? STAND_IN_TITLE
            : target.kind === 'dates'
              ? STAND_IN_DATES
              : STAND_IN_TEXT;
        record.action = `type_stand_in_${target.kind}`;
        const item =
          target.kind === 'title'
            ? null
            : sections[target.section].items[target.item];
        // Missing information about an entry with no dates: the dates.
        if (
          item &&
          finding.category === 'missing_information' &&
          item.dates === null
        ) {
          sections = setItemField(
            sections,
            target.section,
            (target as { item: number }).item,
            'dates',
            STAND_IN_DATES,
          );
          record.action = 'type_stand_in_dates';
          record.outcome = 'fixed_by_hand';
          record.after = STAND_IN_DATES;
          return;
        }
      }
      sections = setText(sections, target, next);
    }
    record.after = next;
    record.outcome = !(await resolved(finding, line, next))
      ? 'still_flagged'
      : byHand
        ? 'fixed_by_hand'
        : 'fixed';
  };

  const fixDates = async (record: FixRecord, target: Target): Promise<void> => {
    const { finding } = record;
    if (target.kind === 'title') {
      record.outcome = 'no_fix_path';
      return;
    }
    const item = sections[target.section].items[target.item];
    record.before = item.dates;
    const swapped =
      finding.category === 'errors' && item.dates !== null
        ? swapRange(item.dates)
        : null;
    const next = swapped ?? STAND_IN_DATES;
    sections = setItemField(
      sections,
      target.section,
      target.item,
      'dates',
      next,
    );
    record.after = next;
    record.action = swapped ? 'edit_dates' : 'type_stand_in_dates';
    record.outcome = (await flagged(finding, [next, record.before ?? '']))
      ? 'still_flagged'
      : 'fixed';
  };

  /** A synthetic entry typed into item `i` of section `s`. */
  const typeEntry = (s: number, i: number): void => {
    const { kind } = sections[s];
    if (kind !== 'skills') {
      sections = setItemField(sections, s, i, 'heading', STAND_IN_TEXT);
    }
    if (kind === 'experience' || kind === 'education') {
      sections = setItemField(sections, s, i, 'dates', STAND_IN_DATES);
    }
    sections = setBullet(sections, s, i, 0, STAND_IN_TEXT);
  };

  /**
   * An unrecognized heading: set the section's type. A section that is not
   * there at all: add it and type into it.
   */
  const fixMissingSection = async (record: FixRecord): Promise<void> => {
    const { finding } = record;
    const kind = missingKind(finding.fixDirection);
    if (!kind) {
      record.outcome = 'no_fix_path';
      return;
    }
    const label = new RegExp(`\\b${kind}\\b`, 'i');
    const again = () => reportedAgain(finding, (reason) => label.test(reason));
    if (!(await again())) {
      record.outcome = 'fixed_by_earlier';
      return;
    }
    const index =
      finding.category === 'formatting' ? retypeCandidate(sections, kind) : -1;
    if (index >= 0) {
      record.before = sections[index].kind;
      sections = setSectionKind(sections, index, kind);
      record.action = 'set_section_kind';
      record.outcome = 'fixed';
    } else {
      sections = addSection(sections, kind);
      typeEntry(sections.length - 1, 0);
      record.action = 'add_section';
      record.outcome = 'fixed_by_hand';
    }
    record.after = kind;
    if (await again()) record.outcome = 'still_flagged';
  };

  /** Add the user's own repo as an entry: its name and URL, nothing more. */
  const fixStrongRepo = async (record: FixRecord): Promise<void> => {
    const { finding } = record;
    if (!(await reportedAgain(finding))) {
      record.outcome = 'fixed_by_earlier';
      return;
    }
    const repo = repoFor(
      finding.neutralReason,
      evidence.flatMap((row) => {
        if (row.source !== 'github' || row.kind !== 'repo') return [];
        const data = GithubRepoDataSchema.safeParse(row.data);
        return data.success ? [data.data] : [];
      }),
    );
    if (!repo) {
      record.outcome = 'no_fix_path';
      return;
    }
    let s = sections.findIndex(
      (x) => x.kind === 'projects' && x.hidden !== true,
    );
    if (s < 0) {
      sections = addSection(sections, 'projects');
      s = sections.length - 1;
    } else {
      sections = addItem(sections, s);
    }
    const i = sections[s].items.length - 1;
    sections = setItemField(sections, s, i, 'heading', repo.name);
    sections = setItemLinks(sections, s, i, [repo.htmlUrl]);
    record.after = repo.name;
    record.action = 'add_item';
    record.outcome = (await reportedAgain(finding)) ? 'still_flagged' : 'fixed';
  };

  /**
   * "No project link": type one. Checked as the roast checks such a claim,
   * against the links of our export.
   */
  const fixMissingLink = async (
    record: FixRecord,
    target: Exclude<Target, { kind: 'title' }>,
  ): Promise<void> => {
    const { finding } = record;
    const { section: s, item: i } = target;
    const item = sections[s].items[i];
    // One URL per entry: the parser keeps one link per URL and page.
    const link = `${STAND_IN_LINK}-${item.id.replace(':', '-')}`;
    sections = setItemLinks(sections, s, i, [
      ...(item.links ?? []).slice(0, 5),
      link,
    ]);
    record.after = link;
    record.action = 'type_stand_in_link';
    const read = (await exported()).parsed;
    const masked = maskSections(visibleSections(sections), contact.name);
    const section = masked.find(
      (x) =>
        x.kind === sections[s].kind && x.items.some((y) => y.id === item.id),
    );
    const claim = { ...finding, itemRef: item.id };
    const dropped =
      read !== null &&
      section !== undefined &&
      dropFalseLinkClaims([claim], section, read, contact.name, masked)
        .length === 0;
    record.outcome = dropped ? 'fixed_by_hand' : 'still_flagged';
  };

  const fixParseHealth = async (record: FixRecord): Promise<void> => {
    const { finding } = record;
    record.action = 'export';
    const read = (await exported()).parsed;
    record.outcome =
      read !== null &&
      !(await reportedAgain(
        finding,
        (_, severity) => severity === finding.severity,
      ))
        ? 'fixed'
        : 'no_fix_path';
  };

  /** Hide extra sections, then drop last bullets, until one page. */
  const fixPageCount = async (record: FixRecord): Promise<void> => {
    record.action = 'export';
    const long = () => reportedAgain(record.finding, () => true);
    while (await long()) {
      const extra = sections.findLastIndex(
        (s) =>
          s.hidden !== true &&
          ['awards', 'certifications', 'other'].includes(s.kind),
      );
      if (extra >= 0) {
        sections = toggleHidden(sections, extra);
        record.action = 'hide_section';
        continue;
      }
      // A few at a time: every try is a full export.
      let removed = 0;
      for (let s = sections.length - 1; s >= 0 && removed < 3; s--) {
        if (sections[s].hidden === true || sections[s].kind === 'skills') {
          continue;
        }
        for (let i = sections[s].items.length - 1; i >= 0; i--) {
          const { bullets } = sections[s].items[i];
          if (bullets.length > 1 && removed < 3) {
            sections = removeBullet(sections, s, i, bullets.length - 1);
            removed++;
          }
        }
      }
      if (removed > 0) {
        record.action = 'delete_bullet';
        continue;
      }
      // No spare bullets left: the student drops an entry, then a section.
      const full = sections.findLastIndex(
        (s) => s.hidden !== true && s.kind !== 'skills' && s.items.length > 1,
      );
      if (full >= 0) {
        sections = deleteItem(sections, full, sections[full].items.length - 1);
        record.action = 'delete_entry';
        continue;
      }
      if (visibleSections(sections).length <= 2) break;
      sections = toggleHidden(
        sections,
        sections.findLastIndex((s) => s.hidden !== true),
      );
      record.action = 'hide_section';
    }
    // An export that could not be read proves nothing.
    record.outcome =
      (await exported()).parsed !== null && !(await long())
        ? 'fixed'
        : 'still_flagged';
  };

  const records: FixRecord[] = findings.map((finding) => ({
    finding,
    outcome: 'no_fix_path',
    action: 'none',
    ai: null,
    error: null,
    before: null,
    after: null,
  }));
  // The page length is judged on the resume as it ends up.
  const order = records
    .map((_, i) => i)
    .sort(
      (a, b) =>
        Number(findings[a].check === 'structure.page_count') -
        Number(findings[b].check === 'structure.page_count'),
    );

  for (const index of order) {
    const record = records[index];
    const { finding } = record;
    const first = locateFinding(original, finding);
    const route = routeFinding(finding, first);
    const now = locateFinding(sections, finding);
    switch (route.kind) {
      case 'bullet':
      case 'field':
      case 'dates':
      case 'missing_link': {
        const goneBefore =
          now === null ||
          (route.kind === 'dates' &&
            !(await flagged(finding, [
              finding.quote,
              textAt(sections, { ...now, kind: 'dates' } as Target) ?? '',
            ])));
        if (goneBefore) record.outcome = 'fixed_by_earlier';
        else if (route.kind === 'dates') await fixDates(record, now);
        else if (route.kind === 'missing_link' && now.kind !== 'title') {
          await fixMissingLink(record, now);
        } else if (now.kind === 'bullet') await fixBullet(record, index, now);
        else await fixField(record, now);
        break;
      }
      case 'missing_section':
        await fixMissingSection(record);
        break;
      case 'strong_repo':
        await fixStrongRepo(record);
        break;
      case 'parse_health':
        await fixParseHealth(record);
        break;
      case 'page_count':
        await fixPageCount(record);
        break;
      case 'no_readme':
        // The README is written on GitHub; gone only if the link already is.
        record.outcome = (await reportedAgain(finding))
          ? 'outside_app'
          : 'fixed_by_earlier';
        break;
      default:
        record.outcome = 'no_fix_path';
    }
  }

  const after = await exportResume(input, sections, contact);
  return {
    records,
    invented,
    accepted,
    before: before.result,
    after: after.result,
    sections,
  };
}
