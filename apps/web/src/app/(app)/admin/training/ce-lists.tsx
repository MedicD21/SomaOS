'use client';
import type { TrainingSetupContext } from '@/server/training/setup';
import { ApproveProfileForm, ArchiveReasonForm, ProfileEditor, type ProfileInitial } from './ce-forms';

type Profile = TrainingSetupContext['profiles'][number];

const hours = (n: number | null) => (n === null ? 'blank (unverified)' : `${n} h`);

function rulesText(p: Profile): string[] {
  const out = [`Total: ${hours(p.rules.totalHours)}`];
  for (const c of p.rules.components) {
    const topics = (c.topics ?? []).map((t) => `${t.label} ${hours(t.hours)}`).join(', ');
    out.push(`${c.label}: ${hours(c.hours)}${topics ? ` (topics: ${topics})` : ''}`);
  }
  for (const cap of p.rules.caps ?? []) out.push(`At most ${hours(cap.maxHours)} of format ${cap.format}`);
  if (p.rules.overflow) out.push(`Extra hours spill into ${p.rules.components.find((c) => c.key === p.rules.overflow)?.label ?? p.rules.overflow}`);
  return out;
}

/** Every renewal profile with its versions, a clear banner on examples and unverified drafts, and the actions allowed. */
export function ProfileList({ c, editInitial }: { c: TrainingSetupContext; editInitial: Record<string, ProfileInitial> }) {
  const keys = [...new Set(c.profiles.map((p) => p.key))];
  if (keys.length === 0) return <p className="text-muted">No renewal profiles yet.</p>;
  return (
    <ul aria-label="Renewal profiles" className="space-y-3">
      {keys.map((key) => {
        const versions = c.profiles.filter((p) => p.key === key);
        const newest = versions[0]!;
        const draft = versions.find((v) => v.status === 'draft');
        const archived = versions.every((v) => v.status === 'archived');
        return (
          <li key={key} className="rounded-lg border border-line p-3">
            <p className="font-medium">{newest.label}</p>
            <p className="text-sm text-muted">Renews {newest.credentialLabel}</p>
            {(newest.isExample || (draft && !draft.complete)) && !archived && (
              <p role="note" className="mt-2 rounded-md border border-warning bg-warning/10 p-2 text-sm">
                {newest.isExample ? 'EXAMPLE profile: not verified. ' : ''}
                Hour figures left blank are unverified. Members see progress marked &quot;not approved&quot; until this profile is approved.
              </p>
            )}
            <ul className="mt-2 space-y-2" aria-label={`Versions of ${newest.label}`}>
              {versions.map((v) => (
                <li key={v.id} className="rounded-md border border-line p-2 text-sm">
                  <span className="font-medium">Version {v.version}</span> · {v.status === 'approved' ? `approved, from ${v.effectiveFrom}${v.effectiveTo ? ` to ${v.effectiveTo}` : ''}` : v.status}
                  {v.sourceRef ? ` · source: ${v.sourceRef}` : ''}
                  <ul className="mt-1 list-disc pl-5">{rulesText(v).map((t) => <li key={t}>{t}</li>)}</ul>
                  {v.status === 'draft' && (v.complete
                    ? <details className="mt-1"><summary className="cursor-pointer underline">Approve version {v.version}</summary><ApproveProfileForm profileId={v.id} label={`${v.label} version ${v.version}`} today={c.today} /></details>
                    : <p className="mt-1 text-muted">Fill in every hour figure to approve this version.</p>)}
                </li>
              ))}
            </ul>
            {!archived && editInitial[key] && (
              <details className="mt-2">
                <summary className="cursor-pointer text-sm underline">{draft ? 'Edit the draft' : 'Start a new version'}</summary>
                <div className="mt-2">
                  <ProfileEditor credentialTypes={c.credentialTypes} components={c.components} topics={c.topics} initial={editInitial[key]} idPrefix={`edit-${key}`} />
                </div>
              </details>
            )}
            {!archived && (
              <details className="mt-2">
                <summary className="cursor-pointer text-sm underline">Archive {newest.label}</summary>
                <ArchiveReasonForm kind="profile" id={key} label={newest.label} />
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function BucketList({ c }: { c: TrainingSetupContext }) {
  if (c.buckets.length === 0) return <p className="text-muted">No credit buckets yet.</p>;
  return (
    <ul aria-label="Credit buckets" className="flex flex-wrap gap-2">
      {c.buckets.map((b) => (
        <li key={b.id} className="rounded-md border border-line px-3 py-1 text-sm">
          {b.label} <span className="text-muted">({b.kind}{b.archived ? ', archived' : ''})</span>
          {!b.archived && (
            <details>
              <summary className="cursor-pointer underline">Archive</summary>
              <ArchiveReasonForm kind="bucket" id={b.id} label={b.label} />
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

export function CourseCreditList({ c }: { c: TrainingSetupContext }) {
  const label = (k: string) => c.components.find((b) => b.key === k)?.label ?? c.topics.find((b) => b.key === k)?.label ?? k;
  const profile = (k: string) => (k ? (c.profileKeys.find((p) => p.key === k)?.label ?? k) : 'every profile');
  return (
    <ul aria-label="Course CE credit" className="space-y-1 text-sm">
      {c.courseCredits.map((cc) => (
        <li key={cc.courseId}>
          <span className="font-medium">{cc.courseLabel}</span>
          {cc.courseNumber ? ` · #${cc.courseNumber}` : ''}{cc.deliveryFormat ? ` · ${cc.deliveryFormat}` : ''}:{' '}
          {cc.lines.length === 0 ? 'no CE credit' : cc.lines.map((l) => `${l.hours || 'all'} h ${label(l.component)}${l.topic ? ` / ${label(l.topic)}` : ''} for ${profile(l.profileKey)}`).join('; ')}
        </li>
      ))}
    </ul>
  );
}
