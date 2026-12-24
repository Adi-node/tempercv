import type {
  EditorFinding,
  ProfileItem,
  ProfileSection,
} from '@tempercv/shared';
import { type KeyboardEvent, useState } from 'react';
import { toggleBold } from '../../lib/editor/bold';
import {
  addBullet,
  deleteItem,
  deleteSection,
  moveSection,
  removeBullet,
  setBullet,
  setItemField,
  setSectionTitle,
  toggleHidden,
} from '../../lib/editor/ops';
import type { Improver } from '../../lib/editor/use-suggestion';
import FindingBadges from './FindingBadges';
import SuggestionCard from './SuggestionCard';

/** Apply a pure edit; `mergeKey` groups typing into one undo step. */
export type Edit = (
  change: (sections: ProfileSection[]) => ProfileSection[],
  mergeKey?: string,
) => void;

interface SectionCardProps {
  section: ProfileSection;
  index: number;
  count: number;
  findings: EditorFinding[];
  edit: Edit;
  improver: Improver;
}

const INPUT =
  'w-full rounded border border-outline-variant bg-surface-container-lowest px-2 py-1 text-body-md text-on-surface focus:border-primary focus:outline-none';
const ICON_BUTTON =
  'inline-flex items-center rounded p-1 text-on-surface-variant hover:bg-surface-container disabled:opacity-30';

function IconButton(props: {
  icon: string;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={ICON_BUTTON}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <span className="material-symbols-outlined text-[18px]">
        {props.icon}
      </span>
    </button>
  );
}

/** A blank title is never saved, but the field may be blank while retyping. */
function TitleInput(props: { title: string; onChange: (t: string) => void }) {
  const [blank, setBlank] = useState<string | null>(null);
  return (
    <input
      aria-label="Section title"
      className={`${INPUT} min-w-0 flex-1 font-semibold uppercase`}
      value={blank ?? props.title}
      onChange={(e) => {
        const value = e.target.value;
        setBlank(value.trim() === '' ? value : null);
        props.onChange(value);
      }}
      onBlur={() => {
        setBlank(null);
      }}
    />
  );
}

export default function SectionCard({
  section,
  index,
  count,
  findings,
  edit,
  improver,
}: SectionCardProps) {
  const name = section.title;
  return (
    <section
      aria-label={name}
      className="flex flex-col gap-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4"
    >
      <div className="flex items-center gap-1">
        <TitleInput
          title={section.title}
          onChange={(title) =>
            edit((s) => setSectionTitle(s, index, title), `title:${index}`)
          }
        />
        <IconButton
          icon="arrow_upward"
          label={`Move ${name} up`}
          disabled={index === 0}
          onClick={() => edit((s) => moveSection(s, index, -1))}
        />
        <IconButton
          icon="arrow_downward"
          label={`Move ${name} down`}
          disabled={index === count - 1}
          onClick={() => edit((s) => moveSection(s, index, 1))}
        />
        <IconButton
          icon={section.hidden ? 'visibility_off' : 'visibility'}
          label={section.hidden ? `Show ${name}` : `Hide ${name}`}
          onClick={() => edit((s) => toggleHidden(s, index))}
        />
        <IconButton
          icon="delete"
          label={`Delete ${name}`}
          onClick={() => edit((s) => deleteSection(s, index))}
        />
      </div>

      <FindingBadges
        key={findings.map((f) => f.id).join()}
        findings={findings}
      />

      {section.hidden ? (
        <p className="text-body-sm text-on-surface-variant">
          Hidden — not on the resume, and not roasted.
        </p>
      ) : (
        section.items.map((item, i) => (
          <ItemFields
            key={item.id}
            item={item}
            section={index}
            index={i}
            edit={edit}
            improver={improver}
          />
        ))
      )}
    </section>
  );
}

function ItemFields(props: {
  item: ProfileItem;
  section: number;
  index: number;
  edit: Edit;
  improver: Improver;
}) {
  const { item, section: s, index: i, edit, improver } = props;
  const { suggestion, busy } = improver;
  const isTarget = (bullet: string): boolean =>
    suggestion?.targetRef === item.id && suggestion.originalText === bullet;
  const isWriting = (bullet: string): boolean =>
    busy?.itemId === item.id && busy.bullet === bullet;
  // Two identical bullets share one card, under the first.
  const cardAt = item.bullets.findIndex(isTarget);

  const field = (name: 'heading' | 'subheading' | 'dates', label: string) => (
    <input
      aria-label={label}
      placeholder={label}
      className={INPUT}
      value={item[name] ?? ''}
      onChange={(e) =>
        edit(
          (all) => setItemField(all, s, i, name, e.target.value),
          `${name}:${s}:${i}`,
        )
      }
    />
  );

  const onBoldKey = (
    event: KeyboardEvent<HTMLTextAreaElement>,
    b: number,
  ): void => {
    if (!(event.ctrlKey || event.metaKey) || event.key !== 'b') return;
    event.preventDefault();
    const box = event.currentTarget;
    const next = toggleBold(box.value, box.selectionStart, box.selectionEnd);
    edit((all) => setBullet(all, s, i, b, next.text));
    requestAnimationFrame(() => {
      box.setSelectionRange(next.selectionStart, next.selectionEnd);
    });
  };

  return (
    <div className="flex flex-col gap-2 border-outline-variant border-t pt-3">
      <div className="flex items-center gap-2">
        {field('heading', 'Heading')}
        <IconButton
          icon="delete"
          label={`Delete entry ${item.heading ?? i + 1}`}
          onClick={() => edit((all) => deleteItem(all, s, i))}
        />
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {field('subheading', 'Subheading')}
        {field('dates', 'Dates')}
      </div>
      {item.bullets.map((bullet, b) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: bullets are plain strings with no id; the textarea is fully controlled.
        <div key={b} className="flex flex-col gap-2">
          <div className="flex items-start gap-2">
            <textarea
              aria-label={`Bullet ${b + 1}`}
              className={`${INPUT} field-sizing-content resize-y`}
              rows={2}
              value={bullet}
              onKeyDown={(e) => {
                onBoldKey(e, b);
              }}
              onChange={(e) =>
                edit(
                  (all) => setBullet(all, s, i, b, e.target.value),
                  `bullet:${s}:${i}:${b}`,
                )
              }
            />
            <IconButton
              icon={isWriting(bullet) ? 'hourglass_top' : 'auto_fix_high'}
              label={
                isWriting(bullet)
                  ? 'Writing a suggestion…'
                  : suggestion && !isTarget(bullet)
                    ? 'Accept or reject the open suggestion first'
                    : `Improve bullet ${b + 1}`
              }
              disabled={
                busy !== null || suggestion !== null || bullet.trim() === ''
              }
              onClick={() => void improver.improve(item.id, bullet)}
            />
            <IconButton
              icon="close"
              label={`Remove bullet ${b + 1}`}
              onClick={() => edit((all) => removeBullet(all, s, i, b))}
            />
          </div>
          {isWriting(bullet) && (
            <p role="status" className="text-body-sm text-on-surface-variant">
              Writing a suggestion…
            </p>
          )}
          {suggestion && b === cardAt && (
            <SuggestionCard
              key={suggestion.id}
              suggestion={suggestion}
              improver={improver}
            />
          )}
        </div>
      ))}
      <button
        type="button"
        className="self-start text-label-md font-medium text-primary hover:underline"
        onClick={() => edit((all) => addBullet(all, s, i))}
      >
        + Add bullet
      </button>
    </div>
  );
}
