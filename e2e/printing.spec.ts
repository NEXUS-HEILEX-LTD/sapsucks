import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signUpPath } from './invite';

/**
 * Only a browser decides where the pages of a printed document break. This prints a long quote of a
 * new company; the PDFs land in test-results/screens so people can look at them.
 */

const run = randomUUID().slice(0, 8);
const LINES = 40;

/** Chromium writes one page object for each page of a PDF. */
const pageCount = (pdf: Buffer) => pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length ?? 0;

test('a company enters its details and prints a long quote', async ({ page, context }) => {
  const problems: string[] = [];
  context.on('weberror', (error) => problems.push(error.error().message));

  await page.goto(signUpPath(1));
  await page.locator('input[autocomplete="name"]').fill('Robin Owner');
  await page.locator('input[autocomplete="email"]').fill(`robin-${run}@example.com`);
  await page.locator('input[autocomplete="organization"]').fill('Brightline Printing');
  await page.locator('input[autocomplete="new-password"]').nth(0).fill(`Print-Password-${run}!`);
  await page.locator('input[autocomplete="new-password"]').nth(1).fill(`Print-Password-${run}!`);
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Save your owner recovery code' })).toBeVisible();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue to dashboard' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  await test.step('see the settings in effect and add the company details', async () => {
    await page.goto('/administration/organization');
    await expect(page.getByLabel('Organization name *')).toHaveValue('Brightline Printing');
    await expect(page.getByLabel('Time zone *')).toHaveValue('UTC');
    await page.getByLabel('Street', { exact: true }).fill('1 Pier Road');
    await page.getByLabel('City', { exact: true }).fill('Portsmouth');
    await page.getByLabel('Tax ID', { exact: true }).fill('US-123');
    await page.getByLabel('Payment instructions').fill('Example Bank\nAccount 42');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('status')).toContainText('Settings saved');
  });

  await test.step('write a quote with many lines', async () => {
    await page.goto('/inventory/products');
    await page.getByRole('button', { name: 'New product' }).first().click();
    await page.locator('#resource-sku').fill('LAMP-01');
    await page.locator('#resource-name').fill('Desk lamp');
    await page.getByRole('button', { name: 'Create product' }).last().click();
    await expect(page.getByRole('row').filter({ hasText: 'LAMP-01' })).toBeVisible();
    await page.goto('/sales/customers');
    await page.getByRole('button', { name: 'New customer' }).first().click();
    await page.locator('#resource-name').fill('Harbor Hotel');
    await page.getByRole('button', { name: 'Create customer' }).last().click();
    await expect(page.getByRole('row').filter({ hasText: 'Harbor Hotel' })).toBeVisible();

    await page.goto('/sales/quotes');
    await page.getByRole('button', { name: 'New quote' }).first().click();
    const form = page.getByRole('dialog');
    await form.locator('#resource-customerId').selectOption({ label: 'Harbor Hotel' });
    await form.locator('#resource-notes').fill('Prices hold for 30 days.');
    for (let line = 0; line < LINES; line += 1) {
      if (line > 0) await form.getByRole('button', { name: 'Add line' }).click();
      await form.locator(`#line-${line}-productId`).selectOption({ label: 'Desk lamp · LAMP-01' });
      await form.locator(`#line-${line}-quantity`).fill(String(line + 1));
      await form.locator(`#line-${line}-unitPrice`).fill('25');
    }
    await form.getByRole('button', { name: 'Create quote' }).click();
    await expect(form).toBeHidden();
  });

  await test.step('print it as a draft, and again once it is sent', async () => {
    const row = page.getByRole('row').filter({ hasText: 'Harbor Hotel' });
    const printPage = async () => {
      const opened = context.waitForEvent('page');
      await row.getByRole('link', { name: 'Print' }).click();
      const print = await opened;
      await expect(print.getByRole('heading', { level: 1 })).toHaveText('Quote QT-000001');
      return print;
    };

    const draft = await printPage();
    await expect(draft).toHaveTitle('QT-000001 DRAFT');
    await expect(draft.getByRole('article')).toContainText('This quote has not been sent');
    await draft.screenshot({ path: 'test-results/screens/13-print-page.png' });
    await draft.setViewportSize({ width: 390, height: 844 });
    expect(await draft.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await draft.screenshot({ path: 'test-results/screens/13-print-page-phone.png', fullPage: true });
    expect(pageCount(await draft.pdf({ path: 'test-results/screens/13-quote-draft-a4.pdf', format: 'A4' }))).toBeGreaterThan(1);
    await draft.close();

    await row.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(row).toContainText(/sent/i);
    const sent = await printPage();
    await expect(sent).toHaveTitle('QT-000001');
    expect(pageCount(await sent.pdf({ path: 'test-results/screens/13-quote-letter.pdf', format: 'Letter' }))).toBeGreaterThan(1);

    // On paper there is the document, and nothing of the page around it.
    await sent.emulateMedia({ media: 'print' });
    await expect(sent.getByRole('article')).toBeVisible();
    await expect(sent.getByRole('link', { name: 'Back to quotes' })).toBeHidden();
    await expect(sent.getByRole('button', { name: 'Print or save as PDF' })).toBeHidden();
  });

  expect(problems).toEqual([]);
});
