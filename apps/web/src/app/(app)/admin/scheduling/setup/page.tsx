import { localDateOf, type ShiftPattern } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { check, getRequestContext, t, withCtxDb } from '@/server/context';
import { listPatternVersions } from '@/server/scheduling/patterns';
import { listStaffingVersions } from '@/server/scheduling/staffing';
import { describeSplit, loadPatternKeys, loadScheduleGroups, loadScheduleSettings, loadStructureLists } from '@/server/scheduling/structure';
import { loadWizardProgress } from '@/server/wizard-progress';
import { SchedulingSetupWizard, type SchedulingSetupContext } from './scheduling-setup-wizard';

/** One day on per platoon, platoons a day apart (3 platoons = 24 on / 48 off), from 07:00. */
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
 * Guided scheduling setup: operational day and claim limits → shift patterns → schedules (units
 * sharing a pattern) → seats and splits → staffing rules → review. Steps embed the plain pages'
 * forms, so they save through the same server actions; lists are re-read after every save.
 */
export default async function SchedulingSetupPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('scheduling')) return <Forbidden reason="Scheduling is not enabled for this department." />;
  const d = check(ctx, 'scheduling.config.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  const today = localDateOf(new Date(), ctx.tenant.timezone);

  const data = await withCtxDb(ctx, async (tx) => {
    const keys = await loadPatternKeys(tx);
    const versions: { key: string; versions: Awaited<ReturnType<typeof listPatternVersions>> }[] = [];
    for (const k of keys) versions.push({ key: k.key, versions: await listPatternVersions(tx, k.key) });
    return {
      settings: await loadScheduleSettings(tx),
      keys,
      versions,
      groups: await loadScheduleGroups(tx),
      lists: await loadStructureLists(tx),
      shifts: [...(await tx<{ key: string; label: string }[]>`select key, label from shifts order by sort, label`)],
      ranks: [...(await tx<{ id: string; label: string }[]>`select id, label from ranks order by sort`)],
      types: [...(await tx<{ id: string; label: string }[]>`select id, label from credential_types where status = 'active' order by label`)],
      staffing: await listStaffingVersions(tx),
    };
  });

  const starter = starterPattern(data.shifts.map((s) => s.key), today);
  const context: SchedulingSetupContext = {
    settings: data.settings,
    patterns: data.keys.map((k) => {
      const vs = data.versions.find((v) => v.key === k.key)?.versions ?? [];
      const base = vs.find((v) => v.status === 'draft') ?? vs.find((v) => v.status === 'approved');
      return { key: k.key, approved: k.approved, draftVersion: k.draftVersion, shiftStart: k.shiftStart, initial: base?.payload ?? starter };
    }),
    starterPattern: starter,
    shifts: data.shifts,
    groups: data.groups,
    units: data.lists.units,
    seats: data.lists.seats.map((s) => ({
      id: s.id, label: s.label, unit: s.unit, splits: s.splits, shiftStart: s.shiftStart,
      splitText: s.splits.map((x) => `${x.label} (${describeSplit(x, s.shiftStart, s.shiftHours)})`),
    })),
    seatOptions: { units: data.lists.units.map((u) => ({ id: u.id, label: u.name })), ranks: data.ranks, types: data.types },
    staffing: {
      approved: data.staffing.some((v) => v.status === 'approved'),
      draftVersion: data.staffing.find((v) => v.status === 'draft')?.version ?? null,
    },
    terms: { shift: t(ctx, 'shift', 'Shift') },
  };
  const saved = await loadWizardProgress(ctx, 'scheduling-setup');
  return <SchedulingSetupWizard context={context} saved={saved} />;
}
