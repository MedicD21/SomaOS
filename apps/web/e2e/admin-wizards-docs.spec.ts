import { expect, test, type Page } from '@playwright/test';
import { createAccount, sql } from './db';
import { expectAccessible, login, loginAdmin } from './helpers';

const SLOW = { timeout: 30_000 };
const RUN = Date.now().toString(36).slice(-5);
const pdf = (text: string) => ({ name: `${text}.pdf`, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`) });
const WIZARDS = ['document-library-setup', 'publish-document', 'new-form', 'custody-setup', 'new-role'];

async function next(page: Page, heading: string) {
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByRole('heading', { name: heading })).toBeVisible(SLOW);
}

test.beforeAll(async () => {
  await sql`update setup_progress set discarded_at = now()
            where wizard_key = any(${WIZARDS}) and completed_at is null and discarded_at is null`;
});

test.afterAll(async () => {
  // The department policies these wizards save affect other specs (reminder timing); start clean next time.
  await sql`delete from module_policies`;
});

test('document library setup, then publish a numbered SOG with readers, shown on the SOGs page', async ({ page }) => {
  test.setTimeout(180_000);
  await loginAdmin(page);

  await page.goto('/admin/documents');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Document library');
  await expectAccessible(page);
  await page.getByRole('link', { name: /Set up the library|Change library setup/ }).click();

  // Folders: add one through the embedded folder form; it is saved at once.
  await expect(page.getByRole('heading', { name: 'Folder structure' })).toBeVisible(SLOW);
  await expectAccessible(page);
  const folder = page.getByRole('form', { name: 'New folder' });
  await folder.getByLabel('Folder name').fill(`Wizard Folder ${RUN}`);
  await folder.getByRole('button', { name: 'Add folder' }).click();
  await expect(page.getByRole('list', { name: 'Folders' })).toContainText(`Wizard Folder ${RUN}`, SLOW);

  await next(page, 'Who can see each folder');
  await next(page, 'SOG numbering');
  await page.getByLabel('Prefix').fill('WZ');
  await page.getByRole('button', { name: 'Add a series' }).click();
  await page.getByLabel('Series 1 code').fill('9');
  await page.getByLabel('Series 1 name').fill('Wizard operations');
  await expect(page.getByText('Numbers will look like')).toContainText('WZ 9.4');
  await next(page, 'Acknowledgement rules');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByText('WZ 9.4')).toBeVisible();
  await page.getByRole('button', { name: 'Save library settings' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Document library settings saved' })).toBeVisible(SLOW);

  // Publish a SOG: upload → details (next free number) → version → readers → review.
  await page.goto('/admin/documents/publish');
  await expect(page.getByRole('heading', { name: 'Upload' })).toBeVisible(SLOW);
  await expectAccessible(page);
  await page.getByLabel('File').setInputFiles(pdf(`wizard-sog-${RUN}`));
  await page.getByRole('button', { name: 'Upload file' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Uploaded wizard-sog-${RUN}.pdf` })).toBeVisible(SLOW);
  await next(page, 'Folder and details');
  await page.getByLabel('Title', { exact: true }).fill(`Wizard Hose Ops ${RUN}`);
  await page.getByLabel('Folder', { exact: true }).selectOption({ label: `Wizard Folder ${RUN}` });
  await page.getByLabel('Series (optional)').selectOption('9');
  await page.getByRole('button', { name: 'Use the next free number' }).click();
  await expect(page.getByLabel('Number (optional)')).toHaveValue(/^WZ 9\.\d+$/);
  const number = await page.getByLabel('Number (optional)').inputValue();
  await next(page, 'Version and effective date');
  await expect(page.getByLabel('Version label')).toHaveValue('1.0');
  await next(page, 'Who must read it');
  await expect(page.getByLabel('Assign this as required reading')).toBeChecked();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: `Published Wizard Hose Ops ${RUN} version 1.0` })).toBeVisible(SLOW);

  await page.goto('/admin/sogs');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('SOGs');
  const item = page.getByRole('list', { name: 'SOGs and policies' }).getByRole('listitem').filter({ hasText: `Wizard Hose Ops ${RUN}` });
  await expect(item).toContainText(number);
  await expect(item).toContainText(/0 of \d+ read/);
  await expectAccessible(page);
});

test('new form wizard: questions with live preview, a conditional question, publish', async ({ page }) => {
  test.setTimeout(120_000);
  await loginAdmin(page);
  await page.goto('/admin/form-definitions');
  await page.getByRole('link', { name: 'Build a new form step by step' }).click();
  await expect(page.getByRole('heading', { name: 'Purpose and audience' })).toBeVisible(SLOW);
  await expectAccessible(page);
  await page.getByLabel('Form name').fill(`Wizard Ladder Check ${RUN}`);
  await page.getByLabel('Short name for links').fill(`wiz_ladder_${RUN}`);
  await next(page, 'Questions');
  await page.getByLabel('Field 1 question').fill('Ladder damaged?');
  await page.getByLabel('Field 1 answer type').selectOption('boolean');
  await page.getByRole('button', { name: 'Add a field' }).click();
  await page.getByLabel('Field 2 question').fill('Describe the damage');
  await page.getByLabel('Field 2 answer type').selectOption('long_text');
  const preview = page.getByRole('region', { name: 'Live preview' });
  await expect(preview.getByText('Describe the damage')).toBeVisible();
  await expectAccessible(page);
  await next(page, 'Conditional questions');
  await page.getByLabel('Show only when').selectOption({ label: 'Ladder damaged?' });
  await page.getByLabel('is', { exact: true }).selectOption('true');
  await expect(page.getByRole('region', { name: 'Live preview' }).getByText('Describe the damage')).toBeHidden();
  await next(page, 'Signature and approval');
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Save form' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Published Wizard Ladder Check ${RUN}` })).toBeVisible(SLOW);
  await page.goto('/admin/form-definitions');
  await expect(page.getByRole('list', { name: 'Forms' })).toContainText(`Wizard Ladder Check ${RUN}`);
});

test('new role wizard picks permissions by plain-language capability', async ({ page }) => {
  test.setTimeout(120_000);
  await loginAdmin(page);
  await page.goto('/admin/roles');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Roles');
  await expectAccessible(page);
  await page.getByRole('link', { name: 'Create a role step by step' }).click();
  await expect(page.getByRole('heading', { name: 'Name' })).toBeVisible(SLOW);
  await page.getByLabel('Role name').fill(`Wizard Auditor ${RUN}`);
  await next(page, 'What it can do');
  await page.getByLabel('Read the audit log').check();
  await expectAccessible(page);
  await next(page, 'Fine-tune');
  await expect(page.getByLabel('View audit log')).toBeChecked();
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Create role' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Added Wizard Auditor ${RUN}` })).toBeVisible(SLOW);
  await page.goto('/admin/roles');
  await expect(page.getByRole('heading', { name: `Wizard Auditor ${RUN}` })).toBeVisible();
});

test('controlled-substance setup keeps the test-mode notice and saves the count and seal rules', async ({ page }) => {
  test.setTimeout(120_000);
  const [t] = await sql<{ id: string }[]>`select id from tenants where slug = 'demo-fire-rescue'`;
  const tenantId = t!.id;
  await sql`update tenant_settings set enabled_modules = (select array_agg(distinct x) from unnest(enabled_modules || array['custody']) x) where tenant_id = ${tenantId}`;
  const email = `wiz-cs-${RUN}@soma.local`;
  const userId = await createAccount(email);
  const [role] = await sql<{ id: string }[]>`insert into roles (tenant_id, key, label) values (${tenantId}, ${`wiz_cs_${RUN}`}, ${`wiz_cs_${RUN}`}) returning id`;
  await sql`insert into role_permissions (tenant_id, role_id, permission) values (${tenantId}, ${role!.id}, 'custody.manage')`;
  await sql`insert into memberships (tenant_id, user_id, status) values (${tenantId}, ${userId}, 'active')`;
  const [m] = await sql<{ id: string }[]>`insert into members (tenant_id, user_id, first_name, last_name, employment_type)
    values (${tenantId}, ${userId}, 'Wiz', ${`Custody ${RUN}`}, 'career_full_time') returning id`;
  await sql`insert into role_grants (tenant_id, member_id, role_id, scope_kind) values (${tenantId}, ${m!.id}, ${role!.id}, 'department')`;
  await sql`update profiles set active_tenant_id = ${tenantId} where user_id = ${userId}`;

  await login(page, email);
  await expect(page).toHaveURL('/');
  await page.goto('/admin/custody');
  await expect(page.getByRole('note')).toContainText('Test mode');
  await page.getByRole('link', { name: /Set up controlled substances|Change custody setup/ }).click();
  await expect(page.getByRole('heading', { name: 'Custody locations' })).toBeVisible(SLOW);
  await expect(page.getByRole('note')).toContainText('Test mode');
  await expectAccessible(page);
  await next(page, 'Drug catalogue');
  await next(page, 'Count schedule');
  await page.getByLabel('How often stock is counted').selectOption('daily');
  await next(page, 'Witness rules');
  await next(page, 'Seal rules');
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Save custody rules' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Controlled-substance rules saved' })).toBeVisible(SLOW);
  await page.goto('/admin/custody');
  await expect(page.getByText('Once a day')).toBeVisible();
});
