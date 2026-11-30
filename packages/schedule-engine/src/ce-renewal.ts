import type { Explain } from './explain';
import { daysBetween, type IsoDate } from './time';

/**
 * CE renewal tracking. Pure: the member renewal view, the audit sheet and its exports all call
 * `ceRenewalStatus`, so there is exactly one rule for "which class counted where".
 *
 * A renewal profile belongs to a credential type (for example a national registry paramedic, or a
 * state paramedic licence). Its window is the member's current credential: issued date to expiry
 * date, inclusive. Every figure in the rules is tenant data; nothing here names a registry or state.
 */

/** A bucket inside a component that has its own minimum (e.g. a topic area). */
export type CeTopicRule = { key: string; label: string; hours: number | null };

/** A component bucket (e.g. national / local / individual) with its own minimum and optional topics. */
export type CeComponentRule = { key: string; label: string; hours: number | null; topics?: CeTopicRule[] };

/** A per-format limit (e.g. at most N hours of self-paced online CE). null hours = no limit known yet. */
export type CeCapRule = { format: string; maxHours: number | null };

export type CeRules = {
  /** Total hours for the renewal. null = not yet known (unverified). */
  totalHours: number | null;
  components: CeComponentRule[];
  caps?: CeCapRule[];
  /** Component that receives hours earned beyond another component's minimum. */
  overflow?: string | null;
};

/** How a credit counts: hours into a component (and optionally one of its topics). null hours = all remaining hours. */
export type CeCreditMapping = { component: string; topic: string | null; hours: number | null };

export type CeCredit = {
  /** Stable id of the source row (attendance row or external credit). */
  id: string;
  kind: 'class' | 'external';
  date: IsoDate;
  title: string;
  /** Hours the member actually earned (attended hours, or accepted external hours). */
  hours: number;
  /** Delivery format code, free text (tenant data), used for caps. */
  format: string | null;
  /** Already resolved for this profile: the course's mapping, or an admin override. */
  mapping: CeCreditMapping[];
  /** True when an admin replaced the automatic mapping. */
  overridden?: boolean;
  /** An admin excluded this credit from this profile (the reason is shown). */
  excludedReason?: string | null;
};

export type CeAllocationLine = {
  creditId: string;
  component: string;
  topic: string | null;
  hours: number;
  /** mapping: the course or external credit said so; overflow: surplus moved from `from`; override: an admin decided. */
  via: 'mapping' | 'overflow' | 'override';
  from?: string;
};

export type CeNotCounted = { creditId: string; hours: number; reason: string };

export type CeTopicProgress = { key: string; label: string; required: number | null; earned: number; remaining: number; met: boolean };
export type CeComponentProgress = {
  key: string;
  label: string;
  required: number | null;
  /** Hours counted in this component after overflow. */
  earned: number;
  remaining: number;
  met: boolean;
  topics: CeTopicProgress[];
};

export type CeRenewalStatusKind = 'met' | 'on_track' | 'due_soon' | 'at_risk' | 'lapsed';

export type CeCreditResult = { credit: CeCredit; inWindow: boolean; counted: number; lines: CeAllocationLine[]; notCounted: CeNotCounted[] };

export type CeRenewalResult = {
  windowStart: IsoDate;
  windowEnd: IsoDate | null;
  /** Days from today to the window end (negative once past); null for a credential that never expires. */
  daysToExpiry: number | null;
  status: CeRenewalStatusKind;
  /** Some required figure in the profile is blank: progress is shown but cannot be relied on. */
  unverified: boolean;
  total: { required: number | null; earned: number; remaining: number; met: boolean };
  components: CeComponentProgress[];
  credits: CeCreditResult[];
  explain: Explain[];
};

export type CeRenewalInput = {
  rules: CeRules;
  window: { start: IsoDate; end: IsoDate | null };
  credits: CeCredit[];
  today: IsoDate;
  /** Due soon within this many days of the window end (default 90). */
  dueSoonDays?: number;
  /** Hours of matching classes the member is enrolled in before the window ends; enables at_risk. */
  plannedHours?: number | null;
  /** at_risk is only reported within this many days of the window end (default 180). */
  atRiskDays?: number;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const remainingOf = (required: number | null, earned: number) => (required === null ? 0 : r2(Math.max(0, required - earned)));

/** Is every figure in the rules filled in? Blank figures mean the profile is still unverified. */
export function ceRulesComplete(rules: CeRules): boolean {
  if (rules.totalHours === null) return false;
  for (const c of rules.components) {
    if (c.hours === null) return false;
    for (const t of c.topics ?? []) if (t.hours === null) return false;
  }
  for (const cap of rules.caps ?? []) if (cap.maxHours === null) return false;
  return true;
}

/** Problems that make a rule set unusable (shown in the profile editor; approval is refused while any remain). */
export function ceRulesProblems(rules: CeRules): string[] {
  const out: string[] = [];
  const keys = new Set<string>();
  for (const c of rules.components) {
    if (keys.has(c.key)) out.push(`Component ${c.label} is listed twice`);
    keys.add(c.key);
    const topicKeys = new Set<string>();
    let topicSum = 0;
    for (const t of c.topics ?? []) {
      if (topicKeys.has(t.key)) out.push(`Topic ${t.label} is listed twice in ${c.label}`);
      topicKeys.add(t.key);
      topicSum += t.hours ?? 0;
    }
    if (c.hours !== null && topicSum > c.hours) out.push(`${c.label}: topic minimums add up to more than the component's ${c.hours} h`);
  }
  if (rules.overflow && !keys.has(rules.overflow)) out.push('The overflow component is not one of the components');
  const sum = rules.components.reduce((s, c) => s + (c.hours ?? 0), 0);
  if (rules.totalHours !== null && sum > rules.totalHours) out.push(`Components add up to ${r2(sum)} h, more than the ${rules.totalHours} h total`);
  return out;
}

/**
 * Allocate a member's credits to one renewal profile and report progress.
 *
 * Rules, in order:
 * 1. Only credits dated inside the window (inclusive) count. A renewal (a new credential row) starts a fresh window.
 * 2. Credits are taken oldest first (then by id), so the result never depends on load order.
 * 3. An excluded credit counts nowhere. A format cap stops counting that format's hours once the cap is used.
 * 4. Each mapping line takes its hours (or everything left when hours is blank), never more than the hours earned:
 *    every hour is used at most once per profile, but the same class counts in every profile it maps to.
 * 5. A component the profile does not have goes to the overflow component, if any; otherwise it does not count.
 *    A topic the component does not list counts for the component only.
 * 6. Hours beyond a component's minimum move to the overflow component, newest untopiced hours first.
 */
export function ceRenewalStatus(input: CeRenewalInput): CeRenewalResult {
  const { rules, window, today } = input;
  const dueSoonDays = input.dueSoonDays ?? 90;
  const atRiskDays = input.atRiskDays ?? 180;
  const explain: Explain[] = [];
  const comp = new Map(rules.components.map((c) => [c.key, c]));
  const overflow = rules.overflow && comp.has(rules.overflow) ? rules.overflow : null;
  const capLeft = new Map<string, number>();
  for (const cap of rules.caps ?? []) if (cap.maxHours !== null) capLeft.set(cap.format, cap.maxHours);

  const inWindow = (d: IsoDate) => d >= window.start && (window.end === null || d <= window.end);
  const ordered = [...input.credits].sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date < b.date ? -1 : 1));

  const results: CeCreditResult[] = [];
  const lines: CeAllocationLine[] = [];

  for (const credit of ordered) {
    const res: CeCreditResult = { credit, inWindow: inWindow(credit.date), counted: 0, lines: [], notCounted: [] };
    results.push(res);
    if (credit.hours <= 0) continue;
    if (!res.inWindow) {
      res.notCounted.push({ creditId: credit.id, hours: credit.hours, reason: `Outside this renewal window (${window.start} to ${window.end ?? 'no expiry'})` });
      continue;
    }
    if (credit.excludedReason) {
      res.notCounted.push({ creditId: credit.id, hours: credit.hours, reason: `Excluded by an administrator: ${credit.excludedReason}` });
      continue;
    }
    let usable = credit.hours;
    if (credit.format && capLeft.has(credit.format)) {
      const left = capLeft.get(credit.format)!;
      const take = Math.min(usable, left);
      if (take < usable) res.notCounted.push({ creditId: credit.id, hours: r2(usable - take), reason: `Over the ${credit.format} limit for this profile` });
      capLeft.set(credit.format, r2(left - take));
      usable = take;
    }
    if (credit.mapping.length === 0) {
      if (usable > 0) res.notCounted.push({ creditId: credit.id, hours: r2(usable), reason: 'This class carries no CE credit for this profile' });
      continue;
    }
    const via: CeAllocationLine['via'] = credit.overridden ? 'override' : 'mapping';
    for (const m of credit.mapping) {
      if (usable <= 0) break;
      const h = r2(Math.min(m.hours ?? usable, usable));
      if (h <= 0) continue;
      usable = r2(usable - h);
      const target = comp.get(m.component);
      if (target) {
        const topic = m.topic && (target.topics ?? []).some((t) => t.key === m.topic) ? m.topic : null;
        res.lines.push({ creditId: credit.id, component: target.key, topic, hours: h, via });
      } else if (overflow) {
        res.lines.push({ creditId: credit.id, component: overflow, topic: null, hours: h, via: 'overflow', from: m.component });
      } else {
        res.notCounted.push({ creditId: credit.id, hours: h, reason: `Component "${m.component}" is not part of this profile` });
      }
    }
    if (usable > 0) res.notCounted.push({ creditId: credit.id, hours: r2(usable), reason: 'Only part of this class carries CE credit' });
    lines.push(...res.lines);
  }

  // Overflow: surplus beyond each component's minimum moves to the overflow component, newest untopiced hours first.
  if (overflow) {
    for (const c of rules.components) {
      if (c.key === overflow || c.hours === null) continue;
      const own = lines.filter((l) => l.component === c.key);
      let surplus = r2(own.reduce((s, l) => s + l.hours, 0) - c.hours);
      if (surplus <= 0) continue;
      explain.push({ rule: 'ce.overflow', message: `${r2(surplus)} h beyond the ${c.label} minimum count toward ${comp.get(overflow)!.label}`, data: { from: c.key, to: overflow, hours: r2(surplus) } });
      const order = [...own].reverse().sort((a, b) => Number(a.topic !== null) - Number(b.topic !== null));
      for (const l of order) {
        if (surplus <= 0) break;
        const move = r2(Math.min(l.hours, surplus));
        surplus = r2(surplus - move);
        l.hours = r2(l.hours - move);
        const res = results.find((x) => x.credit.id === l.creditId)!;
        const moved: CeAllocationLine = { creditId: l.creditId, component: overflow, topic: null, hours: move, via: 'overflow', from: c.key };
        res.lines.push(moved);
        lines.push(moved);
      }
    }
    for (const res of results) res.lines = res.lines.filter((l) => l.hours > 0);
  }
  const live = lines.filter((l) => l.hours > 0);
  for (const res of results) res.counted = r2(res.lines.reduce((s, l) => s + l.hours, 0));

  const components: CeComponentProgress[] = rules.components.map((c) => {
    const earned = r2(live.filter((l) => l.component === c.key).reduce((s, l) => s + l.hours, 0));
    const topics = computeTopics(c, live);
    const met = (c.hours === null ? false : earned >= c.hours) && topics.every((t) => t.met);
    return { key: c.key, label: c.label, required: c.hours, earned, remaining: remainingOf(c.hours, earned), met, topics };
  });

  const totalEarned = r2(live.reduce((s, l) => s + l.hours, 0));
  const unverified = !ceRulesComplete(rules);
  const totalMet = rules.totalHours === null ? false : totalEarned >= rules.totalHours;
  // Figures that are blank cannot be checked; with any blank figure the renewal is never reported as met.
  const allMet = !unverified && totalMet && components.every((c) => c.met && c.topics.every((t) => t.met));
  const remaining = Math.max(
    remainingOf(rules.totalHours, totalEarned),
    r2(components.reduce((s, c) => s + c.remaining, 0)),
  );

  const daysToExpiry = window.end === null ? null : daysBetween(today, window.end);
  let status: CeRenewalStatusKind;
  if (allMet) status = 'met';
  else if (daysToExpiry !== null && daysToExpiry < 0) status = 'lapsed';
  else if (daysToExpiry !== null && input.plannedHours != null && daysToExpiry <= atRiskDays && remaining > input.plannedHours) status = 'at_risk';
  else if (daysToExpiry !== null && daysToExpiry <= dueSoonDays) status = 'due_soon';
  else status = 'on_track';

  if (unverified) explain.push({ rule: 'ce.unverified', message: 'Some required hours in this profile are blank, so progress cannot be confirmed' });
  explain.push({ rule: `ce.status.${status}`, message: statusMessage(status, remaining, daysToExpiry) });

  return {
    windowStart: window.start,
    windowEnd: window.end,
    daysToExpiry,
    status,
    unverified,
    total: { required: rules.totalHours, earned: totalEarned, remaining, met: totalMet },
    components,
    credits: results,
    explain,
  };
}

function computeTopics(c: CeComponentRule, live: CeAllocationLine[]): CeTopicProgress[] {
  return (c.topics ?? []).map((t) => {
    const te = r2(live.filter((l) => l.component === c.key && l.topic === t.key).reduce((s, l) => s + l.hours, 0));
    return { key: t.key, label: t.label, required: t.hours, earned: te, remaining: remainingOf(t.hours, te), met: t.hours === null ? false : te >= t.hours };
  });
}

function statusMessage(s: CeRenewalStatusKind, remaining: number, days: number | null): string {
  if (s === 'met') return 'All hours for this renewal are complete';
  if (s === 'lapsed') return `The credential expired ${-(days ?? 0)} days ago with ${remaining} h still needed`;
  if (s === 'at_risk') return `${remaining} h still needed and the classes you are booked on do not cover it`;
  if (s === 'due_soon') return `${remaining} h still needed, ${days} days left`;
  return `${remaining} h still needed`;
}

/** A stored version of a profile. */
export type CeProfileVersion = {
  id: string;
  version: number;
  status: 'draft' | 'approved' | 'archived';
  effectiveFrom: IsoDate | null;
  effectiveTo: IsoDate | null;
};

/**
 * Which version applies to a renewal that ends on `onDate`: the approved version in effect that day; else the latest
 * approved version that started before it; else the newest draft (shown as not approved).
 */
export function pickCeProfileVersion<T extends CeProfileVersion>(versions: T[], onDate: IsoDate): T | null {
  const approved = versions.filter((v) => v.status === 'approved' && v.effectiveFrom !== null).sort((a, b) => b.version - a.version);
  const inEffect = approved.find((v) => v.effectiveFrom! <= onDate && (v.effectiveTo === null || onDate <= v.effectiveTo));
  if (inEffect) return inEffect;
  const earlier = approved.find((v) => v.effectiveFrom! <= onDate);
  if (earlier) return earlier;
  if (approved.length) return approved[approved.length - 1]!;
  return versions.filter((v) => v.status === 'draft').sort((a, b) => b.version - a.version)[0] ?? null;
}
