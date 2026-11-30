'use client';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Wizard, type SavedProgress, type StepProps, type WizardDefinition } from '@/components/wizard';
import type { TrainingSetupContext } from '@/server/training/setup';
import { AddBucketForm, CourseCreditForm, ProfileEditor, type ProfileInitial } from '../ce-forms';
import { BucketList, CourseCreditList, ProfileList } from '../ce-lists';
import { AddCategoryForm, AddCourseForm, AddRequirementForm } from '../forms';

/** Loaded by page.tsx on every render, so the lists update after each embedded form saves. */
export type TrainingSetupWizardContext = TrainingSetupContext & { editInitial: Record<string, ProfileInitial> };
type P = StepProps<TrainingSetupWizardContext>;

function Chips({ items, empty, label }: { items: string[]; empty: string; label: string }) {
  if (items.length === 0) return <p className="text-muted">{empty}</p>;
  return (
    <ul aria-label={label} className="flex flex-wrap gap-2">
      {items.map((i, n) => <li key={n} className="rounded-md border border-line px-3 py-1 text-sm">{i}</li>)}
    </ul>
  );
}

const Box = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="rounded-md border border-line p-4">
    <h3 className="mb-3 font-semibold">{title}</h3>
    {children}
  </div>
);

function Categories(p: P) {
  return (
    <div className="space-y-4">
      <Chips label="Categories" items={p.context.categories.filter((c) => !c.archived).map((c) => c.label)} empty="No categories yet." />
      <Box title="Add a category"><AddCategoryForm /></Box>
    </div>
  );
}

function Buckets(p: P) {
  return (
    <div className="space-y-4">
      <BucketList c={p.context} />
      <Box title="Add a credit bucket"><AddBucketForm /></Box>
    </div>
  );
}

function Courses(p: P) {
  const c = p.context;
  return (
    <div className="space-y-4">
      <Chips label="Courses" items={c.courses.filter((x) => !x.archived).map((x) => `${x.label} (${x.defaultHours} h)`)} empty="No courses yet." />
      {c.activeCategories.length > 0
        ? <Box title="Add a course"><AddCourseForm categories={c.activeCategories} credentialTypes={c.credentialTypes} /></Box>
        : <p className="text-muted">Add a category first (step 1).</p>}
      <Box title="How each course counts toward renewals">
        <CourseCreditList c={c} />
        <div className="mt-4">
          <CourseCreditForm courses={c.courseCredits} profiles={c.profileKeys} components={c.components} topics={c.topics} idPrefix="wiz-ccr" />
        </div>
      </Box>
    </div>
  );
}

function Profiles(p: P) {
  const c = p.context;
  return (
    <div className="space-y-4">
      <ProfileList c={c} editInitial={c.editInitial} />
      <Box title="Add a renewal profile">
        {c.credentialTypes.length === 0
          ? <p className="text-muted">Add a credential type first under <Link className="underline" href="/admin/scheduling/credential-types">Credential types</Link>.</p>
          : <ProfileEditor credentialTypes={c.credentialTypes} components={c.components} topics={c.topics} idPrefix="wiz-new" />}
      </Box>
    </div>
  );
}

function Requirements(p: P) {
  const c = p.context;
  return (
    <div className="space-y-4">
      <Chips label="Requirements" items={c.requirements.filter((r) => !r.archived).map((r) => `${r.label}: ${r.requiredHours} h`)} empty="No requirements yet." />
      {c.activeCategories.length > 0
        ? <Box title="Add a requirement"><AddRequirementForm categories={c.activeCategories} ranks={c.ranks} roles={c.roles} today={c.today} /></Box>
        : <p className="text-muted">Add a category first (step 1).</p>}
    </div>
  );
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const trainingSetupWizard: WizardDefinition<TrainingSetupWizardContext> = {
  key: 'training-setup',
  title: 'Training setup',
  description: 'Set up training one part at a time. Each form saves as you go; stop whenever you like and continue later.',
  steps: [
    {
      key: 'categories',
      title: 'Hour categories',
      description: 'The kinds of training you count hours in, such as Fire, EMS or Hazmat.',
      help: 'Requirements count hours per category. A reporting code (for example an ISO or state code) is free text.',
      form: false,
      Component: Categories,
      summary: (_v, _d, c) => [{ label: 'Categories', value: c.categories.filter((x) => !x.archived).map((x) => x.label).join(', ') || 'None' }],
    },
    {
      key: 'buckets',
      title: 'CE credit buckets',
      description: 'Where renewal hours go: components (such as National, Local, Individual) and topics inside them.',
      help: 'Buckets are just names. How many hours each one needs is set per renewal profile in a later step, so one class can count toward several renewals.',
      form: false,
      Component: Buckets,
      summary: (_v, _d, c) => [
        { label: 'Components', value: c.components.map((b) => b.label).join(', ') || 'None' },
        { label: 'Topics', value: c.topics.map((b) => b.label).join(', ') || 'None' },
      ],
    },
    {
      key: 'courses',
      title: 'Courses and their CE credit',
      description: 'Your course catalog, and which buckets each course counts toward.',
      help: 'When an instructor completes a class, every attendee\'s hours are applied to each of their open renewals that the course counts toward. Nothing to copy by hand. Leave hours blank to count everything the member attended.',
      form: false,
      Component: Courses,
      summary: (_v, _d, c) => [
        { label: 'Courses', value: String(c.courses.filter((x) => !x.archived).length) },
        { label: 'Courses with CE credit', value: String(c.courseCredits.filter((x) => x.lines.length > 0).length) },
      ],
    },
    {
      key: 'profiles',
      title: 'Renewal profiles',
      description: 'For each credential you track CE for: the hours its renewal needs, by component and topic.',
      help: 'Save a draft, check every figure against its official source, then approve it with the date it takes effect. Leave a figure blank until you have verified it. Approved versions never change; a change starts a new version.',
      form: false,
      Component: Profiles,
      summary: (_v, _d, c) => [
        { label: 'Profiles', value: c.profileKeys.map((k) => k.label).join(', ') || 'None' },
        { label: 'Approved', value: count(c.profileKeys.filter((k) => c.profiles.some((p) => p.key === k.key && p.status === 'approved')).length, 'profile') },
      ],
    },
    {
      key: 'requirements',
      title: 'Hour requirements',
      description: 'Hours per category each rank or role must earn in a window, such as annual department training.',
      form: false,
      Component: Requirements,
      summary: (_v, _d, c) => [{ label: 'Requirements', value: String(c.requirements.filter((r) => !r.archived).length) }],
    },
  ],
  review: {
    title: 'Review',
    description: 'Each part was saved as you went. Finishing marks training setup as done on the setup overview. You can run it again any time.',
    submitLabel: 'Finish training setup',
  },
  commit: async () => ({ ok: true, message: 'Training setup is complete.', href: '/admin/training' }),
  Done: function Done({ result, context, restart }) {
    const unapproved = context.profileKeys.filter((k) => !context.profiles.some((p) => p.key === k.key && p.status === 'approved'));
    return (
      <div className="space-y-4">
        <p role="status" className="font-medium">{result.message}</p>
        {unapproved.length > 0 && <p>{count(unapproved.length, 'renewal profile')} still need approval before members&apos; progress counts as confirmed.</p>}
        <div className="flex flex-wrap gap-3">
          <Link className="inline-flex min-h-11 items-center underline" href="/admin/training">Training overview</Link>
          <Link className="inline-flex min-h-11 items-center underline" href="/training/renewals">Renewals</Link>
          <Button type="button" variant="secondary" onClick={restart}>Run setup again</Button>
        </div>
      </div>
    );
  },
};

export function TrainingSetupWizard({ context, saved }: { context: TrainingSetupWizardContext; saved: SavedProgress }) {
  return <Wizard definition={trainingSetupWizard} context={context} saved={saved} exitHref="/admin/training" />;
}
