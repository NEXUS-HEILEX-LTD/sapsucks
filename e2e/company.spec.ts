import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { signUpPath } from './invite';

/**
 * One company's first day, through the real UI: sign up, buy stock, sell some of it, get paid, read
 * the reports, then lose the password and recover the account, and in the end take the data along
 * and close the organization. Screenshots of every screen land in test-results/screens so people
 * can look at them.
 */

const run = randomUUID().slice(0, 8);
const owner = { name: 'Riley Owner', email: `riley-${run}@example.com`, password: `First-Password-${run}!`, next: `Second-Password-${run}!` };

async function shot(page: Page, name: string, fullPage = true) {
  await page.screenshot({ path: `test-results/screens/${name}.png`, fullPage });
}

/** Opens a list page's create form and returns it. */
async function openForm(page: Page, path: string, button: string | RegExp): Promise<Locator> {
  await page.goto(path);
  await page.getByRole('button', { name: button }).first().click();
  const form = page.getByRole('dialog');
  await expect(form).toBeVisible();
  return form;
}

async function save(form: Locator, button: string | RegExp) {
  await form.getByRole('button', { name: button }).click();
  await expect(form).toBeHidden();
}

/** Picks the option whose text contains the given text; pickers load their options from the server. */
async function choose(select: Locator, text: string) {
  const option = select.locator('option', { hasText: text }).first();
  await expect(option).toBeAttached();
  await select.selectOption((await option.getAttribute('value'))!);
}

function row(page: Page, text: string | RegExp): Locator {
  return page.getByRole('row').filter({ hasText: text }).first();
}

/** Runs row actions one after the other, waiting until each one is replaced by the next state. */
async function act(page: Page, rowText: string | RegExp, action: string, status: string | RegExp) {
  await row(page, rowText).getByRole('button', { name: action, exact: true }).click();
  await expect(row(page, rowText)).toContainText(status);
}

async function signIn(page: Page, password: string) {
  await page.goto('/login');
  await page.locator('#email').fill(owner.email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function signOut(page: Page) {
  await page.locator('button[aria-haspopup="menu"]').click();
  await page.getByText('Sign out', { exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
}

test('a company signs up, trades, reports and recovers its account', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  page.on('console', (message) => {
    // A browser logs every refused request as an error. Asking for a session while signed out and
    // signing in to a closed organization are expected.
    const expected = /status of 401/.test(message.text()) || message.location().url.includes('/auth.login');
    if (message.type() === 'error' && !expected) problems.push(`console: ${message.text()}`);
  });
  page.on('dialog', (dialog) => dialog.accept(dialog.type() === 'prompt' ? 'Browser test' : undefined));
  let recoveryCode = '';

  await test.step('sign up and save the recovery code', async () => {
    await page.goto('/');
    await shot(page, '01-landing');
    await page.goto(signUpPath(0));
    await page.locator('input[autocomplete="name"]').fill(owner.name);
    await page.locator('input[autocomplete="email"]').fill(owner.email);
    await page.locator('input[autocomplete="organization"]').fill('Brightline Supply');
    await page.locator('input[autocomplete="new-password"]').nth(0).fill(owner.password);
    await page.locator('input[autocomplete="new-password"]').nth(1).fill(owner.password);
    await shot(page, '02-register');
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await expect(page.getByRole('heading', { name: 'Save your owner recovery code' })).toBeVisible();
    recoveryCode = (await page.locator('code').innerText()).trim();
    expect(recoveryCode.length).toBeGreaterThanOrEqual(32);
    await expect(page.getByRole('button', { name: 'Continue to dashboard' })).toBeDisabled();
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Continue to dashboard' }).click();
    await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening), Riley/ })).toBeVisible();
    await shot(page, '03-dashboard-empty');
  });

  await test.step('stay signed in after a reload', async () => {
    await page.reload();
    await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening), Riley/ })).toBeVisible();
  });

  await test.step('set up a warehouse, a product, a customer and a vendor', async () => {
    let form = await openForm(page, '/inventory/warehouses', 'New warehouse');
    await form.locator('#resource-code').fill('MAIN');
    await form.locator('#resource-name').fill('Main warehouse');
    await form.locator('#resource-isDefault').check();
    await save(form, 'Create warehouse');
    await expect(row(page, 'Main warehouse')).toBeVisible();

    form = await openForm(page, '/inventory/products', 'New product');
    await form.locator('#resource-sku').fill('LAMP-01');
    await form.locator('#resource-name').fill('Desk lamp');
    await form.locator('#resource-cost').fill('12.5');
    await form.locator('#resource-reorderLevel').fill('5');
    await shot(page, '04-product-form', false);
    await save(form, 'Create product');
    await expect(row(page, 'LAMP-01')).toBeVisible();

    form = await openForm(page, '/sales/customers', 'New customer');
    await form.locator('#resource-name').fill('Harbor Hotel');
    await form.locator('#resource-email').fill('accounts@harbor.example');
    await form.locator('#resource-billingAddress-street').fill('1 Pier Road');
    await form.locator('#resource-billingAddress-city').fill('Portsmouth');
    await save(form, 'Create customer');

    form = await openForm(page, '/purchasing/vendors', 'New vendor');
    await form.locator('#resource-code').fill('V-100');
    await form.locator('#resource-name').fill('Lumen Works');
    await save(form, 'Create vendor');
  });

  await test.step('buy ten lamps, receive them, enter the bill and pay it', async () => {
    let form = await openForm(page, '/purchasing/purchase-orders', 'New purchase order');
    await choose(form.locator('#resource-vendorId'), 'Lumen Works');
    await choose(form.locator('#resource-warehouseId'), 'Main warehouse');
    await choose(form.locator('#line-0-productId'), 'Desk lamp');
    await form.locator('#line-0-quantity').fill('10');
    await form.locator('#line-0-unitCost').fill('12.5');
    await save(form, 'Create purchase order');
    await act(page, 'Lumen Works', 'Submit', /pending/i);
    await act(page, 'Lumen Works', 'Approve', /approved/i);
    await act(page, 'Lumen Works', 'Send', /sent/i);

    form = await openForm(page, '/purchasing/receipts', 'New goods receipt');
    await choose(form.locator('#resource-orderId'), 'Lumen Works');
    await form.getByRole('button', { name: /Use all 1 open line/ }).click();
    await expect(form.locator('#line-0-quantity')).toHaveValue('10');
    await save(form, 'Create goods receipt');
    await expect(row(page, 'Main warehouse')).toBeVisible();

    form = await openForm(page, '/purchasing/bills', 'New vendor bill');
    await choose(form.locator('#resource-vendorId'), 'Lumen Works');
    await choose(form.locator('#resource-orderId'), 'Lumen Works');
    await form.locator('#resource-billNumber').fill('LW-5001');
    await form.locator('#resource-dueDate').fill('2099-01-31');
    await form.getByRole('button', { name: /Use all 1 open line/ }).click();
    await save(form, 'Create vendor bill');
    await expect(row(page, 'LW-5001')).toContainText('$125.00');

    await page.goto('/finance/payments');
    await page.getByRole('button', { name: 'Pay vendor' }).click();
    form = page.getByRole('dialog');
    await choose(form.locator('#payment-partner'), 'Lumen Works');
    await form.getByRole('spinbutton').first().fill('125');
    await form.getByRole('button', { name: 'Allocate oldest first' }).click();
    await shot(page, '05-payment-form', false);
    await save(form, 'Record payment');
    await page.goto('/purchasing/bills');
    await expect(row(page, 'LW-5001')).toContainText(/paid/i);
  });

  await test.step('quote, sell, ship, invoice and get paid for three lamps', async () => {
    let form = await openForm(page, '/sales/quotes', 'New quote');
    await choose(form.locator('#resource-customerId'), 'Harbor Hotel');
    await form.locator('#resource-taxRate').fill('10');
    await choose(form.locator('#line-0-productId'), 'Desk lamp');
    await form.locator('#line-0-quantity').fill('3');
    await form.locator('#line-0-unitPrice').fill('25');
    await shot(page, '06-quote-form', false);
    await save(form, 'Create quote');
    await act(page, 'Harbor Hotel', 'Send', /sent/i);
    await act(page, 'Harbor Hotel', 'Accept', /accepted/i);
    await act(page, 'Harbor Hotel', 'Convert', /converted/i);

    await page.goto('/sales/orders');
    await act(page, 'Harbor Hotel', 'Confirm', /confirmed/i);
    await act(page, 'Harbor Hotel', 'Ship', /shipped/i);
    await act(page, 'Harbor Hotel', 'Deliver', /delivered/i);
    await row(page, 'Harbor Hotel').getByRole('button', { name: 'Invoice', exact: true }).click();
    await expect(row(page, 'Harbor Hotel').getByRole('button', { name: 'Invoice', exact: true })).toBeHidden();

    await page.goto('/sales/invoices');
    await expect(row(page, 'Harbor Hotel')).toContainText('$82.50');
    await act(page, 'Harbor Hotel', 'Send', /sent/i);

    await page.goto('/finance/payments');
    await page.getByRole('button', { name: 'Receive customer payment' }).first().click();
    form = page.getByRole('dialog');
    await choose(form.locator('#payment-partner'), 'Harbor Hotel');
    await form.getByRole('spinbutton').first().fill('82.5');
    await form.getByRole('button', { name: 'Allocate oldest first' }).click();
    await save(form, 'Record payment');
    await page.goto('/sales/invoices');
    await expect(row(page, 'Harbor Hotel')).toContainText(/paid/i);
    await row(page, 'Harbor Hotel').getByRole('button', { name: 'View' }).click();
    await expect(page.getByRole('dialog')).toContainText('Desk lamp');
    await shot(page, '07-invoice-details', false);
  });

  await test.step('take one lamp back, credit it and refund the customer', async () => {
    await page.goto('/sales/invoices');
    await row(page, 'Harbor Hotel').getByRole('button', { name: 'Credit', exact: true }).click();
    let form = page.getByRole('dialog');
    await form.getByLabel('Quantity to credit').fill('1');
    await form.getByLabel('Goods back in stock?').selectOption({ label: 'Into Main warehouse' });
    await form.getByLabel('Reason').fill('The switch is broken');
    await expect(form.getByRole('region', { name: 'Credit note totals' })).toContainText('$27.50 of the credit was already paid');
    await shot(page, '07-credit-form', false);
    await save(form, 'Create credit note');
    await expect(row(page, 'Harbor Hotel')).toContainText('$55.00');
    await row(page, 'Harbor Hotel').getByRole('button', { name: 'View' }).click();
    await expect(page.getByRole('dialog').getByRole('link', { name: 'CN-000001' })).toBeVisible();
    await page.getByRole('dialog').getByRole('link', { name: 'CN-000001' }).scrollIntoViewIfNeeded();
    await shot(page, '07-invoice-details-credited', false);

    await page.goto('/sales/credit-notes');
    await expect(row(page, 'CN-000001')).toContainText('$27.50');
    await row(page, 'CN-000001').getByRole('button', { name: 'View' }).click();
    await expect(page.getByRole('dialog')).toContainText('back into Main warehouse');
    await shot(page, '07-credit-note-details', false);
    await page.goto('/sales/credit-notes/CN-000001/print');
    await expect(page.getByRole('article')).toContainText('Corrects invoiceINV-000001');
    await shot(page, '07-credit-note-print');
    await page.goto('/sales/invoices/INV-000001/print');
    await expect(page.getByRole('region', { name: 'Totals' })).toContainText('Credited$27.50Balance due (USD)$0.00');
    await shot(page, '07-invoice-print-credited');

    // What was paid for the lamp is on the customer's account until it is refunded.
    await page.goto('/finance/payments');
    await row(page, 'Harbor Hotel').getByRole('button', { name: 'Refund', exact: true }).click();
    form = page.getByRole('dialog');
    await expect(form.getByRole('heading')).toHaveText('Refund $27.50 on account');
    await save(form, 'Record refund');
    await expect(row(page, 'Harbor Hotel').getByRole('button', { name: 'Refund', exact: true })).toBeHidden();
  });

  await test.step('see the same numbers on the dashboard and in the reports', async () => {
    await page.goto('/dashboard');
    const metrics = page.getByRole('region', { name: 'Key business metrics' });
    // Two lamps sold at 25.00, and eight in stock at 12.50.
    await expect(metrics).toContainText('$50.00');
    await expect(metrics).toContainText('$100.00');
    await shot(page, '08-dashboard');

    await page.goto('/finance/reports');
    for (const [label, file] of [
      ['Trial balance', 'trial-balance'], ['Balance sheet', 'balance-sheet'], ['Profit & loss', 'profit-and-loss'],
      ['Cash flow', 'cash-flow'], ['Sales summary', 'sales-summary'], ['Inventory valuation', 'inventory-valuation'],
      ['Tax summary', 'tax-summary'], ['AR aging', 'ar-aging'], ['AP aging', 'ap-aging'], ['Ledger reconciliation', 'reconciliation'],
    ]) {
      await page.getByRole('button', { name: new RegExp(`^${label}`) }).click();
      await expect(page.getByRole('heading', { name: label, level: 2 })).toBeVisible();
      await expect(page.getByLabel('Loading records')).toHaveCount(0);
      await expect(page.getByText('This workspace could not load')).toHaveCount(0);
      await shot(page, `09-report-${file}`);
    }
    // Receivables, inventory and payables each agree with their documents.
    await expect(page.getByRole('cell', { name: 'Balanced', exact: true })).toHaveCount(3);
  });

  await test.step('write off an invoice that the customer will never pay', async () => {
    let form = await openForm(page, '/sales/orders', 'New sales order');
    await choose(form.locator('#resource-customerId'), 'Harbor Hotel');
    await choose(form.locator('#line-0-productId'), 'Desk lamp');
    await form.locator('#line-0-unitPrice').fill('30');
    await save(form, 'Create sales order');
    await act(page, 'SO-000002', 'Confirm', /confirmed/i);
    await act(page, 'SO-000002', 'Ship', /shipped/i);
    await row(page, 'SO-000002').getByRole('button', { name: 'Invoice', exact: true }).click();
    await expect(row(page, 'SO-000002').getByRole('button', { name: 'Invoice', exact: true })).toBeHidden();
    await page.goto('/sales/invoices');
    await act(page, 'INV-000002', 'Send', /sent/i);

    await row(page, 'INV-000002').getByRole('button', { name: 'Write off', exact: true }).click();
    form = page.getByRole('dialog');
    await expect(form.getByLabel('Amount')).toHaveValue('30.00');
    await choose(form.getByLabel('Expense account'), '5100');
    await form.getByLabel('Reason').fill('The customer went out of business');
    await shot(page, '10-write-off-form', false);
    await save(form, 'Write off');
    await expect(row(page, 'INV-000002')).toContainText(/written off/i);
    await row(page, 'INV-000002').getByRole('button', { name: 'View' }).click();
    await page.getByRole('button', { name: 'Undo write-off' }).scrollIntoViewIfNeeded();
    await shot(page, '10-write-off-details', false);
  });

  await test.step('open every screen, on a desktop and a phone', async () => {
    await page.goto('/dashboard');
    const links = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link');
    await expect(links.first()).toBeVisible();
    const paths = await links.evaluateAll((items) => items.map((item) => item.getAttribute('href')!));
    expect(paths.length).toBeGreaterThan(15);
    for (const path of paths) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByLabel('Loading records')).toHaveCount(0);
      await expect(page.getByText('This workspace could not load')).toHaveCount(0);
      await shot(page, `10-desktop${path.replaceAll('/', '-')}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ['/dashboard', '/sales/orders', '/inventory/stock', '/finance/payments', '/finance/reports', '/administration/organization']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByLabel('Loading records')).toHaveCount(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await shot(page, `11-phone${path.replaceAll('/', '-')}`);
      expect.soft(overflow, `${path} scrolls sideways on a phone`).toBeLessThanOrEqual(0);
    }
    await page.goto('/sales/invoices');
    await row(page, 'INV-000001').getByRole('button', { name: 'Credit', exact: true }).click();
    await page.getByRole('button', { name: 'Credit all that is left' }).click();
    await expect(page.getByRole('region', { name: 'Credit note totals' })).toContainText('$55.00');
    await shot(page, '11-phone-credit-form', false);
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await test.step('sign out, sign in again, and recover the account with the saved code', async () => {
    await page.goto('/dashboard');
    await signOut(page);
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/);
    await signIn(page, owner.password);
    await signOut(page);

    await page.goto('/recover-account');
    await page.locator('input[type="email"]').fill(owner.email);
    await page.locator('input[autocomplete="off"]').fill(recoveryCode);
    await page.locator('input[autocomplete="new-password"]').nth(0).fill(owner.next);
    await page.locator('input[autocomplete="new-password"]').nth(1).fill(owner.next);
    await shot(page, '12-recover');
    await page.getByRole('button', { name: 'Reset owner password' }).click();
    await expect(page.getByRole('heading', { name: 'Save your replacement recovery code' })).toBeVisible();
    expect((await page.locator('code').innerText()).trim()).not.toBe(recoveryCode);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Return to sign in' }).click();

    await page.locator('#email').fill(owner.email);
    await page.locator('#password').fill(owner.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Invalid email or password' })).toBeVisible();
    await signIn(page, owner.next);
  });

  await test.step('export everything, close the organization and find it closed', async () => {
    await page.goto('/administration/organization');
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download export' }).click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toMatch(/^sapsucks-brightline-supply-.+\.json$/);
    const { tables } = JSON.parse(await readFile(await file.path(), 'utf8'));
    expect(tables.SalesCustomer).toEqual([expect.objectContaining({ name: 'Harbor Hotel' })]);
    expect(tables.SalesInvoice).toEqual([
      expect.objectContaining({ total: '82.5', status: 'PAID' }), expect.objectContaining({ total: '30', status: 'WRITTEN_OFF' }),
    ]);
    await expect(page.getByText('The export is complete')).toBeVisible();

    await page.getByRole('button', { name: 'Close organization…' }).click();
    await page.getByLabel('Type “Brightline Supply” to confirm').fill('Brightline Supply');
    await page.getByLabel('Your password').fill(owner.next);
    await shot(page, '13-close-organization');
    await page.getByRole('button', { name: 'Close it and sign everyone out' }).click();
    await expect(page).toHaveURL(/\/login\?closed=1$/);
    await expect(page.getByText('Your organization is closed and everyone is signed out.')).toBeVisible();

    await page.locator('#email').fill(owner.email);
    await page.locator('#password').fill(owner.next);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'This organization is closed' })).toBeVisible();
    await shot(page, '14-organization-closed');
  });

  expect(problems).toEqual([]);
});
