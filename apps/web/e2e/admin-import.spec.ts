import { expect, test } from '@playwright/test';
// The e2e server does not run the worker; the spec runs the import jobs itself, exactly as the worker would.
import { runCsvImport, runCsvImportUndo } from '../../worker/src/jobs/csv-import';
import { sql } from './db';
import { expectAccessible, loginAdmin, openAdminNavItem } from './helpers';

const CSV = [
  'First Name,Last Name,Employee #,E-mail,Phone',
  'Imp,Alpha,E2E-IMP-1,imp.alpha@example.test,"=HYPERLINK(""x"")"',
  'Imp,Bravo,E2E-IMP-2,imp.bravo@example.test,',
  ',Missing,E2E-IMP-3,not-an-email,',
].join('\r\n');

async function cleanup() {
  await sql`update setup_progress set discarded_at = now() where wizard_key = 'csv-import' and completed_at is null and discarded_at is null`;
  // Members created by earlier runs (no hard deletes in the app; test data is removed here).
  await sql`delete from members where employee_number like 'E2E-IMP-%'`;
}

test.beforeAll(cleanup);
test.afterAll(cleanup);

test('CSV import: upload, map, validate, dry run, commit in the background, report and undo', async ({ page }) => {
  test.setTimeout(150_000);
  await loginAdmin(page);
  await page.goto('/admin');
  await openAdminNavItem(page, 'People', 'Import');
  await expect(page).toHaveURL(/\/admin\/import$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Import from a spreadsheet');
  await expectAccessible(page);

  // 1. Target.
  await page.getByRole('radio', { name: /^Members/ }).check();
  await page.getByRole('button', { name: 'Next' }).click();

  // 2. Upload: Next is refused until a file is read.
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Upload a file first')).toBeVisible();
  await page.getByLabel('CSV file', { exact: true }).setInputFiles({ name: 'roster.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
  await page.getByRole('button', { name: 'Upload and read' }).click();
  await expect(page.getByText('Read 3 rows and 5 columns.')).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();

  // 3. Mapping suggested from the headings; save it as a template.
  await expect(page.getByLabel('Employee #', { exact: true })).toHaveValue('employeeNumber');
  await expect(page.getByLabel('E-mail', { exact: true })).toHaveValue('email');
  await page.getByLabel('Save these choices as a template (optional)').fill('E2E roster');
  await page.getByRole('button', { name: 'Save template' }).click();
  await expect(page.getByText('Saved as "E2E roster".')).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click();

  // 4. Check: problems by row and cell; the bad row must be skipped explicitly.
  await expect(page.getByText(/2\s+of 3 rows are ready/)).toBeVisible();
  const problems = page.getByRole('table', { name: 'Problems by row and cell' });
  await expect(problems.getByRole('row', { name: /3 First Name .*Required/ })).toBeVisible();
  await expect(problems.getByRole('row', { name: /3 E-mail not-an-email Not a valid email address/ })).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText(/Tick the box to skip the rows/).first()).toBeVisible();
  await page.getByLabel(/Import the 2 valid rows/).check();
  await page.getByRole('button', { name: 'Next' }).click();

  // 5. Dry run counts.
  await expect(page.locator('dl').filter({ hasText: 'Cannot import' })).toHaveText(/Add\s*2\s*Update\s*0\s*Skip\s*0\s*Cannot import\s*1/);
  await page.getByRole('button', { name: 'Review' }).click();

  // 6. Commit: queued as a background job.
  await page.getByRole('button', { name: 'Start the import' }).click();
  await expect(page.getByText(/The import has started/)).toBeVisible();
  const [batch] = await sql<{ id: string }[]>`select id from import_batches where file_name = 'roster.csv' and status = 'queued' order by created_at desc limit 1`;
  await runCsvImport(sql, { batch_id: batch!.id });

  await page.getByRole('link', { name: 'Follow the import and download the report' }).click();
  await expect(page.getByRole('heading', { name: /Members: Finished/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /3 Not imported \(problem in the file\)/ })).toBeVisible();
  expect(await sql`select first_name from members where employee_number like 'E2E-IMP-%' order by employee_number`).toEqual([
    { first_name: 'Imp' }, { first_name: 'Imp' },
  ]);
  await expectAccessible(page);

  // The report has every row; the formula from the file is defused.
  const report = await page.request.get(`/admin/import/${batch!.id}/report`);
  const text = await report.text();
  expect(text.split('\r\n')[0]).toBe('Row,Result,Details,Record id,First Name,Last Name,Employee #,E-mail,Phone');
  expect(text).toContain(`"'=HYPERLINK(""x"")"`);

  // Undo: imported members are marked separated (never deleted).
  await page.getByRole('button', { name: 'Undo this import' }).click();
  await page.getByRole('button', { name: 'Yes, undo it' }).click();
  await expect(page.getByText(/Undo started/)).toBeVisible();
  await runCsvImportUndo(sql, { batch_id: batch!.id });
  await page.reload();
  await expect(page.getByRole('heading', { name: /Members: Undone/ })).toBeVisible();
  expect(await sql`select status from members where employee_number like 'E2E-IMP-%'`).toEqual([{ status: 'separated' }, { status: 'separated' }]);
  await sql`update import_templates set archived_at = now() where name = 'E2E roster' and archived_at is null`;
});
