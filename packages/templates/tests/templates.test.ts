import { describe, expect, it } from 'vitest';
import { isPermission } from '@soma/auth';
import { shiftPatternSchema } from '@soma/validators';
import { TEMPLATES } from '../src/index';

describe('department templates', () => {
  it('only reference permissions that exist in the catalog', () => {
    for (const t of Object.values(TEMPLATES)) {
      for (const role of t.roles) {
        for (const p of role.permissions) expect(isPermission(p), `${t.key}/${role.key}/${p}`).toBe(true);
      }
    }
  });

  it('every template has a dept_admin role holding admin.roles.manage', () => {
    for (const t of Object.values(TEMPLATES)) {
      const admin = t.roles.find((r) => r.key === 'dept_admin');
      expect(admin?.permissions).toContain('admin.roles.manage');
    }
  });

  it('career template ranks are ordered by seniority', () => {
    const ranks = TEMPLATES['career-3-platoon'].ranks;
    expect(ranks).toHaveLength(9);
    expect(ranks[0]).toMatchObject({ key: 'fire_chief', sort: 1 });
    expect(ranks.at(-1)).toMatchObject({ key: 'probationary_ff', sort: 9 });
  });
});

describe('scheduling templates', () => {
  it('career template carries six credential types and a valid default pattern', () => {
    const t = TEMPLATES['career-3-platoon'];
    expect(t.credentialTypes.map((c) => c.key).sort()).toEqual(['aemt', 'cpr', 'driver_operator', 'emr', 'emt', 'paramedic']);
    expect(t.schedulePattern?.key).toBe('default');
    expect(shiftPatternSchema.safeParse(t.schedulePattern?.payload).success).toBe(true);
    expect(Object.keys(t.schedulePattern!.payload.platoons).sort()).toEqual(t.shifts.map((s) => s.key).sort());
    expect(t.enabledModules).toContain('scheduling');
  });

  it('volunteer template has credential types but no pattern', () => {
    expect(TEMPLATES.volunteer.credentialTypes).toHaveLength(6);
    expect(TEMPLATES.volunteer.schedulePattern).toBeNull();
    expect(TEMPLATES.volunteer.enabledModules).toContain('scheduling');
  });

  it('scheduling permissions land on the right roles', () => {
    const roles = Object.fromEntries(TEMPLATES['career-3-platoon'].roles.map((r) => [r.key, r.permissions]));
    expect(roles.scheduler).toEqual(expect.arrayContaining(['scheduling.roster.view', 'scheduling.roster.edit', 'scheduling.config.manage', 'scheduling.qualification.override']));
    expect(roles.chief_officer).toEqual(expect.arrayContaining(['scheduling.roster.view', 'scheduling.roster.edit', 'scheduling.qualification.override']));
    expect(roles.payroll_hr).toEqual(expect.arrayContaining(['credentials.view', 'credentials.manage', 'scheduling.roster.view']));
    expect(roles.training_officer).toEqual(expect.arrayContaining(['credentials.view', 'credentials.manage']));
    expect(roles.member).toContain('scheduling.roster.view');
    expect(roles.member).toContain('scheduling.trade.request');
    expect(roles.company_officer).toContain('scheduling.trade.request');
    expect(roles.external).not.toContain('scheduling.trade.request');
    expect(roles.member).toContain('scheduling.openshift.claim');
    expect(roles.chief_officer).toContain('scheduling.openshift.claim');
    expect(roles.external).not.toContain('scheduling.openshift.claim');
    expect(roles.company_officer).not.toContain('scheduling.config.manage');
    for (const k of ['chief_officer', 'shift_commander', 'scheduler', 'dept_admin']) expect(roles[k]).toContain('scheduling.mandate.manage');
    for (const k of ['member', 'company_officer', 'external']) expect(roles[k]).not.toContain('scheduling.mandate.manage');
  });

  it('career template drafts ALS staffing rules from its own credential types', () => {
    const t = TEMPLATES['career-3-platoon'];
    const keys = new Set(t.credentialTypes.map((c) => c.key));
    const unitTypes = new Set(t.orgUnitTypes.map((u) => u.key));
    expect(t.staffingRules).not.toBeNull();
    for (const g of t.staffingRules!.groups) for (const k of g.credentialKeys) expect(keys.has(k)).toBe(true);
    for (const r of t.staffingRules!.unitRules) expect(unitTypes.has(r.unitTypeKey)).toBe(true);
    expect(TEMPLATES.volunteer.staffingRules).toBeNull();
  });

  it('inventory permissions land on the intended roles and the starter pack is complete', () => {
    const roles = Object.fromEntries(TEMPLATES['career-3-platoon'].roles.map((r) => [r.key, r.permissions]));
    for (const p of ['inventory.asset.view', 'inventory.check.perform', 'inventory.stock.view', 'inventory.stock.use']) expect(roles.member).toContain(p);
    for (const p of ['inventory.asset.manage', 'inventory.asset.event', 'inventory.check.manage', 'inventory.stock.manage']) expect(roles.member).not.toContain(p);
    expect(roles.company_officer).toContain('inventory.asset.event');
    expect(roles.company_officer).not.toContain('inventory.stock.manage');
    for (const k of ['logistics_officer', 'fleet_maintenance']) expect(roles[k]).toEqual(expect.arrayContaining(['inventory.asset.manage', 'inventory.stock.manage', 'inventory.check.manage']));
    expect(roles.auditor).toEqual(expect.arrayContaining(['inventory.asset.view', 'inventory.stock.view']));
    expect(roles.auditor).not.toContain('inventory.check.perform');
    expect(roles.external).toEqual([]);
    for (const t of [TEMPLATES['career-3-platoon'], TEMPLATES.volunteer]) {
      expect(t.enabledModules).toContain('inventory');
      expect(t.inventory.assetTypes.map((a) => a.key)).toEqual(expect.arrayContaining(['apparatus', 'cardiac_monitor', 'cot', 'ballistic_vest', 'turnout_gear', 'equipment']));
      expect(t.inventory.checklists.map((c) => c.key)).toEqual(['daily_truck_check', 'drug_inventory']);
      for (const c of t.inventory.checklists) {
        expect(new Set(c.items.map((i) => i.key)).size).toBe(c.items.length);
        expect(c.items.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('documents and forms starter pack', () => {
  it('has the standard folders (HR restricted) and three valid forms, signed where the statement is set', async () => {
    const { formFieldsSchema } = await import('@soma/validators');
    for (const t of Object.values(TEMPLATES)) {
      expect(t.documents.folders.map((f) => f.name)).toEqual(['Policies and SOGs', 'Forms Library', 'Training', 'HR']);
      expect(t.documents.folders.find((f) => f.name === 'HR')?.viewPermission).toBe('admin.members.manage');
      expect(t.documents.forms.map((f) => f.key)).toEqual(['incident_injury_report', 'vehicle_damage_report', 'equipment_issue_receipt']);
      for (const form of t.documents.forms) {
        expect(formFieldsSchema.safeParse(form.fields).success, form.key).toBe(true);
        if (form.requiresSignature) expect((form.signatureStatement ?? '').length, form.key).toBeGreaterThanOrEqual(10);
      }
      expect(t.documents.forms.map((f) => f.approval)).toEqual(['officer', 'officer', 'none']);
      expect(t.enabledModules).toEqual(expect.arrayContaining(['documents', 'forms']));
    }
  });

  it('document and form permissions land only on the intended roles', () => {
    const roles = Object.fromEntries(TEMPLATES['career-3-platoon'].roles.map((r) => [r.key, r.permissions]));
    for (const key of ['member', 'volunteer', 'probationary']) {
      expect(roles[key], key).toEqual(expect.arrayContaining(['documents.view', 'sog.acknowledge', 'forms.submit']));
      for (const p of ['documents.manage', 'documents.publish', 'documents.backdate', 'sog.assign', 'sog.report', 'forms.manage', 'forms.approve', 'forms.view_all']) {
        expect(roles[key], `${key}/${p}`).not.toContain(p);
      }
    }
    for (const key of ['chief_officer', 'training_officer']) {
      expect(roles[key], key).toEqual(expect.arrayContaining(['documents.manage', 'documents.publish', 'sog.assign', 'sog.report', 'forms.manage', 'forms.approve']));
      expect(roles[key], key).not.toContain('documents.backdate');
    }
    for (const key of ['shift_commander', 'company_officer']) {
      expect(roles[key], key).toEqual(expect.arrayContaining(['documents.view', 'sog.report', 'forms.approve', 'forms.submit', 'sog.acknowledge']));
      expect(roles[key], key).not.toContain('documents.manage');
    }
    expect(roles.auditor).toEqual(expect.arrayContaining(['documents.view', 'sog.report', 'forms.view_all']));
    expect(roles.dept_admin).toEqual(expect.arrayContaining(['documents.backdate', 'forms.manage', 'forms.view_all']));
    expect(roles.external).toEqual([]);
  });

  it('custody permissions are separate: admin gets none by default, only the intended roles hold each one', () => {
    const roles = Object.fromEntries(TEMPLATES['career-3-platoon'].roles.map((r) => [r.key, r.permissions]));
    const custody = (key: string) => (roles[key] ?? []).filter((p) => p.startsWith('custody.')).sort();
    expect(custody('dept_admin')).toEqual([]);
    for (const key of ['member', 'company_officer', 'shift_commander']) expect(custody(key), key).toEqual(['custody.record', 'custody.witness']);
    for (const key of ['cs_officer', 'medical_director']) expect(custody(key), key).toEqual(['custody.audit', 'custody.manage']);
    expect(custody('auditor')).toEqual(['custody.audit']);
    for (const key of ['volunteer', 'probationary', 'scheduler', 'payroll_hr', 'logistics_officer', 'external']) expect(custody(key), key).toEqual([]);
    expect(TEMPLATES['career-3-platoon'].roles.find((r) => r.key === 'cs_officer')?.label).toBe('Controlled-Substance Officer');
    expect(TEMPLATES['career-3-platoon'].enabledModules).toContain('custody');
    expect(TEMPLATES.volunteer.enabledModules).not.toContain('custody');
  });
});

describe('training templates', () => {
  const roles = (key: keyof typeof TEMPLATES) => Object.fromEntries(TEMPLATES[key].roles.map((r) => [r.key, r.permissions]));

  it('members browse and sign up; unit officers run sessions; trainers manage; auditors only read', () => {
    const r = roles('career-3-platoon');
    expect(r.member).toEqual(expect.arrayContaining(['training.course.view', 'training.session.view']));
    expect(r.member).not.toContain('training.session.manage');
    expect(r.member).not.toContain('training.compliance.view');
    expect(r.company_officer).toEqual(expect.arrayContaining(['training.session.manage', 'training.attendance.mark', 'training.compliance.view']));
    expect(r.company_officer).not.toContain('training.course.manage');
    expect(r.company_officer).not.toContain('training.attendance.manage');
    expect(r.training_officer).toEqual(expect.arrayContaining(['training.course.manage', 'training.attendance.manage', 'training.session.manage']));
    expect(r.auditor).toEqual(expect.arrayContaining(['training.course.view', 'training.compliance.view']));
    expect(r.auditor).not.toContain('training.session.manage');
    expect(r.external).not.toContain('training.session.view');
  });

  it('both templates enable training and ship editable starter data with valid references', () => {
    for (const t of Object.values(TEMPLATES)) {
      expect(t.enabledModules).toContain('training');
      const cats = new Set(t.training.categories.map((c) => c.key));
      const creds = new Set(t.credentialTypes.map((c) => c.key));
      for (const c of t.training.courses) {
        expect(cats.has(c.categoryKey), c.key).toBe(true);
        if (c.credentialTypeKey) expect(creds.has(c.credentialTypeKey), c.key).toBe(true);
      }
      for (const r of t.training.requirements) expect(cats.has(r.categoryKey), r.label).toBe(true);
    }
  });

  it('CE examples are labelled EXAMPLE, reference known buckets, credential types and courses', () => {
    for (const t of Object.values(TEMPLATES)) {
      const ce = t.training.ce;
      if (!ce) continue;
      const buckets = new Map(ce.buckets.map((b) => [b.key, b.kind]));
      const types = new Set(t.credentialTypes.map((c) => c.key));
      for (const p of ce.profiles) {
        expect(p.label, p.key).toMatch(/^EXAMPLE/);
        expect(p.notes).toMatch(/not verified/);
        expect(types.has(p.credentialTypeKey), p.key).toBe(true);
        for (const c of p.components) {
          expect(buckets.get(c.key), c.key).toBe('component');
          for (const topic of c.topics ?? []) expect(buckets.get(topic), topic).toBe('topic');
        }
      }
      const courses = new Set(t.training.courses.map((c) => c.key));
      for (const c of ce.courseCredits) expect(courses.has(c.courseKey), c.courseKey).toBe(true);
    }
  });
});
