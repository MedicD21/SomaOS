import Link from 'next/link';
import { localDateOf } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { check, getRequestContext, withCtxDb } from '@/server/context';
import { loadTrainingSetup, profileEditorInitial, windowText } from '@/server/training/setup';
import { loadWizardProgress } from '@/server/wizard-progress';
import { BucketList, CourseCreditList, ProfileList } from './ce-lists';
import { ArchiveForm } from './forms';

/**
 * Training overview: what is set up, with archive and approve actions. Adding things happens in the guided
 * training setup (/admin/training/setup), one step at a time.
 */
export default async function TrainingAdminPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('training')) return <Forbidden reason="training is not enabled for this department" />;
  const d = check(ctx, 'training.course.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const today = localDateOf(new Date(), ctx.tenant.timezone);
  const c = await withCtxDb(ctx, (tx) => loadTrainingSetup(tx, today));
  const saved = await loadWizardProgress(ctx, 'training-setup');
  const editInitial = Object.fromEntries(
    c.profileKeys.map((k) => [k.key, profileEditorInitial(c.profiles.find((p) => p.key === k.key)!)]),
  );
  const unapproved = c.profileKeys.filter((k) => !c.profiles.some((p) => p.key === k.key && p.status === 'approved'));

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Training</h1>
      <p className="text-muted">
        Categories, courses, CE renewal profiles and the hours people must earn. Everything is yours to edit: starter hour figures are examples,
        not verified registry, state or ISO requirements. Archive instead of deleting.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/admin/training/setup" className="inline-flex min-h-11 items-center rounded-md bg-brand px-4 font-medium text-on-brand">
          {saved ? 'Continue training setup' : 'Open training setup'}
        </Link>
        <span className="text-sm text-muted">Step by step: categories, credit buckets, courses and their CE credit, renewal profiles, requirements.</span>
      </div>

      <section aria-label="Setup summary" className="grid gap-3 sm:grid-cols-3">
        {[
          ['Categories', c.categories.filter((x) => !x.archived).length],
          ['Courses', c.courses.filter((x) => !x.archived).length],
          ['Renewal profiles', c.profileKeys.length],
          ['Not yet approved', unapproved.length],
          ['Credit buckets', c.buckets.filter((x) => !x.archived).length],
          ['Requirements', c.requirements.filter((x) => !x.archived).length],
        ].map(([label, n]) => (
          <div key={label} className="rounded-lg border border-line p-3">
            <p className="text-sm text-muted">{label}</p>
            <p className="text-2xl font-bold">{n}</p>
          </div>
        ))}
      </section>

      <Card title="CE renewal profiles">
        <p className="mb-3 text-sm text-muted">
          A profile says what a credential&apos;s renewal needs. Completed classes apply to it automatically through each course&apos;s credit lines.
          Members see their progress under Training → Renewals.
        </p>
        <ProfileList c={c} editInitial={editInitial} />
      </Card>

      <Card title="Credit buckets">
        <BucketList c={c} />
      </Card>

      <Card title="Course CE credit">
        <CourseCreditList c={c} />
      </Card>

      <Card title="Categories">
        <ul aria-label="Training categories" className="space-y-2">
          {c.categories.map((x) => (
            <li key={x.id} className="rounded-lg border border-line p-3">
              <span className="font-medium">{x.label}</span>{x.externalCode ? ` (${x.externalCode})` : ''}{x.archived ? ' · archived' : ''}
              {!x.archived && <details className="mt-1"><summary className="cursor-pointer text-sm underline">Archive</summary><ArchiveForm kind="category" id={x.id} label={x.label} /></details>}
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Courses">
        <ul aria-label="Training courses" className="space-y-2">
          {c.courses.map((x) => (
            <li key={x.id} className="rounded-lg border border-line p-3">
              <span className="font-medium">{x.label}</span> · {x.categoryLabel} · {x.defaultHours} h
              {x.credentialLabel ? ` · grants ${x.credentialLabel} (${x.minHoursPct}% of hours)` : ''}{x.archived ? ' · archived' : ''}
              {!x.archived && <details className="mt-1"><summary className="cursor-pointer text-sm underline">Archive</summary><ArchiveForm kind="course" id={x.id} label={x.label} /></details>}
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Requirements">
        <ul aria-label="Training requirements" className="space-y-2">
          {c.requirements.map((r) => (
            <li key={r.id} className="rounded-lg border border-line p-3">
              <span className="font-medium">{r.label}</span> · {r.requiredHours} h of {r.categoryLabel} {windowText(r.window)}
              <span className="block text-sm text-muted">{r.who} · from {r.effectiveFrom}{r.effectiveTo ? ` to ${r.effectiveTo}` : ''}{r.archived ? ' · archived' : ''}</span>
              {!r.archived && <details className="mt-1"><summary className="cursor-pointer text-sm underline">Archive</summary><ArchiveForm kind="requirement" id={r.id} label={r.label} /></details>}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
