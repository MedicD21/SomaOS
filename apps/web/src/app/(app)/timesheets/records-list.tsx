import type { SheetDecision, SheetLine, SheetRecord } from '@/server/timesheets';
import { fmtDay, fmtHours, fmtLocal } from '@/server/timesheets';

const KIND: Record<SheetRecord['kind'], string> = { shift: 'Shift', leave: 'Time off', time_entry: 'Recorded time' };

/** One line of detail for a record: start and stop, unit and position. */
export function recordDetail(r: SheetRecord, tz: string): string {
  const parts = [
    r.startsAt && r.endsAt ? `${fmtLocal(r.startsAt, tz)} to ${fmtLocal(r.endsAt, tz)}` : null,
    r.unit,
    r.position,
  ].filter(Boolean);
  return parts.join(' · ');
}

export const recordWhat = (r: SheetRecord) => r.codeLabel;
export const recordCategory = (r: SheetRecord) => `${KIND[r.kind]} · ${r.category === 'worked' ? 'Time worked' : 'Time off'}`;

/**
 * Records as signed, with the member's answer for each and any corrections made by approvers. Server component.
 */
export function RecordsList({ records, lines, decisions, tz, label }: {
  records: SheetRecord[];
  lines: SheetLine[];
  decisions: SheetDecision[];
  tz: string;
  label: string;
}) {
  const byKey = new Map(lines.map((l) => [l.key, l]));
  const corrections = decisions.flatMap((d) => d.corrections.map((c) => ({ ...c, step: d.stepLabel, by: d.by })));
  if (records.length === 0) return <p>No time records in this pay period.</p>;
  return (
    <ul aria-label={label} className="space-y-2">
      {records.map((r) => {
        const l = byKey.get(r.key);
        const fixes = corrections.filter((c) => c.key === r.key);
        return (
          <li key={r.key} className="rounded-md border border-line p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-medium">{fmtDay(r.workDate)} · {recordWhat(r)}</span>
              <span>{fmtHours(r.hours)}</span>
            </div>
            <p className="text-sm text-muted">{recordCategory(r)}{recordDetail(r, tz) ? ` · ${recordDetail(r, tz)}` : ''}</p>
            {l && (l.verified
              ? <p className="text-sm">Verified by the member</p>
              : <p className="text-sm font-medium">Member says {fmtHours(Number(l.hours))}: {l.note}</p>)}
            {fixes.map((f, i) => (
              <p key={i} className="text-sm font-medium">Corrected to {fmtHours(f.hours)} at {f.step}{f.by ? ` by ${f.by}` : ''}: {f.note}</p>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

/** The approval history of one submission. */
export function DecisionList({ decisions }: { decisions: SheetDecision[] }) {
  if (decisions.length === 0) return null;
  const verb = { approve: 'Approved', return: 'Returned', correct: 'Approved with corrections' } as const;
  return (
    <ul aria-label="Approvals" className="space-y-1 text-sm">
      {decisions.map((d, i) => (
        <li key={i}>
          <span className="font-medium">{d.stepLabel}:</span> {verb[d.action]}{d.by ? ` by ${d.by}` : ''} on {fmtDay(d.at.slice(0, 10))}
          {d.comment ? ` — ${d.comment}` : ''}
        </li>
      ))}
    </ul>
  );
}
