import { describe, expect, it } from 'vitest';
import {
  decideTimeSheetSchema, signTimeSheetSchema, signoffChainStepSchema, signoffDeadlineStepSchema, signoffPolicySchema,
} from '../src';

const U = '5b8a6f3c-1f1e-4c1a-9a55-2f1b8f0c9d11';
const policy = {
  attestation: 'I certify that these time records are true and complete.',
  steps: [{ label: 'Supervisor', scope: 'covering' }],
  deadlineDays: '3', remindersEnabled: true, reminderEveryDays: '2', closeMode: 'warn', closeRequires: 'signed',
};

describe('time sign-off setup', () => {
  it('accepts a full policy and coerces numbers', () => {
    const r = signoffPolicySchema.safeParse(policy);
    expect(r.success && r.data.deadlineDays).toBe(3);
  });

  it('needs a step when close waits for approval', () => {
    const r = signoffPolicySchema.safeParse({ ...policy, steps: [], closeRequires: 'approved' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['closeRequires']);
  });

  it('validates each approval step and the counts', () => {
    expect(signoffChainStepSchema.safeParse({ steps: [{ label: 'X', scope: 'covering' }] }).success).toBe(false);
    expect(signoffChainStepSchema.safeParse({ steps: [{ label: 'Chief', scope: 'anyone' }] }).success).toBe(false);
    expect(signoffChainStepSchema.safeParse({ steps: Array(6).fill({ label: 'Chief', scope: 'department' }) }).success).toBe(false);
    expect(signoffDeadlineStepSchema.safeParse({ deadlineDays: '61', remindersEnabled: false, reminderEveryDays: '1' }).success).toBe(false);
    expect(signoffDeadlineStepSchema.safeParse({ deadlineDays: '1.5', remindersEnabled: false, reminderEveryDays: '1' }).success).toBe(false);
  });
});

describe('signing and deciding', () => {
  it('a record not verified needs hours and a note', () => {
    const base = { start: '2026-01-03', agree: true, name: 'Sam Medic' };
    expect(signTimeSheetSchema.safeParse({ ...base, lines: [{ key: `shift:${U}`, verified: true }] }).success).toBe(true);
    const bad = signTimeSheetSchema.safeParse({ ...base, lines: [{ key: `shift:${U}`, verified: false, hours: '', note: '' }] });
    expect(bad.error?.issues.map((i) => i.path.join('.'))).toEqual(['lines.0.hours', 'lines.0.note']);
    expect(signTimeSheetSchema.safeParse({ ...base, lines: [{ key: `time:${U}`, verified: false, hours: '20', note: 'Left early' }] }).success).toBe(true);
    expect(signTimeSheetSchema.safeParse({ ...base, agree: false, lines: [] }).success).toBe(false);
  });

  it('return needs a comment; correct needs corrections', () => {
    expect(decideTimeSheetSchema.safeParse({ submissionId: U, action: 'approve' }).success).toBe(true);
    expect(decideTimeSheetSchema.safeParse({ submissionId: U, action: 'return', comment: 'no' }).success).toBe(false);
    expect(decideTimeSheetSchema.safeParse({ submissionId: U, action: 'correct' }).success).toBe(false);
    expect(decideTimeSheetSchema.safeParse({ submissionId: U, action: 'correct', corrections: [{ key: `time:${U}`, hours: '2', note: 'CAD says 2 h' }] }).success).toBe(true);
  });
});
