import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

export async function expectAccessible(page: Page): Promise<void> {
  // Next.js streams <title> after the page shell; wait for it so axe cannot scan too early.
  // A page that never gets a title still fails here.
  await expect(page).toHaveTitle(/\S/);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious, JSON.stringify(serious.map((v) => [v.id, v.nodes.map((n) => n.target)]), null, 2)).toEqual([]);
}

export async function login(page: Page, email: string, password = 'somadev123!'): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Signs in the seeded admin, re-enrolling TOTP from scratch so tests are order-independent. */
export async function loginAdmin(page: Page): Promise<void> {
  const { sql } = await import('./db');
  await sql`delete from auth.mfa_factors where user_id = (select id from auth.users where email = 'admin@soma.local')`;
  await login(page, 'admin@soma.local');
  await expect(page).toHaveURL(/\/mfa/);
  const secret = (await page.getByTestId('totp-secret').textContent())!.trim();
  const { generateSync } = await import('otplib');
  await page.getByLabel('6-digit code').fill(generateSync({ secret }));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).toHaveURL('/');
}

/** Opens an admin page from the grouped admin sidebar, expanding its group first when it is collapsed. */
export async function openAdminNavItem(page: Page, group: string, item: string): Promise<void> {
  const nav = page.getByRole('navigation', { name: 'Admin' });
  const toggle = nav.getByRole('button', { name: group, exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await nav.getByRole('link', { name: item, exact: true }).click();
}

/**
 * Opens the leave setup wizard (/admin/leave/setup) and presses Next until the step titled `title` shows.
 * The wizard resumes where the department left it, so this works from any saved step before `title`.
 */
export async function openLeaveSetupStep(page: Page, title: 'Leave banks' | 'Leave types' | 'Accrual policies'): Promise<void> {
  await page.goto('/admin/leave/setup');
  const heading = page.locator('#leave-setup-heading');
  await expect(heading).toBeVisible();
  for (let i = 0; i < 3 && (await heading.textContent()) !== title; i++) {
    const before = (await heading.textContent()) ?? '';
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(heading).not.toHaveText(before);
  }
  await expect(heading).toHaveText(title);
}
