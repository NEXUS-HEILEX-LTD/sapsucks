/** What people call the records that the audit log and the ledger name by their model or source. */
const RECORDS: Record<string, string> = {
  DataImport: 'Import',
  FinAccount: 'Account',
  FinJournal: 'Journal entry',
  FinPayment: 'Payment',
  InvAdjustment: 'Stock adjustment',
  InvOpeningStock: 'Opening stock',
  InvProduct: 'Product',
  InvStock: 'Stock',
  InvWarehouse: 'Warehouse',
  PurBill: 'Vendor bill',
  PurOrder: 'Purchase order',
  PurReceipt: 'Goods receipt',
  PurVendor: 'Vendor',
  SalesCreditNote: 'Credit note',
  SalesCustomer: 'Customer',
  SalesInvoice: 'Invoice',
  SalesOrder: 'Sales order',
  SalesPrice: 'Price',
  SalesPriceList: 'Price list',
  SalesQuote: 'Quote',
  FIN_PAYMENT: 'Payment',
  FIN_PAYMENT_REFUND: 'Payment refund',
  OPENING_INVENTORY: 'Opening stock',
  OPENING_INVENTORY_REVERSAL: 'Opening stock undone',
  SALES_CREDIT_NOTE: 'Credit note',
  SALES_CREDIT_NOTE_CANCELLATION: 'Credit note cancellation',
  SALES_WRITE_OFF: 'Write-off',
};

/** Audited actions whose code reads badly, or says less than it means, as plain words. */
const ACTIONS: Record<string, string> = {
  ADJUST: 'Adjusted',
  APPLY: 'Applied to documents',
  BULK_SET_PRICES: 'Prices set',
  CANCEL: 'Cancelled',
  CLOSE: 'Closed',
  CLOSE_BOOKS: 'Books locked',
  CONVERT_FROM_QUOTE: 'Created from quote',
  CREATE: 'Created',
  CREATE_CUSTOMER_PAYMENT: 'Received from customer',
  CREATE_FROM_ORDER: 'Created from order',
  CREATE_VENDOR_PAYMENT: 'Paid to vendor',
  DELETE: 'Deleted',
  ENTER_OPENING_BALANCE: 'Entered as opening balance',
  EXPIRE: 'Expired',
  EXPORT: 'Data exported',
  IMPORT: 'Imported',
  INVENTORY_REVALUATION: 'Inventory revalued',
  ISSUE: 'Issued',
  MARK_OVERDUE: 'Became overdue',
  OWNER_CREDENTIAL_RECOVERY: 'Owner account recovered',
  OWNER_RECOVERY_CODE_ROTATED: 'Recovery code replaced',
  PASSWORD_RESET: 'Password reset',
  POST: 'Posted',
  RECORD_PAYMENT: 'Payment recorded',
  REFUND: 'Refunded',
  RELEASE: 'Taken off a credited invoice',
  REOPEN: 'Reopened',
  REOPEN_BOOKS: 'Books reopened',
  RESTORE: 'Restored',
  REVERSE: 'Reversed',
  REVERSE_SHIPMENT: 'Shipment reversed',
  SET_CUT_OVER_DATE: 'Cut-over date chosen',
  STATUS_CHANGE: 'Status changed',
  TRANSFER: 'Transferred',
  UNDO_OPENING_BALANCE: 'Opening balance undone',
  UNDO_WRITE_OFF: 'Write-off undone',
  UPDATE: 'Updated',
  UPDATE_LINES: 'Lines updated',
  UPSERT: 'Saved',
  WRITE_OFF: 'Written off',
};

/** A code in plain words: BANK_TRANSFER is "Bank transfer" and PurOrder "Purchase order". */
export function describeCode(value: unknown): string {
  const code = String(value ?? '');
  if (RECORDS[code]) return RECORDS[code];
  // Anything that is not written as a code is somebody's own words; ACH and similar stay as they are.
  if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(code) || /^[A-Z]{2,3}$/.test(code)) return code;
  const words = code.replaceAll('_', ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What was done, for the audit log and the list of recent activity. */
export function describeAction(value: unknown): string {
  return ACTIONS[String(value)] ?? describeCode(value);
}
