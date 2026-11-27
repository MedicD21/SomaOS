import { expect, test } from '@playwright/test';
import { sql } from './db';
import { expectAccessible, loginAdmin } from './helpers';

test.beforeAll(async () => {
  // Rows earlier runs created; this spec owns them.
  await sql`delete from members where first_name = 'Riley' and last_name = 'Quinn'`;
  await sql`delete from org_units where name = 'Wizard Station'`;
  await sql`update setup_progress set discarded_at = now()
            where wizard_key = 'add-member' and completed_at is null and discarded_at is null`;
  // The hub's "Start department setup" needs no department-setup history at all.
  await sql`delete from setup_progress where wizard_key = 'department-setup'`;
});

test.afterAll(async () => {
  await sql`update setup_progress set discarded_at = now()
            where wizard_key = 'department-setup' and completed_at is null and discarded_at is null`;
});

test('grouped admin navigation: groups collapse, current item highlighted, keyboard and phone', async ({ page }) => {
  test.setTimeout(120_000);
  await loginAdmin(page);
  await page.goto('/admin');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Setup overview');
  await expectAccessible(page);

  const nav = page.getByRole('navigation', { name: 'Admin' });
  for (const group of ['Department', 'People', 'Scheduling', 'Time, pay and leave', 'Compliance']) {
    await expect(nav.getByRole('button', { name: group, exact: true })).toHaveAttribute('aria-expanded', 'false');
  }
  // The hub lists each group with its items and a status.
  const people = page.getByRole('region', { name: 'People' });
  await expect(people.getByRole('link', { name: 'Members' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Guided department setup' }).getByRole('link', { name: 'Start department setup' })).toBeVisible();

  // Expand a group with the keyboard; its links appear.
  const peopleToggle = nav.getByRole('button', { name: 'People', exact: true });
  await peopleToggle.focus();
  await page.keyboard.press('Enter');
  await expect(peopleToggle).toHaveAttribute('aria-expanded', 'true');
  await nav.getByRole('link', { name: 'Members', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/members$/);
  await expect(nav.getByRole('link', { name: 'Members', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('button', { name: 'People', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('link', { name: 'Ranks', exact: true })).toBeHidden();
  await expectAccessible(page);

  // A nested page highlights its parent item.
  await page.goto('/admin/members/new');
  await expect(nav.getByRole('link', { name: 'Members', exact: true })).toHaveAttribute('aria-current', 'page');

  // Phone: the menu folds behind one button and nothing scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/admin');
  const menu = nav.getByRole('button', { name: 'Admin menu' });
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(nav.getByRole('button', { name: 'People', exact: true })).toBeHidden();
  await menu.click();
  await expect(nav.getByRole('button', { name: 'People', exact: true })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('add a member through the wizard, stopping and resuming on the way', async ({ page }) => {
  test.setTimeout(120_000);
  await loginAdmin(page);
  await page.goto('/admin/members');
  await page.getByRole('link', { name: 'Add a member' }).click();
  await expect(page).toHaveURL(/\/admin\/members\/new$/);
  await expect(page.getByRole('heading', { name: 'Who they are' })).toBeVisible();
  await expectAccessible(page);

  // Next validates the step and shows inline errors.
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'need fixing' })).toBeVisible();
  await expect(page.getByLabel('First name')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('First name').fill('Riley');
  await page.getByLabel('Last name').fill('Quinn');
  await page.getByLabel('Email (optional)').fill('riley.quinn@example.test');
  await page.getByRole('button', { name: 'Next' }).click();

  // Rank and assignment, then stop. By id: labels follow department terminology, which other specs change.
  await expect(page.getByRole('heading', { name: 'Rank and assignment' })).toBeVisible();
  await page.locator('#add-member-placement-orgUnitId').selectOption({ index: 1 });
  const station = await page.locator('#add-member-placement-orgUnitId').inputValue();
  await page.locator('#add-member-placement-shiftId').selectOption({ label: 'B Shift' });
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('heading', { name: 'Roles' })).toBeVisible();
  await page.getByRole('button', { name: 'Save and exit' }).click();
  await expect(page).toHaveURL(/\/admin\/members$/);

  // Resume where we stopped, with the answers kept.
  await page.goto('/admin/members/new');
  await expect(page.getByRole('status').filter({ hasText: 'Welcome back' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Roles' })).toBeVisible();
  await page.getByRole('button', { name: /Rank and assignment/ }).click();
  await expect(page.locator('#add-member-placement-orgUnitId')).toHaveValue(station);
  await page.getByRole('button', { name: 'Next' }).click(); // -> roles
  await page.getByRole('button', { name: 'Next' }).click(); // -> credentials

  await expect(page.getByRole('heading', { name: 'Credentials' })).toBeVisible();
  await page.getByRole('button', { name: 'Add a credential' }).click();
  await page.getByLabel('Type').selectOption({ index: 1 });
  const credential = (await page.getByLabel('Type').locator('option:checked').textContent())!.trim();
  await page.getByLabel('Issued on').fill('2026-01-15');
  await expect(page.getByText(/^Expires /)).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click();

  // Department fields exist only when another spec created one.
  await expect(page.getByRole('heading', { name: /^(Department fields|Invitation)$/ })).toBeVisible();
  if (await page.getByRole('heading', { name: 'Department fields' }).isVisible()) {
    const badge = page.getByLabel('Badge Number');
    if (await badge.count()) await badge.fill('B-88');
    await page.getByRole('button', { name: 'Next' }).click();
  }

  await expect(page.getByRole('heading', { name: 'Invitation' })).toBeVisible();
  await page.getByLabel('Email a sign-in invitation to riley.quinn@example.test').check();
  await page.getByRole('button', { name: 'Review' }).click();

  await expect(page.getByRole('heading', { name: 'Review and save' })).toBeVisible();
  await expect(page.getByText('Riley Quinn', { exact: true })).toBeVisible();
  await expect(page.getByText('Will be emailed to riley.quinn@example.test')).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Add member' }).click();

  // The wizard is replaced by the done screen; the result is on the member's page and in the list.
  await expect(page.getByRole('status').filter({ hasText: 'Added Riley Quinn' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add member' })).toHaveCount(0);
  await page.getByRole('link', { name: "Open Riley Quinn's page" }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Quinn, Riley');
  await expect(page.getByRole('rowheader', { name: credential })).toBeVisible();
  await page.goto('/admin/members');
  await expect(page.getByRole('row', { name: /Quinn, Riley/ })).toContainText('B Shift');

  // Finished: the next visit starts a fresh wizard.
  await page.goto('/admin/members/new');
  await expect(page.getByRole('heading', { name: 'Who they are' })).toBeVisible();
  await expect(page.getByLabel('First name')).toHaveValue('');
});

test('department setup saves as it goes and shows on the setup overview', async ({ page }) => {
  test.setTimeout(120_000);
  await loginAdmin(page);
  await page.goto('/admin');
  await page.getByRole('link', { name: 'Start department setup' }).click();
  await expect(page).toHaveURL(/\/admin\/setup$/);
  await expect(page.getByRole('heading', { name: 'Department basics' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click(); // saves basics unchanged
  await expect(page.getByRole('heading', { name: 'Modules' })).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click(); // saves modules unchanged

  // Org structure embeds the existing Add unit form; the list updates after it saves.
  await expect(page.getByRole('heading', { name: 'Org structure' })).toBeVisible();
  const add = page.getByRole('form', { name: 'Add org unit' });
  await add.getByLabel('Name').fill('Wizard Station');
  await add.getByRole('button', { name: 'Add unit' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Wizard Station' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('heading', { name: 'Ranks' })).toBeVisible();
  await page.getByRole('button', { name: 'Save and exit' }).click();

  await expect(page).toHaveURL(/\/admin$/);
  const guided = page.getByRole('region', { name: 'Guided department setup' });
  await expect(guided).toContainText('In progress');
  await expect(guided).toContainText('3 steps done');
  await guided.getByRole('link', { name: 'Continue department setup' }).click();
  await expect(page.getByRole('heading', { name: 'Ranks' })).toBeVisible();
});
