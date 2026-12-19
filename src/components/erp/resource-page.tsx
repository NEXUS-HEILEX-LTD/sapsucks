'use client';

/* eslint-disable @typescript-eslint/no-explicit-any -- generic resource adapters bridge heterogeneous tRPC records */

import { FormEvent, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { hasPermission } from '@/core/permissions';
import type { ColumnConfig, FieldConfig, LineConfig, ResourceConfig, RowActionConfig } from './types';
import {
  DataTable,
  EmptyState,
  ErrorState,
  LoadingTable,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  StatusBadge,
} from './page-primitives';
import { LookupSelect, type LookupRow } from './lookup-select';
import {
  lineValuesFor,
  openLineValues,
  openQuantity,
  purchaseOrderLineLabel,
  sortedOrderLines,
} from './purchase-order-lines';
import { calendarDate, formatDate, formatMoney, humanize, normalizeRows, resolvePath, totalPages, totalRows, valueAt } from './utils';

type FieldValue = string | number | boolean;
type FormValues = Record<string, FieldValue>;
type LineValues = Record<string, FieldValue>;

const procedurePermissionOverrides: Record<string, string> = {
  'sales.quotes.updateStatus': 'sales.quotes.update',
  'sales.orders.createFromQuote': 'sales.orders.create',
  'sales.orders.updateStatus': 'sales.orders.update',
  'sales.invoices.createFromOrder': 'sales.invoices.create',
  'sales.invoices.updateStatus': 'sales.invoices.update',
  'purchasing.purchaseOrders.updateStatus': 'purchasing.purchase-orders.update',
  'purchasing.purchaseOrders.cancel': 'purchasing.purchase-orders.update',
  'purchasing.receipts.reverse': 'purchasing.receipts.update',
  'purchasing.bills.updateStatus': 'purchasing.bills.update',
  'finance.journalEntries.post': 'finance.journals.post',
  'finance.journalEntries.reverse': 'finance.journals.reverse',
  'finance.journalEntries.update': 'finance.journals.update',
  'finance.journalEntries.delete': 'finance.journals.delete',
  'admin.users.deactivate': 'users.update',
};

function permissionForProcedure(procedure?: string): string | undefined {
  if (!procedure) return undefined;
  if (procedurePermissionOverrides[procedure]) return procedurePermissionOverrides[procedure];
  const parts = procedure.split('.');
  const action = parts.at(-1);
  if (!action) return undefined;
  if (parts[0] === 'admin') return `${parts[1]}.${action}`;
  if (parts[0] === 'sales' && parts[1] === 'pricing') return `sales.pricing.${action}`;
  const entity = parts[1]
    ?.replace(/([a-z])([A-Z])/g, '$1-$2')
    .toLowerCase();
  return entity ? `${parts[0]}.${entity}.${action}` : undefined;
}

type PreferenceDefaults = Partial<Record<NonNullable<FieldConfig['preferenceDefault']>, string | number | null>>;

function defaultValues(fields: FieldConfig[], preferences: PreferenceDefaults = {}): FormValues {
  return fields.reduce<FormValues>((values, field) => {
    const preferred = field.preferenceDefault ? preferences[field.preferenceDefault] : undefined;
    values[field.name] = preferred ?? field.defaultValue ?? (field.kind === 'boolean' ? false : '');
    return values;
  }, {});
}

function valueForEdit(row: Record<string, any>, field: FieldConfig): string | number | boolean {
  const value = valueAt(row, field.name);
  if (field.kind === 'list') return Array.isArray(value) ? value.join('\n') : '';
  if (field.kind === 'date' && value) {
    const date = new Date(String(value));
    if (!Number.isNaN(date.getTime())) return date.toISOString().slice(0, 10);
  }
  if (field.kind === 'boolean') return Boolean(value);
  if (value === null || value === undefined) return '';
  return typeof value === 'object' ? '' : (value as string | number | boolean);
}

function setDeep(target: Record<string, any>, path: string, value: unknown) {
  const parts = path.split('.');
  let cursor = target;
  parts.forEach((part, index) => {
    if (index === parts.length - 1) cursor[part] = value;
    else cursor = cursor[part] ??= {};
  });
}

function parsedValue(field: FieldConfig, raw: string | number | boolean, editing = false): unknown {
  if (field.kind === 'boolean') return Boolean(raw);
  if (field.kind === 'list') {
    return String(raw ?? '').split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
  }
  // An emptied field is left out when creating; when editing, a nullable one is sent as null so
  // the saved value is cleared rather than kept. A part of an object (an address line) is left
  // out instead: the object is saved whole, and buildPayload clears it once every part is empty.
  if (raw === '' || raw === undefined) return editing && field.nullable && !field.name.includes('.') ? null : undefined;
  if (field.kind === 'number') return Number(raw);
  // Date fields are calendar dates, sent as UTC midnight of the chosen day.
  if (field.kind === 'date') return calendarDate(String(raw));
  return raw;
}

function buildPayload(
  fields: FieldConfig[],
  values: FormValues,
  lines?: LineValues[],
  lineFields?: FieldConfig[],
  editing = false
) {
  const payload: Record<string, unknown> = {};
  fields.forEach((field) => {
    const value = parsedValue(field, values[field.name], editing);
    if (value !== undefined) setDeep(payload, field.name, value);
  });
  if (editing) {
    // An object of nullable parts (an address) whose parts were all emptied is cleared.
    fields.forEach((field) => {
      const [object, ...part] = field.name.split('.');
      if (part.length && field.nullable && !(object in payload)) payload[object] = null;
    });
  }

  if (lines && lineFields) {
    payload.lines = lines.map((line) => {
      const result: Record<string, unknown> = {};
      lineFields.forEach((field) => {
        const value = parsedValue(field, line[field.name]);
        if (value !== undefined) setDeep(result, field.name, value);
      });
      return result;
    });
  }
  return payload;
}

function fillValue(row: LookupRow, path: string): FieldValue {
  const value = valueAt(row, path);
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  return value === null || value === undefined ? '' : String(value);
}

function LookupInput({
  field,
  value,
  onChange,
  onPatch,
  id,
  context,
}: {
  field: FieldConfig;
  value: FieldValue;
  onChange: (value: string) => void;
  onPatch?: (patch: Record<string, FieldValue>) => void;
  id: string;
  context: FormValues;
}) {
  const dependentFilters = Object.fromEntries(
    Object.entries(field.lookupDependsOn ?? {})
      .map(([param, formField]) => [param, context[formField]])
      .filter(([, dependency]) => dependency !== undefined && dependency !== '')
  );
  return (
    <LookupSelect
      id={id}
      procedure={field.lookupPath ?? 'sales.customers.list'}
      value={String(value)}
      onChange={(next, row) => {
        if (field.lookupFills && row && onPatch) {
          onPatch({
            [field.name]: next,
            ...Object.fromEntries(
              Object.entries(field.lookupFills).map(([formField, path]) => [formField, fillValue(row, path)])
            ),
          });
        } else {
          onChange(next);
        }
      }}
      label={field.label}
      labelKey={field.lookupLabel}
      secondaryKey={field.lookupSecondary}
      filters={{ ...(field.lookupInput ?? { isActive: true }), ...dependentFilters }}
      required={field.required}
    />
  );
}

/** Picks a line of the purchase order chosen in the header and pre-fills its open quantity. */
function PurchaseOrderLineInput({
  field,
  value,
  onPatch,
  id,
  context,
}: {
  field: FieldConfig;
  value: FieldValue;
  onPatch: (patch: Record<string, FieldValue>) => void;
  id: string;
  context: FormValues;
}) {
  const orderId = String(context[field.orderField ?? 'orderId'] ?? '');
  const purpose = field.orderLinePurpose ?? 'receive';
  const order = trpc.purchasing.purchaseOrders.getById.useQuery(
    { id: orderId },
    { enabled: Boolean(orderId), retry: false, staleTime: 15_000 },
  );
  const lines = sortedOrderLines(order.data?.lines);
  return (
    <select
      id={id}
      required={field.required}
      className="erp-input"
      value={String(value)}
      disabled={!orderId || order.isLoading}
      onChange={(event) => {
        const line = lines.find((candidate) => candidate.id === event.target.value);
        onPatch(line ? lineValuesFor(line, purpose) : { [field.name]: '' });
      }}
    >
      <option value="">
        {!orderId ? 'Choose the purchase order first' : order.isLoading ? 'Loading order lines…' : 'Select purchase order line'}
      </option>
      {lines.map((line) => (
        <option key={line.id} value={line.id} disabled={openQuantity(line, purpose) <= 0}>
          {purchaseOrderLineLabel(line, purpose)}
        </option>
      ))}
    </select>
  );
}

function FormField({
  field,
  value,
  onChange,
  onPatch,
  prefix,
  context = {},
}: {
  field: FieldConfig;
  value: FieldValue;
  onChange: (value: FieldValue) => void;
  /** Sets several fields at once (lookup fills, purchase order line defaults). */
  onPatch?: (patch: Record<string, FieldValue>) => void;
  prefix: string;
  /** Header values of the document being edited, for dependent fields. */
  context?: FormValues;
}) {
  const id = `${prefix}-${field.name.replaceAll('.', '-')}`;
  const common = {
    id,
    required: field.required,
    className: 'erp-input',
  };

  let control;
  if (field.kind === 'lookup') {
    control = <LookupInput field={field} value={value} onChange={onChange} onPatch={onPatch} id={id} context={context} />;
  } else if (field.kind === 'purchaseOrderLine') {
    control = (
      <PurchaseOrderLineInput
        field={field}
        value={value}
        onPatch={onPatch ?? ((patch) => onChange(patch[field.name] ?? ''))}
        id={id}
        context={context}
      />
    );
  } else if (field.kind === 'textarea' || field.kind === 'list') {
    control = (
      <textarea
        {...common}
        rows={field.kind === 'list' ? 4 : 3}
        placeholder={field.placeholder}
        value={String(value)}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  } else if (field.kind === 'select') {
    control = (
      <select {...common} value={String(value)} onChange={(event) => onChange(event.target.value)}>
        <option value="">Select {field.label.toLowerCase()}</option>
        {field.options?.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    );
  } else if (field.kind === 'boolean') {
    control = (
      <label className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
        <input
          id={id}
          type="checkbox"
          checked={Boolean(value)}
          onChange={(event) => onChange(event.target.checked)}
          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
        />
        Enabled
      </label>
    );
  } else {
    control = (
      <input
        {...common}
        type={field.kind ?? 'text'}
        inputMode={field.kind === 'number' ? 'decimal' : undefined}
        min={field.min}
        max={field.max}
        step={field.step}
        placeholder={field.placeholder}
        value={String(value)}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }

  return (
    <div className={field.fullWidth ? 'sm:col-span-2' : ''}>
      <label htmlFor={id} className="erp-label">
        {field.label}{field.required ? <span className="text-rose-600"> *</span> : null}
      </label>
      {control}
      {field.help ? <p className="mt-1.5 text-xs leading-5 text-slate-500">{field.help}</p> : null}
    </div>
  );
}

function OpenPurchaseOrderLinesButton({
  source,
  context,
  onFill,
}: {
  source: NonNullable<LineConfig['purchaseOrderSource']>;
  context: FormValues;
  onFill: (lines: LineValues[]) => void;
}) {
  const orderId = String(context[source.orderField] ?? '');
  const order = trpc.purchasing.purchaseOrders.getById.useQuery(
    { id: orderId },
    { enabled: Boolean(orderId), retry: false, staleTime: 15_000 },
  );
  if (!orderId) return null;
  const open = openLineValues(order.data?.lines, source.purpose);
  return (
    <button
      type="button"
      className="text-sm font-semibold text-indigo-700 hover:underline disabled:text-slate-400 disabled:no-underline"
      disabled={order.isLoading || open.length === 0}
      onClick={() => onFill(open)}
    >
      {order.isLoading ? 'Loading lines…' : open.length === 0
        ? `No lines open to ${source.purpose}`
        : `Use all ${open.length} open line${open.length === 1 ? '' : 's'}`}
    </button>
  );
}

// Line pricing state kept beside the line values (never sent): '' = follow the price list,
// 'list' = list price applied, 'manual' = typed by the user, 'saved' = loaded from a saved draft.
const PRICE_MODE = '__price';

function ListPriceDefault({
  line,
  context,
  defaults,
  onPrice,
}: {
  line: LineValues;
  context: FormValues;
  defaults: NonNullable<LineConfig['priceDefaults']>;
  onPrice: (patch: LineValues) => void;
}) {
  const customerId = String(context[defaults.customerField] ?? '');
  const productId = String(line.productId ?? '');
  const quantity = Number(line.quantity);
  const mode = String(line[PRICE_MODE] ?? '');
  const following = mode === '' || mode === 'list';
  const active = following && Boolean(productId) && Number.isFinite(quantity) && quantity > 0;
  const query = trpc.sales.pricing.prices.resolve.useQuery(
    { customerId: customerId || undefined, productId, quantity: active ? quantity : 1 },
    { enabled: active, retry: false, staleTime: 30_000 },
  );
  const price = active ? query.data : undefined;
  const listPrice = price ? Number(price.unitPrice) : undefined;
  const current = Number(line[defaults.priceField]);
  const { priceField } = defaults;

  useEffect(() => {
    if (listPrice === undefined || (mode === 'list' && current === listPrice)) return;
    onPrice({ [priceField]: listPrice, [PRICE_MODE]: 'list' });
  }, [listPrice, current, mode, priceField, onPrice]);

  // A list price taken for another product (or quantity) no longer applies when the lookup finds
  // none: clear it so the line is not saved at a price nobody chose.
  // (A line follows the list until a price is typed; changing its product keeps the old price.)
  const noListPrice = active && !query.isLoading && !query.isFetching && query.data === null;
  const hasPrice = line[priceField] !== undefined && line[priceField] !== null && line[priceField] !== '';
  useEffect(() => {
    if (following && noListPrice && hasPrice) onPrice({ [priceField]: '', [PRICE_MODE]: '' });
  }, [following, noListPrice, hasPrice, priceField, onPrice]);

  let hint: string;
  if (mode === 'manual') hint = 'Manual price.';
  else if (mode === 'saved') hint = 'Saved price.';
  else if (!productId) hint = 'Pick a product to use its list price.';
  else if (query.isLoading) hint = 'Looking up the list price…';
  else if (price) {
    hint = `List price from the ${price.source === 'CUSTOMER' ? 'customer' : 'default'} price list “${price.priceListName}”.`;
  } else hint = 'No list price for this product and quantity; enter a price.';

  return (
    <p className="mt-2 text-xs text-slate-500" aria-live="polite">
      {hint}
      {!following && productId ? (
        <button
          type="button"
          className="ml-2 font-semibold text-indigo-700 hover:underline"
          onClick={() => onPrice({ [PRICE_MODE]: '' })}
        >
          Use list price
        </button>
      ) : null}
    </p>
  );
}

function LineEditor({
  config,
  lines,
  onChange,
  context,
}: {
  config: LineConfig;
  lines: LineValues[];
  onChange: (lines: LineValues[]) => void;
  context: FormValues;
}) {
  const fields = config.fields;
  const addLine = () => onChange([...lines, defaultValues(fields)]);
  const patchLine = (lineIndex: number, patch: LineValues) => {
    onChange(lines.map((line, index) => index === lineIndex ? { ...line, ...patch } : line));
  };
  // A typed price overrides the list; a different product follows its list price again.
  const fieldPatch = (field: FieldConfig, value: FieldValue): LineValues => {
    if (!config.priceDefaults) return { [field.name]: value };
    if (field.name === config.priceDefaults.priceField) return { [field.name]: value, [PRICE_MODE]: 'manual' };
    if (field.name === 'productId') return { [field.name]: value, [PRICE_MODE]: '' };
    return { [field.name]: value };
  };

  return (
    <fieldset className="sm:col-span-2">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <legend className="text-sm font-semibold text-slate-900">Line items</legend>
        <div className="flex items-center gap-4">
          {config.purchaseOrderSource ? (
            <OpenPurchaseOrderLinesButton
              source={config.purchaseOrderSource}
              context={context}
              onFill={(openLines) => onChange(openLines.map((values) => ({ ...defaultValues(fields), ...values })))}
            />
          ) : null}
          <button type="button" className="text-sm font-semibold text-indigo-700 hover:underline" onClick={addLine}>
            Add line
          </button>
        </div>
      </div>
      <div className="space-y-3">
        {lines.map((line, lineIndex) => (
          <div key={lineIndex} className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
            <div className="grid gap-3 sm:grid-cols-2">
              {fields.map((field) => (
                <FormField
                  key={field.name}
                  field={field}
                  value={line[field.name] ?? ''}
                  prefix={`line-${lineIndex}`}
                  context={context}
                  onChange={(value) => patchLine(lineIndex, fieldPatch(field, value))}
                  onPatch={(patch) => patchLine(lineIndex, patch)}
                />
              ))}
            </div>
            {config.priceDefaults ? (
              <ListPriceDefault
                line={line}
                context={context}
                defaults={config.priceDefaults}
                onPrice={(patch) => patchLine(lineIndex, patch)}
              />
            ) : null}
            {lines.length > 1 ? (
              <button
                type="button"
                className="mt-3 text-xs font-semibold text-rose-700 hover:underline"
                onClick={() => onChange(lines.filter((_, index) => index !== lineIndex))}
              >
                Remove line
              </button>
            ) : null}
          </div>
        ))}
      </div>
    </fieldset>
  );
}

function valuesForEdit(fields: FieldConfig[], record: Record<string, any>): FormValues {
  return Object.fromEntries(fields.map((field) => [field.name, valueForEdit(record, field)]));
}

/** Links such as the dashboard's "New customer" open a list with its create form showing. */
function createRequested(): boolean {
  return typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('new') === '1';
}

function EditorPanel({
  config,
  editing,
  onClose,
  onSaved,
}: {
  config: ResourceConfig;
  editing: Record<string, any> | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const preferences = useOrganizationPreferences();
  // Mounted afresh for each record, so the saved values are only read once.
  const [values, setValues] = useState<FormValues>(() => editing
    ? valuesForEdit(config.fields, editing)
    : defaultValues(config.fields, {
        taxRate: preferences.taxRate,
        defaultWarehouseId: preferences.defaultWarehouseId,
      }));
  const [lines, setLines] = useState<LineValues[]>(() => {
    if (!config.lineConfig) return [];
    const { fields, priceDefaults } = config.lineConfig;
    if (!editing || !Array.isArray(editing.lines)) return [defaultValues(fields)];
    const savedPrices: LineValues = priceDefaults ? { [PRICE_MODE]: 'saved' } : {};
    return editing.lines.map((line: Record<string, any>) => ({ ...savedPrices, ...valuesForEdit(fields, line) }));
  });
  const [message, setMessage] = useState('');
  const { user } = useAuth();
  const visibleFields = config.fields
    .filter((field) => editing ? !field.createOnly : !field.updateOnly)
    .map((field) => field.options?.some((option) => option.ownerOnly)
      ? { ...field, options: field.options.filter((option) => !option.ownerOnly || user?.role === 'OWNER') }
      : field);
  const createProcedure = resolvePath(trpc, config.createProcedure ?? 'auth.logoutAll') as any;
  const updateProcedure = resolvePath(trpc, config.updateProcedure ?? 'auth.logoutAll') as any;
  const createMutation = createProcedure.useMutation({ retry: false });
  const updateMutation = updateProcedure.useMutation({ retry: false });

  const pending = createMutation.isPending || updateMutation.isPending;
  const lineSourceField = config.lineConfig?.purchaseOrderSource?.orderField;

  const patchHeader = (patch: FormValues) => {
    setValues((current) => ({ ...current, ...patch }));
    // Lines picked from one purchase order do not belong to another one.
    if (lineSourceField && lineSourceField in patch && patch[lineSourceField] !== values[lineSourceField]) {
      setLines([defaultValues(config.lineConfig!.fields)]);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setMessage('');
    const sentFields = visibleFields.filter((field) =>
      !editing || !field.onlyIfChanged || values[field.name] !== valueForEdit(editing, field));
    const payload = buildPayload(sentFields, values, lines, config.lineConfig?.fields, Boolean(editing));
    if (editing) payload.id = editing.id;

    try {
      if (editing) await updateMutation.mutateAsync(payload);
      else await createMutation.mutateAsync(payload);
      onSaved();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The record could not be saved.');
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex justify-end" role="dialog" aria-modal="true" aria-labelledby="editor-title">
      <button type="button" className="absolute inset-0 bg-slate-950/45 backdrop-blur-sm" onClick={onClose} aria-label="Close editor" />
      <section className="relative flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-200 px-5 py-5 sm:px-7">
          <div>
            <p className="erp-eyebrow">{config.eyebrow}</p>
            <h2 id="editor-title" className="mt-1 text-xl font-bold text-slate-950">
              {editing ? `Edit ${config.noun}` : `New ${config.noun}`}
            </h2>
            <p className="mt-1 text-sm text-slate-500">Required fields are marked with an asterisk.</p>
          </div>
          <button type="button" className="erp-icon-button" onClick={onClose} aria-label="Close editor">Close</button>
        </div>

        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-7">
            {message ? <div className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">{message}</div> : null}
            <div className="grid gap-5 sm:grid-cols-2">
              {visibleFields.map((field) => (
                <FormField
                  key={field.name}
                  field={field}
                  value={values[field.name] ?? ''}
                  prefix="resource"
                  context={values}
                  onChange={(value) => patchHeader({ [field.name]: value })}
                  onPatch={patchHeader}
                />
              ))}
              {config.lineConfig ? (
                <LineEditor config={config.lineConfig} lines={lines} onChange={setLines} context={values} />
              ) : null}
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-4 sm:px-7">
            <SecondaryButton onClick={onClose} disabled={pending}>Cancel</SecondaryButton>
            <PrimaryButton type="submit" disabled={pending}>
              {pending ? 'Saving…' : editing ? 'Save changes' : `Create ${config.noun}`}
            </PrimaryButton>
          </div>
        </form>
      </section>
    </div>
  );
}

/** Opens a record's printable page in a new tab, so the list keeps its page and filters. */
function PrintLink({ href, className }: { href: string; className: string }) {
  return <Link href={href} target="_blank" prefetch={false} className={className}>Print</Link>;
}

/**
 * Calendar dates (shown in a 'date' column, or named like dueDate) are shown as their day; other
 * dates are instants, shown with their time in the organization's time zone.
 */
function detailDate(key: string, value: unknown, columns: ColumnConfig[]): string {
  const calendar = columns.some((column) => column.key === key && column.format === 'date') ||
    (key.toLowerCase().includes('date') && !key.endsWith('At'));
  return formatDate(value, !calendar);
}

function DetailPanel({
  config,
  row,
  onClose,
  onEdit,
  detailProcedure,
}: {
  config: ResourceConfig;
  row: Record<string, any>;
  onClose: () => void;
  onEdit?: (row: Record<string, any>) => void;
  detailProcedure?: string;
}) {
  const { currency: organizationCurrency } = useOrganizationPreferences();
  const procedure = resolvePath(trpc, detailProcedure ?? 'auth.me') as any;
  const details = procedure.useQuery(
    detailProcedure ? { id: String(row.id) } : undefined,
    { enabled: Boolean(detailProcedure), retry: false },
  );
  const resolvedRow = (details.data as Record<string, any> | undefined) ?? row;
  // Records without a currency of their own (such as product costs) are in the organization's.
  const currency = String(resolvedRow.currency ?? organizationCurrency);
  // Editing starts from the full record (with its lines), and only for editable records.
  const canEditRow = Boolean(onEdit) &&
    (!detailProcedure || Boolean(details.data)) &&
    (!config.editable || config.editable(resolvedRow));
  // Dates arrive as Date objects; other objects (related records) are not listed.
  const entries = Object.entries(resolvedRow).filter(([key, value]) =>
    !['id', 'orgId', 'passwordHash', 'lines'].includes(key) && (typeof value !== 'object' || value instanceof Date),
  );

  return (
    <div className="fixed inset-0 z-[60] flex justify-end" role="dialog" aria-modal="true" aria-labelledby="detail-title">
      <button type="button" className="absolute inset-0 bg-slate-950/45 backdrop-blur-sm" onClick={onClose} aria-label="Close details" />
      <section className="relative h-full w-full max-w-lg overflow-y-auto bg-white shadow-2xl">
        <div className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 px-5 py-5 backdrop-blur sm:px-7">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="erp-eyebrow">{config.noun} details</p>
              <h2 id="detail-title" className="mt-1 text-xl font-bold text-slate-950">
                {String(resolvedRow.name ?? resolvedRow.orderNumber ?? resolvedRow.quoteNumber ?? resolvedRow.invoiceNumber ?? resolvedRow.billNumber ?? resolvedRow.journalNumber ?? resolvedRow.code ?? config.noun)}
              </h2>
            </div>
            <button type="button" className="erp-icon-button" onClick={onClose}>Close</button>
          </div>
          {canEditRow || config.printPath ? (
            <div className="mt-4 flex flex-wrap gap-2">
              {canEditRow ? <PrimaryButton onClick={() => onEdit?.(resolvedRow)}>Edit {config.noun}</PrimaryButton> : null}
              {config.printPath ? <PrintLink href={config.printPath(resolvedRow)} className="erp-button erp-button-secondary" /> : null}
            </div>
          ) : null}
        </div>
        <dl className="divide-y divide-slate-100 px-5 sm:px-7">
          {entries.map(([key, value]) => (
            <div key={key} className="grid grid-cols-[9rem_1fr] gap-4 py-4">
              <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{humanize(key)}</dt>
              <dd className="break-words text-sm text-slate-900">
                {key.toLowerCase().includes('status') ? <StatusBadge value={value} />
                  : value instanceof Date || key.toLowerCase().includes('date') || key.endsWith('At') ? detailDate(key, value, config.columns)
                    : key.toLowerCase().includes('amount') || ['total', 'subtotal', 'cost', 'balance', 'paidAmount'].includes(key) ? formatMoney(value, currency)
                      : typeof value === 'boolean' ? (value ? 'Yes' : 'No')
                        : String(value ?? '—')}
              </dd>
            </div>
          ))}
        </dl>
        {details.isLoading ? <p className="px-5 py-4 text-sm text-slate-500">Loading full details…</p> : null}
        {details.error ? <p className="px-5 py-4 text-sm text-rose-700">{details.error.message}</p> : null}
        {Array.isArray(resolvedRow.lines) ? (
          <div className="border-t border-slate-200 px-5 py-5 sm:px-7">
            <h3 className="text-sm font-semibold text-slate-950">Line items</h3>
            <div className="mt-3 space-y-2">
              {resolvedRow.lines.map((line: Record<string, any>, index: number) => (
                <div key={String(line.id ?? index)} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
                  <span className="font-semibold text-slate-950">{String(line.product?.name ?? line.account?.name ?? `Line ${index + 1}`)}</span>
                  <span className="ml-2">{String(line.quantity ?? '')}</span>
                  {line.total !== undefined ? <span className="float-right font-semibold">{formatMoney(line.total, currency)}</span> : null}
                  {line.id ? <span className="mt-1 block font-mono text-[10px] text-slate-500">Line ID: {String(line.id)}</span> : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function RowAction({ action, row, onDone, allowed }: { action: RowActionConfig; row: Record<string, any>; onDone: () => void | Promise<void>; allowed: boolean }) {
  const procedure = resolvePath(trpc, action.procedure) as any;
  const [result, setResult] = useState<ReturnType<NonNullable<RowActionConfig['result']>> | null>(null);
  const [copied, setCopied] = useState(false);
  const mutation = procedure.useMutation({
    retry: false,
    onSuccess: async (value: unknown) => {
      const actionResult = action.result?.(value);
      if (actionResult) setResult(actionResult);
      await onDone();
    },
  });
  if (!allowed || (action.visible && !action.visible(row))) return null;

  const run = () => {
    if (action.confirm && !window.confirm(action.confirm)) return;
    const input = action.input(row);
    if (action.prompt) {
      const reason = window.prompt(action.prompt)?.trim();
      if (!reason) return;
      input.reason = reason;
    }
    mutation.mutate(input);
  };

  return (
    <>
      <button
        type="button"
        className={`erp-table-action ${action.tone === 'danger' ? 'text-rose-700' : action.tone === 'positive' ? 'text-emerald-700' : ''}`}
        onClick={run}
        disabled={mutation.isPending}
        title={mutation.error?.message}
      >
        {mutation.isPending ? 'Working…' : action.label}
      </button>
      {mutation.error ? (
        <span role="alert" className="block max-w-xs whitespace-normal text-left text-xs text-rose-700">
          {action.label} failed: {mutation.error.message}
        </span>
      ) : null}
      {result ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="row-action-result-title"
            className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 text-left shadow-2xl sm:p-8"
          >
            <p className="erp-eyebrow">Security update</p>
            <h2 id="row-action-result-title" className="mt-2 text-2xl font-bold text-slate-950">
              {result.title}
            </h2>
            <p className="mt-3 text-sm leading-6 text-slate-600">{result.description}</p>
            {result.value ? (
              <div className="mt-5 rounded-xl border border-indigo-200 bg-indigo-50 p-4">
                <p className="text-xs font-bold uppercase tracking-wide text-indigo-700">
                  {result.valueLabel ?? 'Value'}
                </p>
                <p className="mt-2 select-all break-all font-mono text-base font-semibold text-slate-950">
                  {result.value}
                </p>
                <button
                  type="button"
                  className="mt-3 text-sm font-semibold text-indigo-700 hover:underline"
                  onClick={async () => {
                    await navigator.clipboard.writeText(result.value ?? '');
                    setCopied(true);
                  }}
                >
                  {copied ? 'Copied' : 'Copy to clipboard'}
                </button>
              </div>
            ) : null}
            {result.warning ? (
              <p className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">
                {result.warning}
              </p>
            ) : null}
            <button
              type="button"
              className="erp-button erp-button-primary mt-6 w-full"
              onClick={() => {
                setResult(null);
                setCopied(false);
                mutation.reset();
              }}
            >
              I have saved it securely
            </button>
          </section>
        </div>
      ) : null}
    </>
  );
}

export function ResourcePage({ config }: { config: ResourceConfig }) {
  const { user } = useAuth();
  const { currency } = useOrganizationPreferences();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [editorOpen, setEditorOpen] = useState(createRequested);
  const [editing, setEditing] = useState<Record<string, any> | null>(null);
  const [selected, setSelected] = useState<Record<string, any> | null>(null);
  const utils = trpc.useUtils();
  const listProcedure = resolvePath(trpc, config.listProcedure) as any;
  const input = useMemo(() => ({
    ...(config.listInput ?? {}),
    ...(config.paginated === false ? {} : { page, pageSize: 20 }),
    ...(config.searchable && search.trim() ? { search: search.trim() } : {}),
    ...(status ? { [config.statusParam ?? 'status']: status === 'true' ? true : status === 'false' ? false : status } : {}),
  }), [config, page, search, status]);
  const query = listProcedure.useQuery(input, { retry: false, keepPreviousData: true });
  const rows = normalizeRows(query.data).map((row) => ({
    ...row,
    currency: row.currency ?? currency,
  }));
  const total = totalRows(query.data, rows.length);
  const pages = totalPages(query.data, Math.max(1, Math.ceil(total / 20)));
  const can = (permission?: string) => !permission || hasPermission(user?.permissions ?? [], permission);
  const canCreate = config.allowCreate !== false && Boolean(config.createProcedure) &&
    can(config.createPermission ?? permissionForProcedure(config.createProcedure));
  const canEdit = config.allowEdit !== false && Boolean(config.updateProcedure) &&
    can(config.updatePermission ?? permissionForProcedure(config.updateProcedure));

  const refresh = async () => {
    await (utils as any).invalidate();
    await query.refetch();
  };

  const openCreate = () => {
    setEditing(null);
    setEditorOpen(true);
  };

  const openEdit = (row: Record<string, any>) => {
    setSelected(null);
    setEditing(row);
    setEditorOpen(true);
  };

  return (
    <>
      <PageHeader
        eyebrow={config.eyebrow}
        title={config.title}
        description={config.description}
        actions={canCreate ? <PrimaryButton onClick={openCreate}>New {config.noun}</PrimaryButton> : undefined}
      />

      <section className="erp-card overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="flex flex-1 flex-col gap-2 sm:flex-row">
            {config.searchable ? (
              <label className="relative block max-w-md flex-1">
                <span className="sr-only">Search {config.title.toLowerCase()}</span>
                <input
                  type="search"
                  value={search}
                  onChange={(event) => { setSearch(event.target.value); setPage(1); }}
                  placeholder={config.searchPlaceholder ?? `Search ${config.title.toLowerCase()}…`}
                  className="erp-input"
                />
              </label>
            ) : null}
            {config.statusOptions ? (
              <label>
                <span className="sr-only">Filter by status</span>
                <select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }} className="erp-input min-w-44">
                  <option value="">All statuses</option>
                  {config.statusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            ) : null}
          </div>
          <div className="flex items-center justify-between gap-3 text-sm text-slate-500">
            <span>{query.isLoading ? 'Loading…' : `${total.toLocaleString()} ${total === 1 ? config.noun : config.title.toLowerCase()}`}</span>
            <button type="button" className="font-semibold text-indigo-700 hover:underline" onClick={() => refresh()} disabled={query.isFetching}>
              {query.isFetching ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>

        {query.isLoading ? <LoadingTable columns={config.columns.length} />
          : query.error ? <ErrorState message={config.unavailableMessage ?? query.error.message} onRetry={() => query.refetch()} />
            : rows.length === 0 ? (
              <EmptyState
                title={config.emptyTitle ?? `No ${config.title.toLowerCase()} yet`}
                description={config.emptyDescription ?? `Create the first ${config.noun} to start working in this area.`}
                action={canCreate ? <PrimaryButton onClick={openCreate}>Create {config.noun}</PrimaryButton> : undefined}
              />
            ) : (
              <DataTable
                columns={config.columns}
                rows={rows}
                onSelect={setSelected}
                rowActions={config.rowActions?.length ? (row) => config.rowActions!.map((action) => (
                  <RowAction
                    key={`${action.procedure}-${action.label}`}
                    action={action}
                    row={row}
                    onDone={refresh}
                    allowed={
                      can(action.permission ?? permissionForProcedure(action.procedure)) &&
                      (!action.ownerOnly || user?.role === 'OWNER') &&
                      (!action.hideForCurrentUser || row.id !== user?.id)
                    }
                  />
                )).concat(config.printPath
                  ? [<PrintLink key="print" href={config.printPath(row)} className="erp-table-action" />]
                  : []) : undefined}
              />
            )}

        {pages > 1 ? (
          <div className="flex items-center justify-between border-t border-slate-200 px-5 py-4">
            <p className="text-sm text-slate-500">Page {page} of {pages}</p>
            <div className="flex gap-2">
              <SecondaryButton disabled={page <= 1 || query.isFetching} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</SecondaryButton>
              <SecondaryButton disabled={page >= pages || query.isFetching} onClick={() => setPage((value) => Math.min(pages, value + 1))}>Next</SecondaryButton>
            </div>
          </div>
        ) : null}
      </section>

      {editorOpen && (editing || canCreate) ? (
        <EditorPanel
          key={editing ? String(editing.id) : 'new'}
          config={config}
          editing={editing}
          onClose={() => { setEditorOpen(false); setEditing(null); }}
          onSaved={async () => { setEditorOpen(false); setEditing(null); await refresh(); }}
        />
      ) : null}
      {selected ? (
        <DetailPanel
          config={config}
          row={selected}
          detailProcedure={config.detailProcedure}
          onClose={() => setSelected(null)}
          onEdit={canEdit ? openEdit : undefined}
        />
      ) : null}
    </>
  );
}
