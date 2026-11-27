import type { RowValues, Tx } from '../types';

export type MemberMatch = { ok: true; id: string | null } | { ok: false; message: string };

/**
 * Finds the member a row refers to: by employee number, else by email (any case). When both are
 * given and point at different members the row is refused rather than guessed.
 */
export async function findMember(tx: Tx, v: RowValues): Promise<MemberMatch> {
  const number = typeof v.employee_number === 'string' ? v.employee_number : null;
  const email = typeof v.email === 'string' ? v.email : null;
  let byNumber: string | null = null;
  if (number) {
    const [r] = await tx<{ id: string }[]>`select id from members where tenant_id = app.tenant_id() and employee_number = ${number}`;
    byNumber = r?.id ?? null;
  }
  let byEmail: string | null = null;
  if (email) {
    const rows = await tx<{ id: string }[]>`
      select id from members where tenant_id = app.tenant_id() and lower(email) = lower(${email}) limit 2`;
    if (rows.length > 1 && !byNumber) return { ok: false, message: `More than one member has the email ${email}. Add an employee number column.` };
    byEmail = rows[0]?.id ?? null;
  }
  if (byNumber && byEmail && byNumber !== byEmail) {
    return { ok: false, message: 'The employee number and the email belong to two different members.' };
  }
  return { ok: true, id: byNumber ?? byEmail };
}
