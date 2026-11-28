import { describe, expect, it } from 'vitest';
import {
  assignReadingSchema,
  audienceFromStep,
  custodyPolicySchema,
  docAckStepSchema,
  docNumberingStepSchema,
  documentPolicySchema,
  formFieldsSchema,
  formPurposeStepSchema,
  formRowsToFields,
  formSignatureStepSchema,
  formatDocNumber,
  nextDocNumber,
  publishAudienceStepSchema,
  publishMetaStepSchema,
  publishUploadStepSchema,
  publishVersionStepSchema,
  roleBasicsStepSchema,
  rolePermissionsStepSchema,
} from '../src';

const U = '5b8a6f3c-1f1e-4c1a-9a55-2f1b8f0c9d11';

describe('document library setup', () => {
  it('numbering: series codes are unique and short; prefix is optional', () => {
    expect(docNumberingStepSchema.safeParse({ prefix: 'SOG', separator: '.', series: [{ code: '1', label: 'Admin' }] }).success).toBe(true);
    expect(docNumberingStepSchema.safeParse({ prefix: '', separator: '-', series: [] }).success).toBe(true);
    const dup = docNumberingStepSchema.safeParse({ prefix: '', separator: '.', series: [{ code: '1', label: 'A' }, { code: '1', label: 'B' }] });
    expect(dup.error?.issues[0]?.path).toEqual(['series', 1, 'code']);
    expect(docNumberingStepSchema.safeParse({ prefix: 'TOO-LONG-PREFIX', separator: '.', series: [] }).success).toBe(false);
  });

  it('acknowledgement defaults: numbers from strings, ranges checked, custom audience needs a choice', () => {
    const ok = docAckStepSchema.parse({ audience: 'all', dueDays: '14', remindBeforeDays: '7', overdueEveryDays: '7', requireTypedName: false, statement: 'I have read it and understand it.' });
    expect(ok.dueDays).toBe(14);
    const empty = docAckStepSchema.safeParse({ audience: 'custom', dueDays: '14', remindBeforeDays: '7', overdueEveryDays: '7', statement: 'I have read it and understand it.' });
    expect(empty.error?.issues[0]?.path).toEqual(['audience']);
    expect(docAckStepSchema.safeParse({ audience: 'all', dueDays: '0', remindBeforeDays: '7', overdueEveryDays: '7', statement: 'I have read it.' }).success).toBe(false);
    expect(docAckStepSchema.safeParse({ audience: 'all', dueDays: '14', remindBeforeDays: '7', overdueEveryDays: '0', statement: 'I have read it.' }).success).toBe(false);
  });

  it('audienceFromStep builds the SQL audience object', () => {
    expect(audienceFromStep({ audience: 'all' })).toEqual({ all: true });
    expect(audienceFromStep({ audience: 'custom', orgUnitIds: [U], roleIds: [], rankIds: [U], shiftIds: [] })).toEqual({ org_unit_ids: [U], role_ids: [], rank_ids: [U], shift_ids: [] });
  });

  it('the whole documents policy round-trips', () => {
    const p = documentPolicySchema.parse({
      numbering: { prefix: 'SOG', separator: '.', series: [{ code: '3', label: 'Fire' }] },
      ack: { audience: { all: true }, dueDays: 14, requireTypedName: false, statement: 'I have read and understand it.', remindBeforeDays: 7, overdueEveryDays: 7 },
    });
    expect(p.numbering.series).toHaveLength(1);
  });

  it('formats and suggests SOG numbers', () => {
    const n = { prefix: 'SOG', separator: '.' as const, series: [{ code: '3', label: 'Fire' }] };
    expect(formatDocNumber(n, '3', '4')).toBe('SOG 3.4');
    expect(formatDocNumber({ ...n, prefix: '' }, '3', '4')).toBe('3.4');
    expect(nextDocNumber(n, '3', ['SOG 3.1', 'SOG 3.2', 'SOG 1.9', 'SOG 3.10'])).toBe('SOG 3.11');
    expect(nextDocNumber(n, '3', [])).toBe('SOG 3.1');
  });
});

describe('publish a document', () => {
  it('upload needs an uploaded file', () => {
    expect(publishUploadStepSchema.safeParse({ attachmentId: '', fileName: '' }).error?.issues[0]?.message).toBe('Upload the file first');
    expect(publishUploadStepSchema.safeParse({ attachmentId: U, fileName: 'a.pdf' }).success).toBe(true);
  });

  it('metadata: a new document needs a folder and title; an existing one needs the document', () => {
    expect(publishMetaStepSchema.safeParse({ mode: 'new', folderId: U, kind: 'sog', title: 'Hose', number: '', requiresAck: true }).success).toBe(true);
    expect(publishMetaStepSchema.safeParse({ mode: 'new', folderId: '', kind: 'sog', title: 'Hose' }).error?.issues[0]?.path).toEqual(['folderId']);
    expect(publishMetaStepSchema.safeParse({ mode: 'existing', documentId: '' }).error?.issues[0]?.path).toEqual(['documentId']);
  });

  it('version: label required; an earlier effective date needs a reason', () => {
    expect(publishVersionStepSchema.safeParse({ label: '1.0', effectiveFrom: '', major: false }).success).toBe(true);
    expect(publishVersionStepSchema.safeParse({ label: '', effectiveFrom: '' }).success).toBe(false);
  });

  it('audience: assigning needs a choice and a due date in the right format', () => {
    expect(publishAudienceStepSchema.safeParse({ assign: false }).success).toBe(true);
    expect(publishAudienceStepSchema.safeParse({ assign: true, audience: 'all', dueOn: '2026-12-31', statement: '', requireTypedName: false }).success).toBe(true);
    expect(publishAudienceStepSchema.safeParse({ assign: true, audience: 'custom', dueOn: '2026-12-31' }).error?.issues[0]?.path).toEqual(['audience']);
    expect(publishAudienceStepSchema.safeParse({ assign: true, audience: 'all', dueOn: '31/12/2026' }).success).toBe(false);
  });

  it('assignReadingSchema accepts ranks and shifts', () => {
    const r = assignReadingSchema.parse({ versionId: U, everyone: false, rankIds: [U] });
    expect(r.audience).toEqual({ org_unit_ids: [], role_ids: [], rank_ids: [U], shift_ids: [] });
  });
});

describe('new form wizard', () => {
  it('purpose: name and key', () => {
    expect(formPurposeStepSchema.safeParse({ label: 'Injury report', key: 'injury_report', description: '' }).success).toBe(true);
    expect(formPurposeStepSchema.safeParse({ label: 'Injury report', key: 'Injury Report' }).success).toBe(false);
  });

  it('signature: a statement when signed', () => {
    expect(formSignatureStepSchema.safeParse({ requiresSignature: true, signatureStatement: 'short', approval: 'none' }).success).toBe(false);
    expect(formSignatureStepSchema.safeParse({ requiresSignature: false, signatureStatement: '', approval: 'officer' }).success).toBe(true);
  });
});

describe('custody policy', () => {
  it('accepts a known frequency and location kinds only', () => {
    const ok = { counts: { frequency: 'shift_change', locationKinds: ['drug_box'] }, witness: { administer: false, transferToMember: true }, seals: { drugBoxesSealed: true, checkSealOnCount: true } };
    expect(custodyPolicySchema.safeParse(ok).success).toBe(true);
    expect(custodyPolicySchema.safeParse({ ...ok, counts: { frequency: 'hourly', locationKinds: [] } }).success).toBe(false);
    expect(custodyPolicySchema.safeParse({ ...ok, counts: { frequency: 'daily', locationKinds: ['garage'] } }).success).toBe(false);
  });
});

describe('form rows', () => {
  it('turns rows and logic into fields that pass the form field schema', () => {
    const fields = formRowsToFields(
      [
        { label: 'Injured?', type: 'boolean', required: true, options: '' },
        { label: 'Body part', type: 'select', required: false, options: 'Arm\nleg|Leg' },
      ],
      { body_part: { field: 'injured', equals: 'true' } },
    );
    expect(fields[1]).toMatchObject({ key: 'body_part', options: [{ value: 'arm', label: 'Arm' }, { value: 'leg', label: 'Leg' }], show_if: { field: 'injured', equals: true } });
    expect(formFieldsSchema.safeParse(fields).success).toBe(true);
  });
});

describe('new role wizard', () => {
  it('basics need a name; permissions must be real and at least one', () => {
    expect(roleBasicsStepSchema.safeParse({ label: 'Engineer' }).success).toBe(true);
    expect(roleBasicsStepSchema.safeParse({ label: '' }).success).toBe(false);
    expect(rolePermissionsStepSchema.safeParse({ permissions: [] }).success).toBe(false);
    expect(rolePermissionsStepSchema.safeParse({ permissions: ['documents.view'] }).success).toBe(true);
    expect(rolePermissionsStepSchema.safeParse({ permissions: ['made.up'] }).success).toBe(false);
  });
});
