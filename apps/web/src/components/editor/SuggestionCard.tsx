import { ANSWER_MAX_LENGTH, type Suggestion } from '@tempercv/shared';
import { useState } from 'react';
import type { Improver } from '../../lib/editor/use-suggestion';

const BUTTON =
  'rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-1.5 text-label-md font-medium text-on-surface hover:bg-surface-container disabled:opacity-40';

/**
 * P3.3 — before and after, why, the facts used, the questions, and
 * "Accept, Reject or Try another". Keyed by suggestion id, so answers
 * never carry over to a new suggestion.
 */
export default function SuggestionCard(props: {
  suggestion: Suggestion;
  improver: Improver;
}) {
  const { suggestion, improver } = props;
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const busy = improver.busy !== null;
  const unchanged =
    suggestion.suggestedText === suggestion.originalText.replace(/\*\*/g, '');

  return (
    <section
      aria-label="Suggestion"
      className="flex flex-col gap-2 rounded-lg border border-primary bg-surface-container p-3"
    >
      {!unchanged && (
        <>
          <p className="text-body-sm text-on-surface-variant line-through">
            {suggestion.originalText.replace(/\*\*/g, '')}
          </p>
          <p className="text-body-md text-on-surface">
            {suggestion.suggestedText}
          </p>
        </>
      )}
      <p className="text-body-sm text-on-surface-variant">
        {unchanged ? 'No change needed. ' : ''}
        {suggestion.reason}
      </p>

      {suggestion.questions.map((q) => (
        <label
          key={q.placeholder}
          className="flex flex-col gap-1 text-body-sm text-on-surface"
        >
          <span>
            {q.question} <span className="font-semibold">{q.placeholder}</span>
          </span>
          <input
            className="rounded border border-outline-variant bg-surface-container-lowest px-2 py-1 text-body-md"
            maxLength={ANSWER_MAX_LENGTH}
            placeholder="Leave empty to fill in later"
            value={answers[q.placeholder] ?? ''}
            onChange={(e) =>
              setAnswers((a) => ({ ...a, [q.placeholder]: e.target.value }))
            }
          />
        </label>
      ))}

      {suggestion.factsUsed.length > 0 && (
        <details className="text-body-sm text-on-surface-variant">
          <summary>Facts used ({suggestion.factsUsed.length})</summary>
          <ul className="list-disc pl-5">
            {suggestion.factsUsed.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        </details>
      )}

      <div className="flex flex-wrap gap-2">
        {!unchanged && (
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() => void improver.accept(suggestion, answers)}
          >
            Accept
          </button>
        )}
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => void improver.act(suggestion, 'reject')}
        >
          {unchanged ? 'Close' : 'Reject'}
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => void improver.act(suggestion, 'another')}
        >
          Try another
        </button>
      </div>
    </section>
  );
}
