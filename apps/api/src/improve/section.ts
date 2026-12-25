import { ConsistencyOutputSchema } from '@tempercv/shared';
import { loadPrompt } from '../llm/prompts';
import { wrapResumeAsData } from '../profile/extract';
import { acceptRevision } from './consistency';
import {
  type BulletInput,
  bulletContext,
  type EngineDeps,
  plainLine,
  suggestBullet,
} from './engine';

/**
 * P3.4 — one section, improved.
 *
 * Blueprint (Feature 2): "Improve a section: The bullet workflow in
 * parallel, then a consistency pass. A list of changes to review."
 *
 * Every bullet keeps its own facts and its own code check. The consistency
 * pass may only reword a rewrite, and code drops any reworded line that
 * adds or loses a fact. If the pass fails, the rewrites stand as they are.
 */

export const ALIGNED_NOTE = 'Reworded to match the rest of the section.';

export type BulletResult =
  | { ok: true; input: BulletInput; out: SuggestedBullet }
  | { ok: false; input: BulletInput; error: unknown };

type SuggestedBullet = Awaited<ReturnType<typeof suggestBullet>>;

export async function suggestSection(
  deps: EngineDeps,
  inputs: BulletInput[],
  onProgress: (done: number) => void = () => {},
): Promise<BulletResult[]> {
  let done = 0;
  // All at once: the client's pacer holds them to the rate limit.
  const results = await Promise.all(
    inputs.map(async (input): Promise<BulletResult> => {
      try {
        return { ok: true, input, out: await suggestBullet(deps, input) };
      } catch (error) {
        return { ok: false, input, error };
      } finally {
        onProgress(++done);
      }
    }),
  );
  await alignSection(deps, results);
  return results;
}

/** Reword the rewrites that clash with each other, in place. */
async function alignSection(
  deps: EngineDeps,
  results: BulletResult[],
): Promise<void> {
  const lines = results.flatMap((result) => {
    if (!result.ok) return [];
    const { original, facts } = bulletContext(result.input);
    return [
      {
        result,
        original,
        facts,
        // "No change needed": the student's own wording stays.
        kept: result.out.suggestedText === plainLine(original),
      },
    ];
  });
  if (lines.length < 2 || lines.every((line) => line.kept)) return;

  try {
    const { changes } = await deps.llm.generate({
      kind: 'improve.section',
      schema: ConsistencyOutputSchema,
      system: loadPrompt('improve/section'),
      user: wrapResumeAsData(
        lines
          .map(
            (line, i) =>
              `b${i + 1}${line.kept ? ' KEPT' : ''}: ${line.result.out.suggestedText}`,
          )
          .join('\n'),
      ),
      temperature: 0.2,
    });
    let refused = 0;
    for (const change of changes) {
      const line = lines.find((_, i) => `b${i + 1}` === change.id);
      if (!line || line.kept) continue;
      const revised = plainLine(change.text);
      const { out } = line.result;
      if (
        acceptRevision(
          {
            original: line.original,
            suggestedText: out.suggestedText,
            facts: line.facts,
            questions: out.questions,
          },
          revised,
        )
      ) {
        out.suggestedText = revised;
        out.reason = `${out.reason} ${ALIGNED_NOTE}`;
      } else {
        refused++;
      }
    }
    if (refused > 0) {
      deps.log?.(`improve: consistency pass, ${refused} change(s) refused`);
    }
  } catch (err) {
    // The class name only: a message can quote resume text.
    deps.log?.(
      `improve: consistency pass failed: ${
        err instanceof Error ? err.name : typeof err
      }`,
    );
  }
}
