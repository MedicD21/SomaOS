import { expect, test } from '@playwright/test';
import { sql } from './db';
import { expectAccessible, loginAdmin } from './helpers';

// This spec owns members named "Trader" and the demo department's trade rules (other specs expect none).
let dates: { a: string; b: string };

async function cleanup() {
  await sql`delete from shift_assignments where member_id in (select id from members where last_name = 'Trader')`;
  await sql`delete from members where last_name = 'Trader'`;
  await sql`delete from seats where label = 'Trader seat'`;
  await sql`delete from trade_rule_banks`;
  await sql`delete from trade_rules`;
  await sql`update setup_progress set discarded_at = now()
            where wizard_key = 'trade-rules' and completed_at is null and discarded_at is null`;
}

test.beforeAll(async () => {
  await cleanup();
  const [t] = await sql<{ id: string; tz: string }[]>`select id, timezone as tz from tenants where name = 'Demo Fire Rescue'`;
  const [unit] = await sql<{ id: string }[]>`select id from org_units where tenant_id = ${t!.id} and status = 'active' order by path limit 1`;
  const [seat] = await sql<{ id: string }[]>`insert into seats (tenant_id, org_unit_id, label) values (${t!.id}, ${unit!.id}, 'Trader seat') returning id`;
  const add = async (first: string, offset: number) => {
    const [m] = await sql<{ id: string }[]>`
      insert into members (tenant_id, first_name, last_name, employee_number, employment_type)
      values (${t!.id}, ${first}, 'Trader', ${`TR-${first}`}, 'career_full_time') returning id`;
    await sql`insert into shift_assignments (tenant_id, member_id, seat_id, during, type, source)
              values (${t!.id}, ${m!.id}, ${seat!.id},
                tstzrange(((current_date + ${offset}::int)::timestamp + time '07:00') at time zone ${t!.tz},
                          ((current_date + ${offset}::int)::timestamp + time '19:00') at time zone ${t!.tz}),
                'regular', 'manual')`;
  };
  await add('Tia', 200);
  await add('Tom', 205);
  const [d] = await sql<{ a: string; b: string }[]>`select (current_date + 200)::text as a, (current_date + 205)::text as b`;
  dates = d!;
});

test.afterAll(cleanup);

test('trade rules wizard: switch on a payback window, preview a trade, save, and read the rules back', async ({ page }) => {
  test.setTimeout(120_000);
  await loginAdmin(page);
  await page.goto('/admin/scheduling/trades');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Trades');
  await expect(page.getByText('No trade rules are set')).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('link', { name: 'Set up trade rules step by step' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Who may trade' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click();

  // Payback: switching the rule on requires the number of days.
  await expect(page.getByRole('heading', { level: 2, name: 'Paying a trade back' })).toBeVisible();
  await page.getByLabel('Limit how long a trade may take to pay back').check();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Enter the number of days').first()).toBeVisible();
  await page.getByLabel('Pay back within (days)').fill('3');
  await page.getByRole('button', { name: 'Next' }).click();

  for (const title of ['Hours in a row', 'Same-day trades', 'Which shifts', 'No-shows', 'Overtime']) {
    await expect(page.getByRole('heading', { level: 2, name: title })).toBeVisible();
    await page.getByRole('button', { name: 'Next' }).click();
  }

  // Live preview with the draft rules.
  await expect(page.getByRole('heading', { level: 2, name: 'Try it' })).toBeVisible();
  await page.getByLabel('Member A (gives a shift away)').selectOption({ label: 'Trader, Tia' });
  await page.getByLabel("Date of member A's shift").fill(dates.a);
  await page.getByLabel('Member B (works it)').selectOption({ label: 'Trader, Tom' });
  await page.getByLabel(/Date member A pays it back/).fill(dates.b);
  await expect(page.getByText('Not allowed under these rules.')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/The two shifts are 5 days apart; trades must be paid back within 3 days/)).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByText('3 days')).toBeVisible();
  await page.getByRole('button', { name: 'Save trade rules' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Trade rules saved' })).toBeVisible();

  await page.goto('/admin/scheduling/trades');
  await expect(page.getByText('A trade must be paid back within 3 days: the two shifts can be at most 3 days apart.')).toBeVisible();

  // Phone width: nothing scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/admin/scheduling/trades/setup');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
