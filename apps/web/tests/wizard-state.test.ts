import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  REVIEW,
  activeData,
  applyServerErrors,
  assertDefinition,
  back,
  canGoTo,
  firstInvalid,
  goTo,
  initWizardState,
  next,
  position,
  progressPayload,
  reviewSections,
  setValue,
  wizardFieldErrors,
} from '@/components/wizard/state';
import { toFormData } from '@/components/wizard/form-data';
import type { WizardDefinition } from '@/components/wizard/types';

type Ctx = { canGrant: boolean; defaultShift: string };
const ctx: Ctx = { canGrant: true, defaultShift: 'A' };
const Empty = () => null;

const def: WizardDefinition<Ctx> = {
  key: 'test-wizard',
  title: 'Test',
  review: { title: 'Review', description: 'Check', submitLabel: 'Save' },
  commit: async () => ({ ok: true, message: 'done' }),
  steps: [
    {
      key: 'identity',
      title: 'Identity',
      schema: z.object({ name: z.string().trim().min(1, 'Required') }),
      Component: Empty,
      summary: (v) => [{ label: 'Name', value: String(v.name ?? '') }],
    },
    {
      key: 'shift',
      title: 'Shift',
      defaults: (c) => ({ shift: c.defaultShift }),
      schema: z.object({ shift: z.enum(['A', 'B', 'C']) }),
      Component: Empty,
      summary: (v) => [{ label: 'Shift', value: String(v.shift) }],
    },
    {
      key: 'roles',
      title: 'Roles',
      skipIf: (data, c) => !c.canGrant || data.shift?.shift === 'C',
      // Schema built from context: at most N roles.
      schema: () => z.object({ roles: z.array(z.string()).max(1, 'One role at most') }),
      defaults: () => ({ roles: [] }),
      Component: Empty,
    },
  ],
};

const filled = () => {
  let s = initWizardState(def, ctx);
  s = setValue(s, 'identity', 'name', 'Ann');
  return s;
};

describe('wizard state', () => {
  it('starts at the first step with defaults applied', () => {
    const s = initWizardState(def, ctx);
    expect(s.current).toBe('identity');
    expect(s.data.shift).toEqual({ shift: 'A' });
    expect(s.data.roles).toEqual({ roles: [] });
    expect(position(def, ctx, s)).toEqual({ index: 0, total: 3 });
  });

  it('blocks Next with inline errors, then moves on once valid', () => {
    let s = initWizardState(def, ctx);
    const blocked = next(def, ctx, s);
    expect(blocked.ok).toBe(false);
    expect(blocked.state.errors).toEqual({ name: 'Required' });
    expect(blocked.state.current).toBe('identity');
    s = setValue(blocked.state, 'identity', 'name', 'Ann');
    expect(s.errors).toEqual({});
    const moved = next(def, ctx, s);
    expect(moved.ok).toBe(true);
    expect(moved.state.current).toBe('shift');
    expect(moved.state.completed).toEqual(['identity']);
  });

  it('skips steps whose skip rule matches, and leaves their answers out of the commit', () => {
    let s = next(def, ctx, filled()).state;
    s = setValue(s, 'shift', 'shift', 'C');
    s = setValue(s, 'roles', 'roles', ['x']);
    const r = next(def, ctx, s);
    expect(r.state.current).toBe(REVIEW);
    expect(activeData(def, ctx, r.state.data)).toEqual({ identity: { name: 'Ann' }, shift: { shift: 'C' } });
    expect(initWizardState(def, { ...ctx, canGrant: false }).data.roles).toEqual({ roles: [] });
    expect(position(def, { ...ctx, canGrant: false }, initWizardState(def, ctx)).total).toBe(2);
  });

  it('goes back without losing answers', () => {
    const s = next(def, ctx, filled()).state;
    const b = back(def, ctx, s);
    expect(b.current).toBe('identity');
    expect(b.data.identity).toEqual({ name: 'Ann' });
    expect(back(def, ctx, b)).toBe(b);
  });

  it('only jumps to finished steps or the first unfinished one', () => {
    const s = next(def, ctx, filled()).state; // on 'shift', identity done
    expect(canGoTo(def, ctx, s, 'identity')).toBe(true);
    expect(canGoTo(def, ctx, s, 'shift')).toBe(true);
    expect(canGoTo(def, ctx, s, 'roles')).toBe(false);
    expect(canGoTo(def, ctx, s, REVIEW)).toBe(false);
    expect(goTo(def, ctx, s, 'roles')).toBe(s);
    expect(goTo(def, ctx, s, 'identity').current).toBe('identity');
  });

  it('validates schemas built from context', () => {
    let s = next(def, ctx, filled()).state;
    s = next(def, ctx, s).state; // roles
    s = setValue(s, 'roles', 'roles', ['a', 'b']);
    expect(next(def, ctx, s).state.errors).toEqual({ roles: 'One role at most' });
  });

  it('resumes saved progress at the saved step, falling back when it is no longer reachable', () => {
    const saved = { step: 'shift', completed: ['identity'], data: { identity: { name: 'Bo' }, shift: { shift: 'B' } } };
    const s = initWizardState(def, ctx, saved);
    expect(s.current).toBe('shift');
    expect(s.data.shift).toEqual({ shift: 'B' });
    expect(s.data.roles).toEqual({ roles: [] });
    // Saved at a step that was never reached: start over at the first unfinished step.
    expect(initWizardState(def, ctx, { ...saved, step: REVIEW }).current).toBe('identity');
    expect(initWizardState(def, ctx, { ...saved, step: 'gone' }).current).toBe('identity');
    expect(progressPayload(s)).toEqual({ step: 'shift', completed: ['identity'], data: s.data });
  });

  it('re-validates everything before commit and lists review sections', () => {
    const s = filled();
    expect(firstInvalid(def, ctx, s.data)).toBeNull();
    expect(firstInvalid(def, ctx, { ...s.data, identity: { name: '' } })).toEqual({ step: 'identity', errors: { name: 'Required' } });
    expect(reviewSections(def, ctx, s.data)).toEqual([
      { key: 'identity', title: 'Identity', lines: [{ label: 'Name', value: 'Ann' }] },
      { key: 'shift', title: 'Shift', lines: [{ label: 'Shift', value: 'A' }] },
    ]);
  });

  it('sends server errors back to their step', () => {
    const s = { ...filled(), current: REVIEW, completed: ['identity', 'shift', 'roles'] };
    const r = applyServerErrors(def, ctx, s, { 'shift.shift': 'That shift was archived' });
    expect(r.current).toBe('shift');
    expect(r.errors).toEqual({ shift: 'That shift was archived' });
    expect(applyServerErrors(def, ctx, s, { other: 'x' })).toMatchObject({ current: REVIEW, errors: { other: 'x' } });
  });

  it('words zod errors for people and keeps a schema\'s own messages', () => {
    const schema = z.object({
      name: z.string(),
      code: z.string().min(3),
      when: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
      kind: z.enum(['a', 'b']),
      tags: z.array(z.string()).max(1),
    });
    const r = schema.safeParse({ code: 'x', when: 'soon', kind: 'c', tags: ['1', '2'] });
    expect(wizardFieldErrors(r.error!.issues)).toEqual({
      name: 'Required',
      code: 'Use at least 3 characters',
      when: 'Use YYYY-MM-DD',
      kind: 'Choose one of the options',
      tags: 'Choose at most 1',
    });
  });

  it('builds FormData for existing server actions', () => {
    const f = toFormData({ name: 'Station 9', parentId: '', modules: ['leave', 'pay'], required: true, acting: false, none: null });
    expect([...f.entries()]).toEqual([['name', 'Station 9'], ['parentId', ''], ['modules', 'leave'], ['modules', 'pay'], ['required', 'on']]);
    expect(() => toFormData({ nested: { a: 1 } })).toThrow(/flatten/);
  });

  it('rejects broken definitions', () => {
    expect(() => assertDefinition({ ...def, steps: [def.steps[0]!, def.steps[0]!] })).toThrow(/duplicate/);
    expect(() => assertDefinition({ ...def, steps: [{ ...def.steps[0]!, key: REVIEW }] })).toThrow(/reserved/);
  });
});
