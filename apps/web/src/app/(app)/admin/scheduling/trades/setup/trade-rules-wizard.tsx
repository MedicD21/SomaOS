'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  tradeEligibilityStepSchema,
  tradeHoursStepSchema,
  tradeNoShowStepSchema,
  tradeOvertimeStepSchema,
  tradePaybackStepSchema,
  tradeRulesFromWizard,
  tradeSameDayStepSchema,
  tradeScheduleStepSchema,
  type TradeRulesWizardData,
} from '@soma/validators';
import {
  IDLE,
  Wizard,
  WizardCheckbox,
  WizardCheckboxGroup,
  WizardSelect,
  WizardText,
  toFormData,
  type SavedProgress,
  type StepProps,
  type SummaryLine,
  type WizardData,
  type WizardDefinition,
} from '@/components/wizard';
import type { TradePreview } from '@/server/scheduling/trade-rules';
import { previewTradeRules, saveTradeRules } from '../actions';

export type TradeRulesContext = {
  banks: { value: string; label: string }[];
  members: { value: string; label: string }[];
  /** The saved rules as wizard answers (the starting answers). */
  initial: TradeRulesWizardData;
  today: string;
  terms: { members: string; member: string };
};

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const on = (v: unknown): boolean => v === true;
const off = (label: string): SummaryLine[] => [{ label, value: 'Off' }];

function Eligibility(p: StepProps<TradeRulesContext>) {
  return (
    <div className="space-y-4">
      <WizardCheckbox step={p} name="on" label="Require a minimum leave balance to trade" />
      {on(p.values.on) && (
        <>
          {p.context.banks.length === 0 ? (
            <p className="text-sm text-danger">No leave banks exist yet. Add them under Admin → Leave first.</p>
          ) : (
            <WizardCheckboxGroup step={p} name="bankIds" label="Leave banks that count" options={p.context.banks}
              hint="The balances of the chosen banks are added together." />
          )}
          <WizardText step={p} name="minHours" type="number" label="Minimum balance (hours)" required hint="For example 48." />
        </>
      )}
    </div>
  );
}

function Payback(p: StepProps<TradeRulesContext>) {
  return (
    <div className="space-y-4">
      <WizardCheckbox step={p} name="on" label="Limit how long a trade may take to pay back" />
      {on(p.values.on) && (
        <WizardText step={p} name="maxDays" type="number" label="Pay back within (days)" required
          hint="The shift given away and the shift worked in return can be at most this many days apart. Both dates are always recorded." />
      )}
    </div>
  );
}

function Hours(p: StepProps<TradeRulesContext>) {
  return (
    <div className="space-y-4">
      <WizardCheckbox step={p} name="capOn" label="Cap the hours worked in a row, including the traded shift" />
      {on(p.values.capOn) && <WizardText step={p} name="maxHours" type="number" label="Most hours in a row" required hint="For example 48." />}
      <WizardCheckbox step={p} name="vehicleOn" label="Warn about operating vehicles after long hours" />
      {on(p.values.vehicleOn) && (
        <WizardText step={p} name="vehicleHours" type="number" label="No driving after (hours in a row)" required
          hint="Shown as a warning on the trade; it never blocks it." />
      )}
    </div>
  );
}

function SameDay(p: StepProps<TradeRulesContext>) {
  return (
    <div className="space-y-4">
      <WizardCheckbox step={p} name="on" label="Limit same-day (unforeseen) trades" />
      {on(p.values.on) && (
        <>
          <WizardText step={p} name="withinHours" type="number" label="Counts as same-day when the shift starts within (hours)" required hint="For example 24." />
          <div className="grid gap-3 sm:grid-cols-2">
            <WizardText step={p} name="max" type="number" label="Same-day trades allowed per member" required />
            <WizardText step={p} name="months" type="number" label="In any rolling period of (months)" required />
          </div>
          <WizardCheckbox step={p} name="notify" label="Notify the duty officer"
            hint="Officers who can edit the roster at that shift's station are told as soon as the trade is requested." />
        </>
      )}
    </div>
  );
}

function Schedule(p: StepProps<TradeRulesContext>) {
  return <WizardCheckbox step={p} name="regularOnly" label="Only shifts on the normal schedule can be traded"
    hint="Overtime, holdover, callback and other extra shifts cannot be traded." />;
}

function NoShow(p: StepProps<TradeRulesContext>) {
  return (
    <div className="space-y-4">
      <WizardSelect step={p} name="bankId" label="Charge the missed hours to" placeholder="No leave bank (record only)"
        options={p.context.banks} hint="The hours are taken from this bank, unpaid." />
      {str(p.values.bankId) !== '' && (
        <WizardSelect step={p} name="charge" label="Whose bank is charged" options={[
          { value: 'absent_for', label: `The ${p.context.terms.member.toLowerCase()} who traded the shift away` },
          { value: 'no_show', label: `The ${p.context.terms.member.toLowerCase()} who did not show` },
        ]} />
      )}
      <WizardCheckbox step={p} name="barOn" label="Bar repeat no-shows from trading" />
      {on(p.values.barOn) && (
        <div className="grid gap-3 sm:grid-cols-3">
          <WizardText step={p} name="barCount" type="number" label="No-shows" required />
          <WizardText step={p} name="windowMonths" type="number" label="Within (months)" required />
          <WizardText step={p} name="barMonths" type="number" label="Bar lasts (months)" required />
        </div>
      )}
    </div>
  );
}

function Overtime(p: StepProps<TradeRulesContext>) {
  return <WizardCheckbox step={p} name="countsTowardOvertime" label="Trade hours count toward overtime"
    hint="The pay rules read this setting. Leave it off when hours worked on a trade are not overtime hours." />;
}

/** Draft rules from the answers so far, or the message of the first invalid step. */
function draftRules(data: WizardData): { rules: unknown; error: string | null } {
  try {
    return { rules: tradeRulesFromWizard(data as Partial<Record<keyof TradeRulesWizardData, unknown>>), error: null };
  } catch {
    return { rules: null, error: 'Some rules are incomplete. Go back and fix the highlighted step first.' };
  }
}

function Preview(p: StepProps<TradeRulesContext>) {
  const [result, setResult] = useState<(TradePreview & { error?: string; fieldErrors?: Record<string, string> }) | null>(null);
  const [busy, setBusy] = useState(false);
  const input = { memberA: str(p.values.memberA), memberB: str(p.values.memberB), dateA: str(p.values.dateA), dateB: str(p.values.dateB) };
  const draft = draftRules(p.data);
  const key = JSON.stringify([input, draft.rules]);
  const ready = input.memberA && input.memberB && input.dateA && input.dateB;

  useEffect(() => {
    if (!ready || draft.error) return;
    let live = true;
    const timer = setTimeout(async () => {
      setBusy(true);
      const r = await previewTradeRules(draft.rules, input);
      if (live) { setResult(r); setBusy(false); }
    }, 400);
    return () => { live = false; clearTimeout(timer); };
    // `key` captures the inputs and the draft rules, so the preview re-runs only when they change.
  }, [key, ready]);

  const m = p.context.terms.member;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">Try the rules on real shifts. Nothing is saved or requested.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <WizardSelect step={p} name="memberA" label={`${m} A (gives a shift away)`} placeholder="Choose" options={p.context.members} />
        <WizardText step={p} name="dateA" type="date" label={`Date of ${m.toLowerCase()} A's shift`} />
        <WizardSelect step={p} name="memberB" label={`${m} B (works it)`} placeholder="Choose" options={p.context.members} />
        <WizardText step={p} name="dateB" type="date" label={`Date ${m.toLowerCase()} A pays it back (B's shift)`} />
      </div>
      <div aria-live="polite" className="space-y-2 rounded-md border border-line p-3">
        {draft.error && <p className="text-sm text-danger">{draft.error}</p>}
        {!draft.error && !ready && <p className="text-sm text-muted">Choose both {p.context.terms.members.toLowerCase()} and both dates to see the answer.</p>}
        {!draft.error && ready && busy && <p className="text-sm text-muted">Checking…</p>}
        {!draft.error && ready && !busy && result && (
          <>
            {result.error && <p className="text-sm text-danger">{result.error}</p>}
            {result.fieldErrors && <p className="text-sm text-danger">{Object.values(result.fieldErrors).join(' ')}</p>}
            {result.problem && <p className="text-sm">{result.problem}</p>}
            {!result.error && !result.fieldErrors && !result.problem && (
              <>
                <p className="font-semibold">{result.allowed ? 'Allowed under these rules.' : 'Not allowed under these rules.'}</p>
                {result.lines.length === 0 ? (
                  <p className="text-sm">No rule applies to this trade.</p>
                ) : (
                  <ul className="space-y-1 text-sm">
                    {result.lines.map((l, i) => (
                      <li key={i}>
                        <span className={l.ok ? 'font-medium' : l.severity === 'block' ? 'font-medium text-danger' : 'font-medium'}>
                          {l.ok ? 'OK' : l.severity === 'block' ? 'Blocks' : 'Warning'}:
                        </span>{' '}
                        {l.message}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const bankName = (ctx: TradeRulesContext, id: string) => ctx.banks.find((b) => b.value === id)?.label ?? 'Unknown bank';

export const tradeRulesWizard: WizardDefinition<TradeRulesContext> = {
  key: 'trade-rules',
  title: 'Trade rules',
  description: 'Set the rules a shift trade must meet, one at a time. Every rule is optional.',
  steps: [
    {
      key: 'eligibility', title: 'Who may trade', description: 'A minimum leave balance before a member may trade.',
      help: 'Some contracts require members to keep a cushion of sick or personal leave before trading. Both members in a trade are checked when it is requested and again when it is accepted.',
      schema: tradeEligibilityStepSchema, defaults: (c) => c.initial.eligibility, Component: Eligibility,
      summary: (v, _d, c) => on(v.on)
        ? [{ label: 'Eligibility', value: `At least ${str(v.minHours)} h in ${((v.bankIds as string[]) ?? []).map((id) => bankName(c, id)).join(' + ')}` }]
        : off('Eligibility'),
    },
    {
      key: 'payback', title: 'Paying a trade back', description: 'How far apart the two shifts of a trade may be.',
      help: 'A trade is a swap: member A gives a shift to member B and works one of B\'s shifts in return. The payback window is the most days allowed between the two.',
      schema: tradePaybackStepSchema, defaults: (c) => c.initial.payback, Component: Payback,
      summary: (v) => (on(v.on) ? [{ label: 'Payback window', value: `${str(v.maxDays)} days` }] : off('Payback window')),
    },
    {
      key: 'hours', title: 'Hours in a row', description: 'Fatigue limits that include the traded shift.',
      help: 'Shifts that touch end to start count as one stretch. The vehicle warning is shown on the trade but never blocks it.',
      schema: tradeHoursStepSchema, defaults: (c) => c.initial.hours, Component: Hours,
      summary: (v) => [
        { label: 'Most hours in a row', value: on(v.capOn) ? `${str(v.maxHours)} h` : 'Off' },
        { label: 'Vehicle warning', value: on(v.vehicleOn) ? `After ${str(v.vehicleHours)} h` : 'Off' },
      ],
    },
    {
      key: 'same_day', title: 'Same-day trades', description: 'Trades made at short notice.',
      help: 'A trade is same-day for a member when the shift they give away starts within the hours you set. Withdrawn, declined and denied trades do not count toward the limit.',
      schema: tradeSameDayStepSchema, defaults: (c) => c.initial.same_day, Component: SameDay,
      summary: (v) => on(v.on)
        ? [{ label: 'Same-day trades', value: `Within ${str(v.withinHours)} h: at most ${str(v.max)} per ${str(v.months)} months${on(v.notify) ? ', duty officer notified' : ''}` }]
        : off('Same-day trades'),
    },
    {
      key: 'schedule', title: 'Which shifts', description: 'Whether only the normal schedule can be traded.',
      schema: tradeScheduleStepSchema, defaults: (c) => c.initial.schedule, Component: Schedule,
      summary: (v) => [{ label: 'Normal schedule only', value: on(v.regularOnly) ? 'Yes' : 'No' }],
    },
    {
      key: 'no_show', title: 'No-shows', description: 'What happens when the member covering a trade does not show.',
      help: 'An officer records a no-show on the Trades page after the shift starts. The charge can be voided with a reason, which gives the hours back.',
      schema: tradeNoShowStepSchema, defaults: (c) => c.initial.no_show, Component: NoShow,
      summary: (v, _d, c) => [
        { label: 'No-show charge', value: str(v.bankId) ? `${bankName(c, str(v.bankId))}, unpaid (${v.charge === 'no_show' ? 'the no-show' : 'the member who traded away'})` : 'None' },
        { label: 'No-show bar', value: on(v.barOn) ? `${str(v.barCount)} within ${str(v.windowMonths)} months bars for ${str(v.barMonths)} months` : 'Off' },
      ],
    },
    {
      key: 'overtime', title: 'Overtime', description: 'Whether trade hours count toward overtime.',
      schema: tradeOvertimeStepSchema, defaults: (c) => c.initial.overtime, Component: Overtime,
      summary: (v) => [{ label: 'Trade hours count toward overtime', value: on(v.countsTowardOvertime) ? 'Yes' : 'No' }],
    },
    {
      key: 'preview', title: 'Try it', description: `Would a trade be allowed? See the answer and the reasons.`,
      help: 'The preview uses the rules as you have set them in this wizard, not the saved ones, and the real roster, leave balances and trade history.',
      defaults: () => ({ memberA: '', memberB: '', dateA: '', dateB: '' }), Component: Preview,
    },
  ],
  review: {
    title: 'Review and save',
    description: 'Nothing changes until you press Save trade rules. The rules then apply to every trade requested or accepted from now on.',
    submitLabel: 'Save trade rules',
  },
  commit: async (data) => {
    const draft = draftRules(data);
    if (draft.error) return { ok: false, message: draft.error };
    return saveTradeRules(IDLE, toFormData({ rules: JSON.stringify(draft.rules) }));
  },
  Done: function Done({ result }) {
    return (
      <div className="space-y-3">
        <p role="status" className="font-medium">{result.message}</p>
        <Link className="inline-flex min-h-11 items-center underline" href="/admin/scheduling/trades">Back to Trades</Link>
      </div>
    );
  },
};

export function TradeRulesWizard({ context, saved }: { context: TradeRulesContext; saved: SavedProgress }) {
  return <Wizard definition={tradeRulesWizard} context={context} saved={saved} exitHref="/admin/scheduling/trades" />;
}
