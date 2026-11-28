import 'server-only';
import { ceRulesComplete, type CeRules, type TrainingWindow } from '@soma/schedule-engine';
import type { Tx } from '@/server/db';
import { loadCeConfig } from './ce';
import { loadCatalog } from './load';

type Opt = { id: string; label: string };
type KeyOpt = { key: string; label: string };

export type ProfileSummary = {
  id: string; key: string; label: string; version: number; status: 'draft' | 'approved' | 'archived'; isExample: boolean;
  credentialTypeId: string; credentialLabel: string; complete: boolean; effectiveFrom: string | null; effectiveTo: string | null;
  sourceRef: string | null; notes: string | null; rules: CeRules;
};

/** Everything the training overview and the training setup wizard show; serialisable for client components. */
export type TrainingSetupContext = {
  today: string;
  categories: (Opt & { externalCode: string | null; archived: boolean })[];
  courses: { id: string; label: string; categoryLabel: string; defaultHours: number; credentialLabel: string | null; minHoursPct: number; archived: boolean }[];
  requirements: { id: string; label: string; categoryLabel: string; requiredHours: number; window: TrainingWindow; who: string; effectiveFrom: string; effectiveTo: string | null; archived: boolean }[];
  buckets: { id: string; key: string; label: string; kind: 'component' | 'topic'; archived: boolean }[];
  components: KeyOpt[];
  topics: KeyOpt[];
  profiles: ProfileSummary[];
  /** One entry per profile key (newest version first), for pick lists. */
  profileKeys: KeyOpt[];
  courseCredits: { courseId: string; courseLabel: string; courseNumber: string; deliveryFormat: string; lines: { profileKey: string; component: string; topic: string; hours: string }[] }[];
  activeCategories: Opt[];
  credentialTypes: Opt[];
  ranks: Opt[];
  roles: Opt[];
};

export async function loadTrainingSetup(tx: Tx, today: string): Promise<TrainingSetupContext> {
  const cat = await loadCatalog(tx);
  const ce = await loadCeConfig(tx);
  const activeBuckets = ce.buckets.filter((b) => !b.archived);
  const profiles: ProfileSummary[] = ce.profiles.map((p) => ({
    id: p.id, key: p.key, label: p.label, version: p.version, status: p.status, isExample: p.isExample,
    credentialTypeId: p.credentialTypeId, credentialLabel: p.credentialLabel, complete: ceRulesComplete(p.rules),
    effectiveFrom: p.effectiveFrom, effectiveTo: p.effectiveTo, sourceRef: p.sourceRef, notes: p.notes, rules: p.rules,
  }));
  const seen = new Set<string>();
  const profileKeys: KeyOpt[] = [];
  for (const p of profiles) {
    if (p.status === 'archived' || seen.has(p.key)) continue;
    seen.add(p.key);
    profileKeys.push({ key: p.key, label: p.label });
  }
  return {
    today,
    categories: cat.categories.map((c) => ({ id: c.id, label: c.label, externalCode: c.externalCode, archived: c.archived })),
    courses: cat.courses.map((c) => ({ id: c.id, label: c.label, categoryLabel: c.categoryLabel, defaultHours: c.defaultHours, credentialLabel: c.credentialLabel, minHoursPct: c.minHoursPct, archived: c.archived })),
    requirements: cat.requirements.map((r) => ({
      id: r.id, label: r.label, categoryLabel: r.categoryLabel, requiredHours: r.requiredHours, window: r.window,
      who: `${r.rankLabel ?? 'Everyone'}${r.roleLabel ? ` · ${r.roleLabel}` : ''}`, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, archived: r.archived,
    })),
    buckets: ce.buckets.map((b) => ({ id: b.id, key: b.key, label: b.label, kind: b.kind, archived: b.archived })),
    components: activeBuckets.filter((b) => b.kind === 'component').map((b) => ({ key: b.key, label: b.label })),
    topics: activeBuckets.filter((b) => b.kind === 'topic').map((b) => ({ key: b.key, label: b.label })),
    profiles,
    profileKeys,
    courseCredits: ce.courseCredits.filter((c) => !c.archived).map((c) => ({
      courseId: c.courseId, courseLabel: c.courseLabel, courseNumber: c.courseNumber ?? '', deliveryFormat: c.deliveryFormat ?? '',
      lines: c.lines.map((l) => ({ profileKey: l.profileKey ?? '', component: l.component, topic: l.topic ?? '', hours: l.hours === null ? '' : String(l.hours) })),
    })),
    activeCategories: cat.categories.filter((c) => !c.archived).map((c) => ({ id: c.id, label: c.label })),
    credentialTypes: cat.credentialTypes,
    ranks: cat.ranks,
    roles: cat.roles,
  };
}

/** Rules as the profile editor holds them (strings in inputs; blank = unverified). */
export function profileEditorInitial(p: ProfileSummary) {
  const s = (n: number | null) => (n === null ? '' : String(n));
  return {
    key: p.key, label: p.label, credentialTypeId: p.credentialTypeId, notes: p.notes ?? '',
    totalHours: s(p.rules.totalHours),
    components: p.rules.components.map((c) => ({ key: c.key, hours: s(c.hours), topics: (c.topics ?? []).map((t) => ({ key: t.key, hours: s(t.hours) })) })),
    caps: (p.rules.caps ?? []).map((c) => ({ format: c.format, maxHours: s(c.maxHours) })),
    overflow: p.rules.overflow ?? '',
  };
}

export function windowText(w: TrainingWindow): string {
  if (w.kind === 'calendar_year') return 'each calendar year';
  if (w.kind === 'rolling_months') return `any ${w.months} months`;
  return `cycle ending ${w.month}/${w.day} every ${w.years} year${w.years === 1 ? '' : 's'}`;
}
