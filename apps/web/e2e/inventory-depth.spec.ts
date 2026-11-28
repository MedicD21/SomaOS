import { expect, test } from '@playwright/test';
import { sql } from './db';
import { expectAccessible, loginAdmin } from './helpers';

/**
 * Inventory depth: the inventory setup wizard (items, cabinets with PAR on a unit type, a sealed kit type,
 * a multiple-choice checklist with a daily schedule, maintenance), then a unit inspection whose shortfall
 * opens a supply request, kit verification, a choice answer that needs a comment, and maintenance due.
 */
test('inventory setup wizard, unit inspection, supply request, choice items and maintenance due', async ({ page }) => {
  test.setTimeout(240_000);
  const run = Date.now().toString(36).slice(-5);
  const n = (s: string) => `${s} ${run}`;
  const [t] = await sql<{ id: string }[]>`select id from tenants where slug = 'demo-fire-rescue'`;
  const tenantId = t!.id;
  await sql`update setup_progress set discarded_at = now() where wizard_key = 'inventory-setup' and completed_at is null and discarded_at is null`;
  const [unitType] = await sql<{ id: string }[]>`select id from org_unit_types where tenant_id = ${tenantId} and key = 'station'`;
  const [station] = await sql<{ id: string }[]>`insert into org_units (tenant_id, type_id, name) values (${tenantId}, ${unitType!.id}, ${n('Depth Station')}) returning id`;
  const [type] = await sql<{ id: string }[]>`insert into asset_types (tenant_id, key, label, category) values (${tenantId}, ${`depth_amb_${run}`}, ${n('Depth Ambulance')}, 'apparatus') returning id`;
  const [asset] = await sql<{ id: string }[]>`
    insert into assets (tenant_id, type_id, name, org_unit_id, in_service_date) values (${tenantId}, ${type!.id}, ${n('Depth Medic')}, ${station!.id}, current_date - 60) returning id`;

  await loginAdmin(page);
  await page.goto('/admin/inventory/setup');
  await expect(page.getByRole('heading', { level: 2, name: 'Locations' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click();

  // Items.
  await expect(page.getByRole('heading', { level: 2, name: 'Item catalogue' })).toBeVisible();
  const addItem = page.getByRole('form', { name: 'Add item' });
  await addItem.getByLabel('Name').fill(n('Depth gauze'));
  await addItem.getByLabel('Unit').fill('pack');
  await addItem.getByRole('button', { name: 'Add item' }).click();
  await expect(page.getByRole('list', { name: 'Items' })).toContainText(n('Depth gauze'));
  await page.getByRole('button', { name: 'Next' }).click();

  // Cabinets with PAR, carried by the unit type.
  await expect(page.getByRole('heading', { level: 2, name: 'Unit types and cabinets' })).toBeVisible();
  const cab = page.getByRole('form', { name: 'Add a cabinet type' });
  await cab.getByLabel('Cabinet name').fill(n('Depth Cabinet A'));
  await cab.getByLabel('Item to add').selectOption({ label: `${n('Depth gauze')} (pack)` });
  await cab.getByLabel('PAR', { exact: true }).last().fill('4');
  await cab.getByRole('button', { name: 'Add item', exact: true }).click();
  await expect(cab.getByRole('list', { name: 'Contents' })).toContainText(n('Depth gauze'));
  await cab.getByRole('button', { name: 'Add cabinet' }).click();
  await expect(page.getByRole('list', { name: 'Cabinet types' })).toContainText(n('Depth Cabinet A'));
  const carry = page.getByRole('form', { name: `Cabinets on ${n('Depth Ambulance')}` });
  await carry.getByLabel(n('Depth Cabinet A')).check();
  await carry.getByRole('button', { name: `Save ${n('Depth Ambulance')} cabinets` }).click();
  await expect(carry.getByRole('status')).toHaveText('Cabinets saved');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click();

  // A sealed kit type.
  await expect(page.getByRole('heading', { level: 2, name: 'Kit types' })).toBeVisible();
  const kt = page.getByRole('form', { name: 'Add a kit type' });
  await kt.getByLabel('Kit type name').fill(n('Depth airway bag'));
  await kt.getByLabel('Sealed (record seal numbers)').check();
  await kt.getByLabel('Item to add').selectOption({ label: `${n('Depth gauze')} (pack)` });
  await kt.getByRole('button', { name: 'Add item', exact: true }).click();
  await kt.getByRole('button', { name: 'Add kit type' }).click();
  await expect(page.getByRole('list', { name: 'Kit types' })).toContainText(`${n('Depth airway bag')} (sealed, inspected)`);
  await page.getByRole('button', { name: 'Next' }).click();

  // A checklist with a multiple-choice item: "Low" fails and needs a comment.
  await expect(page.getByRole('heading', { level: 2, name: 'Checklists' })).toBeVisible();
  const cl = page.getByRole('form', { name: 'Add checklist' });
  await cl.getByLabel('Name').fill(n('Depth daily'));
  await cl.getByLabel('For asset type').selectOption({ label: n('Depth Ambulance') });
  await cl.getByLabel('Item 1', { exact: true }).fill('Fuel');
  await cl.getByLabel('Answer').selectOption('choice');
  await cl.getByLabel('Option 1', { exact: true }).fill('Full');
  await cl.getByLabel('Option 2', { exact: true }).fill('Low');
  await cl.getByRole('button', { name: 'Add checklist' }).click();
  await expect(page.getByRole('list', { name: 'Checklists' })).toContainText(n('Depth daily'));
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Next' }).click();

  // Daily on the unit type.
  await expect(page.getByRole('heading', { level: 2, name: 'Checklist schedules' })).toBeVisible();
  const sch = page.getByRole('form', { name: 'Schedule a checklist' });
  await sch.getByLabel('Checklist').selectOption({ label: n('Depth daily') });
  await sch.getByLabel('Unit type').selectOption({ label: n('Depth Ambulance') });
  await sch.getByRole('button', { name: 'Save schedule' }).click();
  await expect(page.getByRole('list', { name: 'Checklist schedules' })).toContainText(`${n('Depth daily')} on ${n('Depth Ambulance')}: every day`);
  await page.getByRole('button', { name: 'Next' }).click();

  // Maintenance every 30 days.
  await expect(page.getByRole('heading', { level: 2, name: 'Maintenance' })).toBeVisible();
  const mt = page.getByRole('form', { name: 'Add a maintenance type' });
  await mt.getByLabel('Name').fill(n('Depth PM'));
  await mt.getByRole('button', { name: 'Add maintenance type' }).click();
  await expect(page.getByRole('list', { name: 'Maintenance types' })).toContainText(n('Depth PM'));
  const ms = page.getByRole('form', { name: 'Schedule maintenance' });
  await ms.getByLabel('Asset type').selectOption({ label: n('Depth Ambulance') });
  await ms.getByLabel('Maintenance', { exact: true }).selectOption({ label: n('Depth PM') });
  await ms.getByLabel('Every how many days').fill('30');
  await ms.getByRole('button', { name: 'Save schedule' }).click();
  await expect(page.getByRole('list', { name: 'Maintenance schedules' })).toContainText(`${n('Depth PM')} on ${n('Depth Ambulance')}: every 30 days`);
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Finish inventory setup' }).click();
  await expect(page.getByText('Inventory setup is complete.')).toBeVisible();

  // A kit on the unit.
  await page.goto('/inventory/kits');
  const addKit = page.getByRole('form', { name: 'Add a kit' });
  await addKit.getByLabel('Kit type').selectOption({ label: n('Depth airway bag') });
  await addKit.getByLabel('On unit').selectOption({ label: n('Depth Medic') });
  await addKit.getByLabel('Seal number (if sealed)').fill('S-1');
  await addKit.getByRole('button', { name: 'Add kit' }).click();
  await expect(page.getByRole('list', { name: 'Kits' })).toContainText(`on ${n('Depth Medic')}`);
  await expectAccessible(page);

  // The scheduled checklist is due; the unit inspection counts the cabinet.
  await page.goto('/checks');
  await expect(page.getByRole('list', { name: 'Checks due' })).toContainText(`${n('Depth daily')} · ${n('Depth Medic')}`);
  await page.getByRole('link', { name: `Inspect ${n('Depth Medic')}` }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Inspect ${n('Depth Medic')}`);
  const count = page.getByRole('form', { name: `Check ${n('Depth Cabinet A')}` });
  await count.getByLabel(`On hand: ${n('Depth gauze')}`).fill('1');
  await count.getByLabel('Lot (optional)').fill('L9');
  await count.getByRole('button', { name: `Submit ${n('Depth Cabinet A')}` }).click();
  await expect(count.getByRole('status')).toContainText('1 item(s) below PAR, a supply request was opened');
  const verify = page.getByRole('form', { name: `Verify ${n('Depth airway bag')}` });
  await verify.getByLabel('Seal number you see').fill('S-2');
  await verify.getByRole('button', { name: `Verify ${n('Depth airway bag')}` }).click();
  await expect(verify.getByRole('alert')).toContainText('does not match');
  await verify.getByLabel('Seal number you see').fill('S-1');
  await verify.getByRole('button', { name: `Verify ${n('Depth airway bag')}` }).click();
  await expect(verify.getByRole('status')).toHaveText('Kit verified');
  await expectAccessible(page);

  // The multiple-choice answer "Low" needs a comment.
  await page.getByRole('link', { name: `Start ${n('Depth daily')}` }).click();
  const run1 = page.getByRole('form', { name: `Complete ${n('Depth daily')}` });
  await run1.getByLabel('Fuel', { exact: true }).selectOption({ label: 'Low' });
  await run1.getByRole('button', { name: 'Submit check' }).click();
  await expect(run1.getByRole('alert')).toContainText('Add a comment for "Low": Fuel');
  await run1.getByLabel('Comment for Fuel').fill('Captain notified');
  await expectAccessible(page);
  await run1.getByRole('button', { name: 'Submit check' }).click();
  await expect(run1.getByRole('status')).toHaveText('Check recorded');
  await page.goto('/checks');
  await expect(page.getByRole('list', { name: 'Recent checks' }).locator(':scope > li').first()).toContainText('Fuel: Low (Captain notified)');
  // The list disappears when nothing is due, so check the whole "Due now" section.
  await expect(page.locator('section[aria-labelledby="due"]')).not.toContainText(n('Depth Medic'));

  // The shortfall is a supply request; filling it closes it.
  await page.goto('/inventory');
  const requests = page.getByRole('list', { name: 'Supply requests' });
  const req = requests.locator(':scope > li', { hasText: n('Depth Medic') });
  await expect(req).toContainText(`${n('Depth gauze')}: 3 pack`);
  await req.getByRole('button', { name: 'Save' }).click();
  // A filled request leaves the open list.
  await expect(req).toHaveCount(0);

  // Maintenance never recorded since the asset went in service 60 days ago is overdue.
  await page.goto('/assets');
  await expect(page.getByRole('list', { name: 'Maintenance due' })).toContainText(`${n('Depth Medic')}: ${n('Depth PM')}`);
  await page.goto(`/assets/${asset!.id}`);
  const rec = page.getByRole('form', { name: 'Record maintenance' });
  await rec.getByLabel('What was done').selectOption({ label: n('Depth PM') });
  await rec.getByRole('button', { name: 'Record maintenance' }).click();
  await expect(rec.getByRole('status')).toHaveText('Maintenance recorded');
  await page.goto('/assets');
  // Done today with a 30-day interval: no longer overdue, due again within the 30-day window.
  const pm = page.getByRole('list', { name: 'Maintenance due' }).locator(':scope > li', { hasText: n('Depth Medic') });
  await expect(pm).toContainText('last done');
  await expect(pm).toContainText('Due soon');

  // Overview pages list what the wizard set up.
  await page.goto('/admin/inventory');
  await expect(page.getByRole('list', { name: 'Cabinet types' })).toContainText(`on ${n('Depth Ambulance')}`);
  await expectAccessible(page);
});
