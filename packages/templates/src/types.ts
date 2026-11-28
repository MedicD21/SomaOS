import type { Permission } from '@soma/auth';
import type { ShiftPattern, StaffingRules, Validity } from '@soma/schedule-engine';
import type { InventoryTemplate } from './inventory';
import type { LeaveTemplate } from './leave';
import type { PayTemplate } from './pay';
import type { DocumentsTemplate } from './documents';
import type { TrainingTemplate } from './training';

export type DepartmentTemplate = {
  key: string;
  label: string;
  orgUnitTypes: { key: string; label: string; sort: number }[];
  ranks: { key: string; label: string; sort: number }[];
  shifts: { key: string; label: string; color: string }[];
  roles: { key: string; label: string; permissions: Permission[] }[];
  enabledModules: string[];
  credentialTypes: { key: string; label: string; validity: Validity; warnDays: number[] }[];
  /** Platoon keys in the payload are the template's shift keys. */
  schedulePattern: { key: string; payload: ShiftPattern } | null;
  /**
   * More patterns for units that start at another time (e.g. command units at 07:30), each seeded as a
   * DRAFT under its own key. Optional; departments with one pattern leave it out.
   */
  additionalPatterns?: { key: string; label: string; payload: ShiftPattern }[];
  /** Schedule groups (units sharing a pattern); `patternKey` names schedulePattern's or an additional pattern's key. */
  scheduleGroups?: { key: string; label: string; patternKey: string; sort: number }[];
  /** Seeded as a DRAFT `staffing.rules` version; nothing is checked until an administrator approves it. */
  staffingRules: StaffingRules | null;
  inventory: InventoryTemplate;
  leave: LeaveTemplate;
  pay: PayTemplate;
  documents: DocumentsTemplate;
  training: TrainingTemplate;
};
