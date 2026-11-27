import { localDateOf, type ShiftPattern, type Validity } from '@soma/schedule-engine';
import { timezoneOptions } from '@soma/validators';
import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext, t, withCtxDb } from '@/server/context';
import { listPatternVersions } from '@/server/scheduling/patterns';
import { loadWizardProgress } from '@/server/wizard-progress';
import { DepartmentSetupWizard, type DepartmentSetupContext } from './department-setup-wizard';

function describeValidity(v: Validity): string {
  if (v.kind === 'none') return 'never expires';
  if (v.kind === 'months') return `${v.months} months`;
  return `every ${v.years} year${v.years === 1 ? '' : 's'} on ${v.month}/${v.day}`;
}

/** A sensible starting pattern: one day on per platoon, platoons a day apart (3 platoons = 24 on / 48 off). */
function starterPattern(shiftKeys: string[], today: string): ShiftPattern {
  const n = Math.max(shiftKeys.length, 1);
  return {
    cycle: Array.from({ length: n }, (_, i) => (i === 0 ? 'on' : 'off')),
    shiftStart: '07:00',
    shiftHours: 24,
    anchorDate: today,
    platoons: Object.fromEntries(shiftKeys.map((k, i) => [k, i])),
  };
}

/**
 * Guided department setup. Each step embeds the existing admin form for that section, so it saves
 * through the same server actions; the lists here are re-read after every save.
 */
export default async function DepartmentSetupPage() {
  const ctx = await getRequestContext();
  const d = check(ctx, 'admin.tenant.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const can = { org: check(ctx, 'admin.org.manage').allowed, scheduling: check(ctx, 'scheduling.config.manage').allowed };
  const scheduling = can.scheduling && ctx.tenant.enabledModules.includes('scheduling');
  const today = localDateOf(new Date(), ctx.tenant.timezone);

  const data = await withCtxDb(ctx, async (tx) => ({
    types: [...(await tx<{ id: string; label: string }[]>`select id, label from org_unit_types order by sort, label`)],
    units: [...(await tx<{ id: string; name: string; type: string; parent: string | null }[]>`
      select u.id, u.name, t.label as type, p.name as parent
      from org_units u join org_unit_types t on t.id = u.type_id left join org_units p on p.id = u.parent_id
      where u.status = 'active' order by u.path`)],
    ranks: [...(await tx<{ id: string; key: string; label: string; sort: number }[]>`select id, key, label, sort from ranks order by sort`)],
    shifts: [...(await tx<{ id: string; key: string; label: string; color: string | null }[]>`select id, key, label, color from shifts order by sort, label`)],
    versions: scheduling ? await listPatternVersions(tx) : [],
    credentialTypes: scheduling
      ? [...(await tx<{ id: string; label: string; validity: Validity }[]>`select id, label, validity from credential_types where status = 'active' order by label`)]
      : [],
    seats: scheduling
      ? [...(await tx<{ id: string; label: string; unit: string }[]>`
          select s.id, s.label, ou.name as unit from seats s join org_units ou on ou.id = s.org_unit_id
          where s.status = 'active' order by ou.path, s.sort, s.label limit 500`)]
      : [],
  }));

  const draft = data.versions.find((v) => v.status === 'draft');
  const approved = data.versions.some((v) => v.status === 'approved');
  const base = draft ?? data.versions.find((v) => v.status === 'approved');
  const context: DepartmentSetupContext = {
    tenant: { name: ctx.tenant.name, timezone: ctx.tenant.timezone, terminology: ctx.tenant.terminology, enabledModules: ctx.tenant.enabledModules },
    timezones: timezoneOptions(),
    can,
    org: { types: data.types, units: data.units },
    ranks: data.ranks,
    shifts: data.shifts,
    pattern: { approved, draftVersion: draft?.version ?? null, initial: base?.payload ?? starterPattern(data.shifts.map((s) => s.key), today) },
    credentialTypes: data.credentialTypes.map((c) => ({ id: c.id, label: c.label, validity: describeValidity(c.validity) })),
    seats: data.seats,
    ranksForSeats: data.ranks.map((r) => ({ id: r.id, label: r.label })),
    terms: { shift: t(ctx, 'shift', 'Shift'), shifts: t(ctx, 'shifts', 'Shifts'), station: t(ctx, 'station', 'Station'), stations: t(ctx, 'stations', 'Stations') },
  };
  const saved = await loadWizardProgress(ctx, 'department-setup');
  return <DepartmentSetupWizard context={context} saved={saved} />;
}
