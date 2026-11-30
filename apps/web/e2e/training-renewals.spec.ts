import { expect, test } from '@playwright/test';
import { sql } from './db';
import { expectAccessible, login, loginAdmin } from './helpers';

const PROFILE = 'E2E State Medic';

test.beforeAll(async () => {
  await sql`update setup_progress set discarded_at = now() where wizard_key = 'training-setup' and completed_at is null and discarded_at is null`;
});

test('training setup wizard, an approved renewal profile, automatic credit, member view, audit exports and phone layout', async ({ page }) => {
  test.setTimeout(180_000);
  const [t] = await sql<{ id: string }[]>`select id from tenants where slug = 'demo-fire-rescue'`;
  const tenantId = t!.id;
  const [riley] = await sql<{ id: string }[]>`select m.id from members m join auth.users u on u.id = m.user_id where u.email = 'member@soma.local' and m.tenant_id = ${tenantId}`;
  await sql`update profiles set active_tenant_id = ${tenantId} where user_id = (select id from auth.users where email = 'member@soma.local')`;

  // 1. Overview, then the guided setup.
  await loginAdmin(page);
  await page.goto('/admin/training');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Training');
  await expect(page.getByRole('list', { name: 'Renewal profiles' })).toContainText('EXAMPLE profile: not verified');
  await expectAccessible(page);
  await page.getByRole('link', { name: /(Open|Continue) training setup/ }).click();

  await expect(page.getByRole('heading', { name: 'Hour categories' })).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();

  await expect(page.getByRole('heading', { name: 'CE credit buckets' })).toBeVisible();
  const addBucket = page.getByRole('form', { name: 'Add credit bucket' });
  await addBucket.getByLabel('Name').fill('E2E Protocol');
  await addBucket.getByRole('button', { name: 'Add bucket' }).click();
  await expect(page.getByRole('list', { name: 'Credit buckets' })).toContainText('E2E Protocol');
  await page.getByRole('button', { name: 'Next' }).click();

  await expect(page.getByRole('heading', { name: 'Courses and their CE credit' })).toBeVisible();
  const credit = page.getByRole('form', { name: 'Course CE credit' });
  await credit.getByLabel('Course', { exact: true }).selectOption({ label: 'Policy review' });
  await credit.getByRole('button', { name: 'Add a credit line' }).click();
  await credit.getByLabel('Component').selectOption({ label: 'National' });
  await credit.getByLabel('Course number').fill('E2E-100');
  await credit.getByRole('button', { name: 'Save course credit' }).click();
  await expect(credit.getByRole('status')).toContainText('Saved 1 credit line');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click();

  await expect(page.getByRole('heading', { name: 'Renewal profiles' })).toBeVisible();
  const editor = page.getByRole('form', { name: 'Add renewal profile' });
  await editor.getByLabel('Profile name').fill(PROFILE);
  await editor.getByLabel('Credential it renews').selectOption({ label: 'Paramedic' });
  await editor.getByLabel('Total hours').fill('2');
  await editor.getByLabel('Component 1').selectOption({ label: 'National' });
  await editor.getByLabel('Hours', { exact: true }).fill('2');
  await editor.getByRole('button', { name: 'Save draft' }).click();
  await expect(editor.getByRole('status')).toContainText(`Saved the draft of ${PROFILE}`);
  await page.getByText('Approve version 1', { exact: true }).click();
  const approve = page.getByRole('form', { name: `Approve ${PROFILE} version 1` });
  await approve.getByLabel('Source of these figures').fill('E2E test figures, not real');
  await approve.getByRole('button', { name: `Approve ${PROFILE} version 1` }).click();
  await expect(page.getByRole('list', { name: `Versions of ${PROFILE}` })).toContainText('approved, from');
  await page.getByRole('button', { name: 'Next' }).click();

  await expect(page.getByRole('heading', { name: 'Hour requirements' })).toBeVisible();
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Finish training setup' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Training setup is complete.' })).toBeVisible();

  // 2. Riley holds a Paramedic credential and completes a class: the credit applies with no copy step.
  // A non-EMS course on purpose: attendance is immutable, and EMS hours here would change training.spec.ts compliance totals.
  const [type] = await sql<{ id: string }[]>`select id from credential_types where tenant_id = ${tenantId} and key = 'paramedic'`;
  await sql`delete from member_credentials where member_id = ${riley!.id} and type_id = ${type!.id}`;
  await sql`insert into member_credentials (tenant_id, member_id, type_id, issued_on, expires_on) values (${tenantId}, ${riley!.id}, ${type!.id}, current_date - 60, current_date + 300)`;
  const [course] = await sql<{ id: string }[]>`select id from training_courses where tenant_id = ${tenantId} and key = 'policy_review'`;
  const [s] = await sql<{ id: string }[]>`
    insert into training_sessions (tenant_id, course_id, title, starts_at, ends_at, duration_hours, status)
    values (${tenantId}, ${course!.id}, 'E2E CE night', now() - interval '3 days', now() - interval '3 days' + interval '3 hours', 3, 'completed') returning id`;
  const [e] = await sql<{ id: string }[]>`insert into training_enrollments (tenant_id, session_id, member_id, source) values (${tenantId}, ${s!.id}, ${riley!.id}, 'added') returning id`;
  await sql`insert into training_attendance (tenant_id, enrollment_id, session_id, member_id, status, hours) values (${tenantId}, ${e!.id}, ${s!.id}, ${riley!.id}, 'attended', 3)`;

  // 3. Riley sees the renewal complete, with the class that counted, and can export the audit sheet.
  await page.context().clearCookies();
  await login(page, 'member@soma.local');
  await expect(page).toHaveURL('/');
  await page.goto('/training/renewals');
  const card = page.getByRole('region', { name: `Paramedic: ${PROFILE}` });
  await expect(card).toContainText('Complete');
  await expect(card).toContainText(/\d+ days to expiry/);
  await expect(card.getByRole('list', { name: 'Classes counted for Paramedic' })).toContainText('E2E CE night');
  await expectAccessible(page);

  await page.getByRole('link', { name: 'My full audit trail and exports' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('CE renewals');
  const trail = page.getByRole('region', { name: 'Audit trail: Paramedic' }).filter({ hasText: 'E2E CE night' }).first();
  await expect(trail).toContainText('course #E2E-100');
  await expect(page.getByText('Change how this class counts')).toHaveCount(0); // nobody overrides their own credit
  await expectAccessible(page);
  const csvHref = await trail.getByRole('link', { name: 'Download CSV' }).getAttribute('href');
  const csv = await page.request.get(csvHref!);
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain('E2E CE night');
  const pdf = await page.request.get(csvHref!.replace('format=csv', 'format=pdf'));
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect((await pdf.body()).subarray(0, 8).toString()).toBe('%PDF-1.4');

  // 4. Phone layout.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ['/training/renewals', `/training/renewals/${riley!.id}`]) {
    await page.goto(path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
  }
});
