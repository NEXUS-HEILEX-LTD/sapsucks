'use client';

import { FormEvent, useMemo, useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { hasPermission } from '@/core/permissions';
import { organizationFiscalYearStartMonth, organizationTimeZone } from '@/shared/business-date';
import { CompanyDetailsSection, companyDetailsForm, companyDetailsInput } from './company-details';
import { LookupSelect } from './lookup-select';
import { OrganizationDataSection } from './organization-data-section';
import { ErrorState, PageHeader, PrimaryButton, SecondaryButton } from './page-primitives';
import { localeOptions, timeZoneOptions } from './regional-options';
import { resolvePath } from './utils';

/**
 * The form shows the settings in effect. A new organization has none stored, so each one falls back
 * to what the server uses; any other value would be stored, and take effect, with the next save.
 */
function settingsForm(data: unknown) {
  const value = (data ?? {}) as Record<string, any>;
  const settings = value.settings ?? {};
  return {
    name: String(value.name ?? ''),
    slug: String(value.slug ?? ''),
    currency: String(settings.currency ?? 'USD'),
    locale: String(settings.locale ?? 'en-US'),
    timezone: organizationTimeZone(settings),
    fiscalYearStart: String(organizationFiscalYearStartMonth(settings)),
    quotePrefix: String(settings.documentPrefixes?.quote ?? 'QT'),
    orderPrefix: String(settings.documentPrefixes?.order ?? 'SO'),
    invoicePrefix: String(settings.documentPrefixes?.invoice ?? 'INV'),
    creditNotePrefix: String(settings.documentPrefixes?.creditNote ?? 'CN'),
    purchaseOrderPrefix: String(settings.documentPrefixes?.purchaseOrder ?? 'PO'),
    taxRate: String(settings.taxRate ?? 0),
    // The configured defaults, which settings own: saving resends them unchanged even while the
    // record is inactive, so other settings can be saved without clearing them.
    defaultWarehouseId: String(settings.defaultWarehouseId ?? ''),
    defaultPriceListId: String(settings.defaultPriceListId ?? ''),
    ...companyDetailsForm(settings),
  };
}

type SettingsForm = ReturnType<typeof settingsForm>;

export function OrganizationPage() {
  const { user } = useAuth();
  const getProcedure = resolvePath(trpc, 'admin.organization.get') as any;
  const updateProcedure = resolvePath(trpc, 'admin.organization.update') as any;
  const organization = getProcedure.useQuery(undefined, { retry: false });
  const update = updateProcedure.useMutation({ retry: false });
  const utils = trpc.useUtils();
  const [saved, setSaved] = useState(false);
  const canUpdate = hasPermission(user?.permissions ?? [], 'settings.update');
  // Unsaved edits; without any, the form shows the saved settings.
  const [edits, setForm] = useState<SettingsForm | null>(null);
  const current = settingsForm(organization.data);
  const form = edits ?? current;
  const timeZones = useMemo(() => timeZoneOptions(current.timezone, form.timezone), [current.timezone, form.timezone]);
  const locales = useMemo(() => localeOptions(current.locale, form.locale), [current.locale, form.locale]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canUpdate) return;
    setSaved(false);
    await update.mutateAsync({
      name: form.name,
      slug: form.slug || undefined,
      settings: {
        currency: form.currency,
        locale: form.locale,
        timezone: form.timezone,
        fiscalYearStartMonth: Number(form.fiscalYearStart),
        taxRate: Number(form.taxRate || 0),
        defaultWarehouseId: form.defaultWarehouseId || null,
        defaultPriceListId: form.defaultPriceListId || null,
        documentPrefixes: {
          quote: form.quotePrefix,
          order: form.orderPrefix,
          invoice: form.invoicePrefix,
          creditNote: form.creditNotePrefix,
          purchaseOrder: form.purchaseOrderPrefix,
        },
        ...companyDetailsInput(form),
      },
    });
    setSaved(true);
    await organization.refetch();
    setForm(null);
    // Locale, time zone and defaults apply to the whole workspace.
    await utils.auth.preferences.invalidate();
  };

  return (
    <>
      <PageHeader
        eyebrow="Administration"
        title="Organization settings"
        description="Set the defaults that keep documents, reports, and dates consistent across your team."
      />

      {organization.error ? <div className="erp-card"><ErrorState message={organization.error.message} onRetry={() => organization.refetch()} /></div> : (
        <form onSubmit={submit} className="grid gap-5 xl:grid-cols-[1fr_22rem]">
          {/* Typing before the settings have loaded would save the other fields' placeholders. */}
          <fieldset disabled={!canUpdate || !organization.data} className="space-y-5">
            <section className="erp-card p-5 sm:p-6">
              <div className="border-b border-slate-100 pb-4">
                <h2 className="font-semibold text-slate-950">Company profile</h2>
                <p className="mt-1 text-sm text-slate-500">The legal and display identity used throughout the workspace.</p>
              </div>
              <div className="mt-5 grid gap-5 sm:grid-cols-2">
                <label className="sm:col-span-2"><span className="erp-label">Organization name *</span><input className="erp-input" required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
                <label><span className="erp-label">Workspace slug</span><input className="erp-input" value={form.slug} onChange={(event) => setForm({ ...form, slug: event.target.value })} /></label>
                <label><span className="erp-label">Base currency *</span><input className="erp-input uppercase" maxLength={3} required value={form.currency} onChange={(event) => setForm({ ...form, currency: event.target.value.toUpperCase() })} /></label>
                <label><span className="erp-label">Locale *</span><select className="erp-input" value={form.locale} onChange={(event) => setForm({ ...form, locale: event.target.value })}>{locales.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
                <label><span className="erp-label">Time zone *</span><select className="erp-input" value={form.timezone} onChange={(event) => setForm({ ...form, timezone: event.target.value })}>{timeZones.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
                <label><span className="erp-label">Fiscal year starts</span><select className="erp-input" value={form.fiscalYearStart} onChange={(event) => setForm({ ...form, fiscalYearStart: event.target.value })}>{Array.from({ length: 12 }).map((_, index) => <option key={index + 1} value={String(index + 1)}>{new Intl.DateTimeFormat(undefined, { month: 'long' }).format(new Date(2024, index, 1))}</option>)}</select></label>
              </div>
            </section>

            <CompanyDetailsSection form={form} onChange={(changes) => setForm({ ...form, ...changes })} />

            <section className="erp-card p-5 sm:p-6">
              <div className="border-b border-slate-100 pb-4">
                <h2 className="font-semibold text-slate-950">Defaults for new documents</h2>
                <p className="mt-1 text-sm text-slate-500">Used when a quote, order or purchase order does not choose otherwise.</p>
              </div>
              <div className="mt-5 grid gap-5 sm:grid-cols-2">
                <label><span className="erp-label">Default sales tax rate %</span><input className="erp-input" type="number" min="0" max="100" step="0.0001" value={form.taxRate} onChange={(event) => setForm({ ...form, taxRate: event.target.value })} /></label>
                <div><label htmlFor="settings-warehouse" className="erp-label">Default warehouse</label><LookupSelect id="settings-warehouse" procedure="inventory.warehouses.list" label="Warehouse" secondaryKey="code" filters={{ isActive: true }} emptyLabel="No default warehouse" value={form.defaultWarehouseId} onChange={(value) => setForm({ ...form, defaultWarehouseId: value })} disabled={!canUpdate} /></div>
                <div className="sm:col-span-2"><label htmlFor="settings-price-list" className="erp-label">Default price list</label><LookupSelect id="settings-price-list" procedure="sales.pricing.priceLists.list" label="Price list" secondaryKey="currency" filters={{ isActive: true }} emptyLabel="No default price list" value={form.defaultPriceListId} onChange={(value) => setForm({ ...form, defaultPriceListId: value })} disabled={!canUpdate} /><p className="mt-1.5 text-xs text-slate-500">Prices quote and order lines for customers without their own price list, and products missing from it.</p></div>
              </div>
            </section>

            <section className="erp-card p-5 sm:p-6">
              <div className="border-b border-slate-100 pb-4">
                <h2 className="font-semibold text-slate-950">Document numbering</h2>
                <p className="mt-1 text-sm text-slate-500">Prefixes make operational records recognizable at a glance.</p>
              </div>
              <div className="mt-5 grid gap-5 sm:grid-cols-2">
                <label><span className="erp-label">Quote prefix</span><input className="erp-input uppercase" value={form.quotePrefix} onChange={(event) => setForm({ ...form, quotePrefix: event.target.value.toUpperCase() })} /></label>
                <label><span className="erp-label">Sales order prefix</span><input className="erp-input uppercase" value={form.orderPrefix} onChange={(event) => setForm({ ...form, orderPrefix: event.target.value.toUpperCase() })} /></label>
                <label><span className="erp-label">Invoice prefix</span><input className="erp-input uppercase" value={form.invoicePrefix} onChange={(event) => setForm({ ...form, invoicePrefix: event.target.value.toUpperCase() })} /></label>
                <label><span className="erp-label">Credit note prefix</span><input className="erp-input uppercase" value={form.creditNotePrefix} onChange={(event) => setForm({ ...form, creditNotePrefix: event.target.value.toUpperCase() })} /></label>
                <label><span className="erp-label">Purchase order prefix</span><input className="erp-input uppercase" value={form.purchaseOrderPrefix} onChange={(event) => setForm({ ...form, purchaseOrderPrefix: event.target.value.toUpperCase() })} /></label>
              </div>
            </section>
          </fieldset>

          <aside className="h-fit xl:sticky xl:top-24">
            <section className="erp-card p-5">
              <h2 className="font-semibold text-slate-950">Save settings</h2>
              <p className="mt-2 text-sm leading-6 text-slate-500">Locale and time zone apply to how amounts and dates are shown and to which day counts as today. Company details appear on what you print from now on; an invoice or credit note that was already issued keeps the ones it was issued with. Defaults apply to new documents. Existing document numbers are not rewritten.</p>
              {saved ? <p className="mt-4 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800" role="status">Settings saved successfully.</p> : null}
              {update.error ? <p className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">{update.error.message}</p> : null}
              <div className="mt-5 flex gap-2">
                {canUpdate ? <PrimaryButton type="submit" disabled={update.isPending || organization.isLoading}>{update.isPending ? 'Saving…' : 'Save changes'}</PrimaryButton> : null}
                <SecondaryButton onClick={() => { setForm(null); organization.refetch(); }}>Reset</SecondaryButton>
              </div>
            </section>
          </aside>
        </form>
      )}
      {user?.role === 'OWNER' ? <OrganizationDataSection /> : null}
    </>
  );
}
