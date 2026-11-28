'use client';
import Link from 'next/link';
import { leaveSetupBanksStepSchema, leaveSetupPoliciesStepSchema, leaveSetupTypesStepSchema } from '@soma/validators';
import { RuleWorkbench } from '@/components/rule-builder/RuleWorkbench';
import type { Doc } from '@/components/rule-builder/path';
import type { VersionView } from '@/components/rule-builder/CompareVersions';
import { Button } from '@/components/ui/button';
import { Wizard, type SavedProgress, type StepProps, type WizardDefinition } from '@/components/wizard';
import { approvePolicy, savePolicy, simulateAccrualPolicy } from '../actions';
import { AddBankForm, AddLeaveTypeForm, TypeAudienceForm, TypeUseLimitForm } from '../forms';
import { describeUseLimit, type UseLimit } from '@/lib/leave-use-limit';

type Option = { id: string; label: string };

/** Loaded by page.tsx on every render, so lists update after each embedded form saves. */
export type LeaveSetupContext = {
  banks: { id: string; key: string; label: string }[];
  types: {
    id: string;
    label: string;
    bank: string | null;
    leadTimeDays: number;
    requiresDocumentation: boolean;
    audience: 'member' | 'officer';
    useLimit: UseLimit;
  }[];
  policies: {
    bankKey: string;
    bankLabel: string;
    status: string;
    hasPolicy: boolean;
    initial: Doc;
    draftVersion: number | null;
    savedPayload: Doc | null;
    versions: VersionView[];
  }[];
  members: Option[];
  canApprove: boolean;
};
type P = StepProps<LeaveSetupContext>;

function StepError({ p }: { p: P }) {
  const message = p.errors[''];
  return message ? <p role="alert" className="text-sm text-danger">{message}</p> : null;
}

function Banks(p: P) {
  const c = p.context;
  return (
    <div className="space-y-4">
      <StepError p={p} />
      <ul aria-label="Leave banks" className="space-y-1">
        {c.banks.length === 0 && <li className="text-muted">No leave banks yet.</li>}
        {c.banks.map((b) => (
          <li key={b.id}><span className="font-medium">{b.label}</span> <code className="text-sm text-muted">{b.key}</code></li>
        ))}
      </ul>
      <div className="rounded-md border border-line p-4">
        <h3 className="mb-3 font-semibold">Add a leave bank</h3>
        <AddBankForm />
      </div>
    </div>
  );
}

function typeDetails(t: LeaveSetupContext['types'][number]): string {
  return [
    t.bank ? `draws from ${t.bank}` : 'no balance',
    t.leadTimeDays > 0 ? `${t.leadTimeDays} days notice` : null,
    t.requiresDocumentation ? 'documentation required' : null,
    t.audience === 'officer' ? 'officers and admin only' : 'all members',
    describeUseLimit(t.useLimit),
  ].filter(Boolean).join(' · ');
}

function Types(p: P) {
  const c = p.context;
  return (
    <div className="space-y-4">
      <StepError p={p} />
      <ul aria-label="Leave types" className="space-y-2">
        {c.types.length === 0 && <li className="text-muted">No leave types yet.</li>}
        {c.types.map((t) => (
          <li key={t.id}>
            <span className="font-medium">{t.label}</span>
            <span className="text-sm text-muted"> · {typeDetails(t)}</span>
            <details>
              <summary className="cursor-pointer text-sm underline">Change {t.label}</summary>
              <TypeAudienceForm id={t.id} label={t.label} audience={t.audience} />
              <TypeUseLimitForm id={t.id} label={t.label} limit={t.useLimit} />
            </details>
          </li>
        ))}
      </ul>
      <div className="rounded-md border border-line p-4">
        <h3 className="mb-3 font-semibold">Add a leave type</h3>
        <AddLeaveTypeForm banks={c.banks.map((b) => ({ id: b.id, label: b.label }))} />
      </div>
    </div>
  );
}

function Policies(p: P) {
  const c = p.context;
  return (
    <div className="space-y-6">
      <StepError p={p} />
      {c.policies.map((pol) => (
        <section key={pol.bankKey} aria-labelledby={`${p.idPrefix}-${pol.bankKey}`} className="space-y-3 rounded-md border border-line p-4">
          <h3 id={`${p.idPrefix}-${pol.bankKey}`} className="text-base font-semibold">{pol.bankLabel} policy</h3>
          <p data-testid={`policy-status-${pol.bankKey}`} className="text-sm">{pol.status}</p>
          <RuleWorkbench
            kind="accrual"
            uid={`wiz-${pol.bankKey}`}
            label={pol.bankLabel}
            initial={pol.initial}
            draftVersion={pol.draftVersion}
            savedPayload={pol.savedPayload}
            versions={pol.versions}
            suggestions={{ payCodes: [], banks: [] }}
            members={c.members}
            canApprove={c.canApprove}
            actions={{ save: savePolicy, simulate: simulateAccrualPolicy, approve: approvePolicy }}
          />
        </section>
      ))}
    </div>
  );
}

const banksWithoutPolicy = (c: LeaveSetupContext): string[] => c.policies.filter((x) => !x.hasPolicy).map((x) => x.bankLabel);

export const leaveSetupWizard: WizardDefinition<LeaveSetupContext> = {
  key: 'leave-setup',
  title: 'Leave setup',
  description: 'Set up leave one section at a time: the balances members draw from, the kinds of leave they can request, and how each balance is earned. Each step saves as you go.',
  steps: [
    {
      key: 'banks',
      title: 'Leave banks',
      description: 'The balances members draw from, such as Vacation, Sick and Compensatory time.',
      help: 'A bank holds hours. Leave types draw from a bank, and each bank has its own accrual policy (how hours are earned, capped, carried over and expire).',
      schema: (c) => leaveSetupBanksStepSchema(c.banks.length),
      form: false,
      Component: Banks,
      summary: (_v, _d, c) => [{ label: 'Banks', value: c.banks.map((b) => b.label).join(', ') || 'None' }],
    },
    {
      key: 'types',
      title: 'Leave types',
      description: 'What members request: the bank it draws from, documentation, notice, who may request it and how often.',
      help:
        'Officer-only types are hidden from crew members and refused for them.\n' +
        'A use limit counts pending and approved requests of that type, for example "2 uses per calendar year, at least 2 h each". The member sees the reason when a request is refused.',
      schema: (c) => leaveSetupTypesStepSchema(c.types.length),
      form: false,
      Component: Types,
      summary: (_v, _d, c) => c.types.map((t) => ({ label: t.label, value: typeDetails(t) })),
    },
    {
      key: 'policies',
      title: 'Accrual policies',
      description: 'For each bank: how hours are earned (tiers by years of service, anniversary grants), caps, carryover and expiry. Preview a sample member’s year before approving.',
      help:
        'Save a draft, then use Simulate to preview a year for a real member or a sample one (hire date, balance, hours worked and paid leave per period).\n' +
        'Nothing accrues until a policy is approved. Approving needs leave and configuration authority, and the exact draft must have been simulated first.\n' +
        'Hours can be earned per period, per hours worked (or per hours in paid status: worked plus paid leave), or credited once a year on a date or hire anniversary. Anniversary grants add a one-off lump on completing a year of service.\n' +
        'Carryover can cap the balance on a reset date, and hours can expire a number of years after they were earned, oldest first, automatically or after a leave manager decides.',
      schema: (c) => leaveSetupPoliciesStepSchema(banksWithoutPolicy(c)),
      skipIf: (_d, c) => c.banks.length === 0,
      form: false,
      Component: Policies,
      summary: (_v, _d, c) => c.policies.map((x) => ({ label: x.bankLabel, value: x.status })),
    },
  ],
  review: {
    title: 'Finish',
    description: 'Each section was saved as you went. Finishing marks leave setup as done on the setup overview. Draft policies still need approving before anything accrues.',
    submitLabel: 'Finish leave setup',
  },
  commit: async (_data, c) => {
    const missing = banksWithoutPolicy(c);
    if (missing.length) return { ok: false, message: `Save a policy for: ${missing.join(', ')}`, fieldErrors: { 'policies.': `Save a policy for: ${missing.join(', ')}` } };
    return { ok: true, message: 'Leave setup is complete.', href: '/admin/leave' };
  },
  Done: function Done({ result, context, restart }) {
    const drafts = context.policies.filter((x) => x.draftVersion !== null).map((x) => x.bankLabel);
    return (
      <div className="space-y-4">
        <p role="status" className="font-medium">{result.message}</p>
        {drafts.length > 0 && <p>Still drafts (approve them to start accruing): {drafts.join(', ')}.</p>}
        <div className="flex flex-wrap gap-3">
          <Link className="inline-flex min-h-11 items-center underline" href="/admin/leave">Leave overview</Link>
          <Link className="inline-flex min-h-11 items-center underline" href="/admin">Setup overview</Link>
          <Button type="button" variant="secondary" onClick={restart}>Run leave setup again</Button>
        </div>
      </div>
    );
  },
};

export function LeaveSetupWizard({ context, saved }: { context: LeaveSetupContext; saved: SavedProgress }) {
  return <Wizard definition={leaveSetupWizard} context={context} saved={saved} exitHref="/admin/leave" />;
}
