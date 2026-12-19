import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { signUpPath } from './invite';

/**
 * A company moves in from another system, through the real UI: it imports its customers, vendors and
 * products from CSV files, then what was open and in stock on its cut-over date, compares the trial
 * balance and moves what is left to equity. Screenshots land in test-results/screens.
 */

const run = randomUUID().slice(0, 8);
const DAY = 86_400_000;
const today = new Date();
/** The last day of last month, in the time zone of the new organization (UTC). */
const cutOver = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
const day = (offset: number) => new Date(cutOver.getTime() + offset * DAY).toISOString().slice(0, 10);

async function shot(page: Page, name: string, fullPage = true) {
  await page.screenshot({ path: `test-results/screens/${name}.png`, fullPage });
}

const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text }).first();
const step = (page: Page, title: string) => page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: title, exact: true }) });

/** Opens a list page's create form, fills in fields by their id, and saves it. */
async function create(page: Page, path: string, button: string, fields: Record<string, string>, check?: string) {
  await page.goto(path);
  await page.getByRole('button', { name: `New ${button}` }).first().click();
  const form = page.getByRole('dialog');
  for (const [field, value] of Object.entries(fields)) await form.locator(`#resource-${field}`).fill(value);
  if (check) await form.locator(`#resource-${check}`).check();
  await form.getByRole('button', { name: `Create ${button}` }).click();
  await expect(form).toBeHidden();
}

/** Gives the import page a file as a spreadsheet saves it: with semicolons and a byte-order mark. Returns its size. */
async function chooseFile(page: Page, name: string, rows: string[][]): Promise<number> {
  const buffer = Buffer.from(`\uFEFF${rows.map((cells) => cells.join(';')).join('\r\n')}\r\n`);
  await page.getByLabel('Choose a CSV file').setInputFiles({ name, mimeType: 'text/csv', buffer });
  await expect(page.getByText(name)).toBeVisible();
  return buffer.length;
}

/** Pastes cells as they are copied from a spreadsheet: separated by tabs. */
async function pasteCells(page: Page, rows: string[][]) {
  await page.getByLabel('Cells from your spreadsheet').fill(rows.map((cells) => cells.join('\t')).join('\n'));
}

async function checkAndImport(page: Page, records: string, screenshot?: string) {
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText(`No problems found in ${records}`)).toBeVisible();
  if (screenshot) await shot(page, screenshot);
  await page.getByRole('button', { name: `Import ${records}` }).click();
  await expect(page.getByRole('status')).toContainText('imported');
}

/** Picks the option with the given text. The options come from the server. */
async function choose(select: Locator, text: string) {
  const option = select.locator('option', { hasText: text }).first();
  await expect(option).toBeAttached();
  await select.selectOption((await option.getAttribute('value'))!);
}

/** Follows the link of a step to a new journal entry with two lines, and posts it. */
async function postJournal(page: Page, from: string, description: string, date: string, debit: string, credit: string, amount: string) {
  await page.goto('/finance/opening-balances');
  await step(page, from).getByRole('link', { name: 'journal entry' }).click();
  const form = page.getByRole('dialog');
  await expect(form.getByRole('heading', { name: 'New journal entry' })).toBeVisible();
  await form.locator('#resource-date').fill(date);
  await form.locator('#resource-description').fill(description);
  await form.getByRole('button', { name: 'Add line' }).click();
  await choose(form.locator('#line-0-accountId'), debit);
  await form.locator('#line-0-debit').fill(amount);
  await choose(form.locator('#line-1-accountId'), credit);
  await form.locator('#line-1-credit').fill(amount);
  await form.getByRole('button', { name: 'Create journal entry' }).click();
  await expect(form).toBeHidden();
  await row(page, description).getByRole('button', { name: 'Post' }).click();
  await expect(row(page, description)).toContainText(/posted/i);
}

test('a company moves in from another system with CSV files', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  page.on('console', (message) => {
    // Asking for a session while signed out is refused, and browsers log that as an error.
    if (message.type() === 'error' && !/status of 401/.test(message.text())) problems.push(`console: ${message.text()}`);
  });
  page.on('dialog', (dialog) => dialog.accept());

  await test.step('sign up and prepare a warehouse and a price list', async () => {
    await page.goto(signUpPath(2));
    await page.locator('input[autocomplete="name"]').fill('Morgan Owner');
    await page.locator('input[autocomplete="email"]').fill(`morgan-${run}@example.com`);
    await page.locator('input[autocomplete="organization"]').fill('Brightline Lamps');
    await page.locator('input[autocomplete="new-password"]').nth(0).fill(`Moving-Password-${run}!`);
    await page.locator('input[autocomplete="new-password"]').nth(1).fill(`Moving-Password-${run}!`);
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Continue to dashboard' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await create(page, '/inventory/warehouses', 'warehouse', { code: 'MAIN', name: 'Main warehouse' }, 'isDefault');
    await create(page, '/sales/pricing', 'price list', { name: 'Standard prices' }, 'isDefault');
  });

  await test.step('find the problems in a file before anything is saved', async () => {
    await page.goto('/sales/customers');
    await page.getByRole('main').getByRole('link', { name: 'Import' }).click();
    await expect(page.getByRole('heading', { name: 'Import from a spreadsheet' })).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download the template' }).click();
    expect((await download).suggestedFilename()).toBe('customers-template.csv');

    await chooseFile(page, 'customers.csv', [
      ['Email', 'Name', 'Billing city', 'Fax'],
      ['accounts@harbor.example', 'Harbor Hotel', 'Portsmouth', ''],
      ['not an address', 'Pier Cafe', 'Portsmouth', ''],
      ['', '', 'Dayton', ''],
      ['', 'Harbor Hotel', 'Dayton', ''],
    ]);
    await page.getByRole('button', { name: 'Check the file' }).click();
    const list = page.getByRole('region', { name: 'Problems' });
    await expect(list).toContainText('3 problems to solve. Nothing has been imported.');
    await expect(list.getByRole('row').filter({ hasText: '“not an address” is not an email address' })).toContainText('3');
    await expect(page.getByText('Columns that are not known are left out: “Fax”')).toBeVisible();
    await shot(page, '15-import-problems');
  });

  await test.step('import customers, vendors and products', async () => {
    await chooseFile(page, 'customers-corrected.csv', [
      ['Email', 'Name', 'Billing city'],
      ['accounts@harbor.example', 'Harbor Hotel', 'Portsmouth'],
      ['cafe@pier.example', 'Pier Cafe', 'Portsmouth'],
    ]);
    await checkAndImport(page, '2 customers', '15-import-checked');
    await shot(page, '15-import-done');
    await page.getByRole('link', { name: 'See them' }).click();
    await expect(row(page, 'Pier Cafe')).toContainText('cafe@pier.example');

    await page.goto('/administration/import?kind=vendors');
    await pasteCells(page, [['Code', 'Name', 'Payment terms'], ['V-100', 'Lumen Works', 'Net 30']]);
    await checkAndImport(page, '1 vendor');
    await page.goto('/administration/import?kind=products');
    await pasteCells(page, [['SKU', 'Name', 'Price'], ['LAMP-01', 'Desk lamp', '29.90'], ['BULB-01', 'Bulb', '2.50']]);
    await checkAndImport(page, '2 products');
  });

  await test.step('choose the cut-over date and import what was open and in stock', async () => {
    await page.goto('/finance/opening-balances');
    await page.getByLabel('Cut-over date *').fill(day(0));
    await page.getByRole('button', { name: 'Save date' }).click();
    await expect(step(page, 'Open customer invoices').getByRole('link', { name: 'Import from a spreadsheet' })).toBeVisible();

    await step(page, 'Open customer invoices').getByRole('link', { name: 'Import from a spreadsheet' }).click();
    await chooseFile(page, 'open-invoices.csv', [
      ['Customer', 'Invoice number', 'Invoice date', 'Due date', 'Open amount'],
      ['Harbor Hotel', 'INV-000001', day(-60), day(-30), '1200.50'],
      ['cafe@pier.example', '2042', day(-10), day(20), '99.50'],
    ]);
    await checkAndImport(page, '2 open invoices', '16-import-open-invoices');
    await page.goto('/administration/import?kind=openingBills');
    await pasteCells(page, [['Vendor', 'Bill number', 'Bill date', 'Due date', 'Open amount'], ['Lumen Works', 'LW-5001', day(-20), day(10), '800']]);
    await checkAndImport(page, '1 open bill');
    await page.goto('/administration/import?kind=openingStock');
    await pasteCells(page, [['SKU', 'Warehouse', 'Quantity', 'Unit cost'], ['LAMP-01', 'MAIN', '40', '12.5'], ['BULB-01', 'MAIN', '100', '0.75']]);
    await checkAndImport(page, '2 stock entries');
  });

  await test.step('undo a mistake and enter it again by hand', async () => {
    await page.goto('/finance/opening-balances');
    const bills = step(page, 'Open vendor bills');
    await expect(bills).toContainText('1 bill, $800.00');
    await bills.getByRole('button', { name: 'Show what was entered' }).click();
    await bills.getByRole('row').filter({ hasText: 'LW-5001' }).getByRole('button', { name: 'Undo' }).click();
    await expect(bills).toContainText('None entered');

    await bills.getByRole('button', { name: 'New opening bill' }).click();
    const form = page.getByRole('dialog');
    await form.locator('#resource-vendorId').selectOption({ label: 'Lumen Works · V-100' });
    for (const [field, value] of Object.entries({ billNumber: 'LW-5001', amount: '750', issueDate: day(-20), dueDate: day(10) })) {
      await form.locator(`#resource-${field}`).fill(value);
    }
    await shot(page, '16-opening-bill-form', false);
    await form.getByRole('button', { name: 'Create opening bill' }).click();
    await expect(bills).toContainText('1 bill, $750.00');
  });

  await test.step('enter the bank balance, compare, and move what is left to equity', async () => {
    await postJournal(page, 'Everything else', 'Bank balance brought over', day(0), '1000', '3900', '5000');
    await page.goto('/finance/opening-balances');
    const balances = page.getByRole('table', { name: 'Trial balance' });
    // 5,000 in the bank, 1,300 receivable and 575 of stock, less 750 payable.
    await expect(balances.getByRole('row').filter({ hasText: '3900 Opening Balances' })).toContainText('$6,125.00');
    const last = step(page, 'Move what is left to equity');
    await expect(last).toContainText('$6,125.00 left');
    await step(page, 'Open customer invoices').getByRole('button', { name: 'Show what was entered' }).click();
    await expect(row(page, 'INV-000001')).toContainText('$1,200.50');
    await shot(page, '17-opening-balances');

    await postJournal(page, 'Move what is left to equity', 'Opening balances moved to equity', day(0), '3900', '3000', '6125');
    await page.goto('/finance/opening-balances');
    await expect(last).toContainText('Nothing is left, so this is done.');
    await shot(page, '17-opening-balances-done');
  });

  await test.step('work with an opening invoice like any other, but do not print it', async () => {
    await page.goto('/sales/invoices');
    await expect(row(page, 'INV-000001')).toContainText('Opening balance');
    await expect(row(page, 'INV-000001').getByRole('link', { name: 'Print' })).toHaveCount(0);
    await shot(page, '18-opening-invoices');
    await row(page, 'INV-000001').getByRole('button', { name: 'View' }).click();
    await expect(page.getByRole('dialog')).toContainText('Harbor Hotel');
    await shot(page, '18-opening-invoice-details', false);
    await page.goto('/sales/invoices/INV-000001/print');
    await expect(page.getByRole('heading', { name: 'Invoice INV-000001 cannot be printed here' })).toBeVisible();
    await shot(page, '18-opening-invoice-print');

    await page.goto('/finance/payments');
    await page.getByRole('button', { name: 'Receive customer payment' }).first().click();
    const form = page.getByRole('dialog');
    await choose(form.locator('#payment-partner'), 'Harbor Hotel');
    await form.getByRole('spinbutton').first().fill('1200.50');
    await form.getByRole('button', { name: 'Allocate oldest first' }).click();
    await form.getByRole('button', { name: 'Record payment' }).click();
    await expect(form).toBeHidden();
    await page.goto('/sales/invoices');
    await expect(row(page, 'INV-000001')).toContainText(/paid/i);

    // It has no lines to credit, but it can be written off, from the day it was brought over.
    await expect(row(page, '2042').getByRole('button', { name: 'Credit', exact: true })).toHaveCount(0);
    await row(page, '2042').getByRole('button', { name: 'Write off', exact: true }).click();
    await expect(form.getByLabel('Date *')).toHaveAttribute('min', day(0));
    await choose(form.getByLabel('Expense account *'), '5100');
    await form.getByLabel('Reason *').fill('Closed for good');
    await shot(page, '18-opening-invoice-write-off', false);
    await form.getByRole('button', { name: 'Write off' }).click();
    await expect(form).toBeHidden();
    await expect(row(page, '2042')).toContainText(/written off/i);
  });

  await test.step('find the books in balance, and no sales in the reports', async () => {
    await page.goto('/finance/reports');
    await page.getByRole('button', { name: /^Ledger reconciliation/ }).click();
    await expect(page.getByRole('cell', { name: 'Balanced', exact: true })).toHaveCount(3);
    await page.getByRole('button', { name: /^Sales summary/ }).click();
    await expect(page.getByRole('heading', { name: 'Sales summary', level: 2 })).toBeVisible();
    await expect(page.getByLabel('Loading records')).toHaveCount(0);
    await expect(page.getByText('INV-000001')).toHaveCount(0);
    await page.getByRole('button', { name: /^Inventory valuation/ }).click();
    await expect(row(page, 'LAMP-01')).toContainText('$500.00');
  });

  await test.step('import a full file', async () => {
    await page.goto('/administration/import?kind=customers');
    const rows = Array.from({ length: 5_000 }, (_, index) => [
      `Hotel and Restaurant ${randomUUID()}`, `customer-${index + 1}-${run}@example.com`, `${index + 1} ${randomUUID()} Street`,
      'Portsmouth', `${randomUUID()} ${randomUUID()}`,
    ]);
    const size = await chooseFile(page, 'all-customers.csv', [['Name', 'Email', 'Billing street', 'Billing city', 'Notes'], ...rows]);
    // More than the proxy accepts in one request. It arrives because the page compresses it.
    expect(size).toBeGreaterThan(1024 * 1024);
    await checkAndImport(page, '5,000 customers');
    await page.getByRole('link', { name: 'See them' }).click();
    await expect(page.getByText('5,002 customers')).toBeVisible();
  });

  await test.step('read both pages on a phone', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [path, name] of [['/finance/opening-balances', 'opening-balances'], ['/administration/import?kind=openingInvoices', 'import']]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByLabel('Loading records')).toHaveCount(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await shot(page, `19-phone-${name}`);
      expect.soft(overflow, `${path} scrolls sideways on a phone`).toBeLessThanOrEqual(0);
    }
  });

  expect(problems).toEqual([]);
});
