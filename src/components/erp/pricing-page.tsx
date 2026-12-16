'use client';

import { FormEvent, useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { hasPermission } from '@/core/permissions';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { resourceConfigs } from './configs';
import { ResourcePage } from './resource-page';
import { LookupSelect } from './lookup-select';
import { DataTable, EmptyState, ErrorState, PrimaryButton } from './page-primitives';
import { normalizeRows } from './utils';

export function PricingPage() {
  const { user } = useAuth();
  const { currency, defaultPriceListId } = useOrganizationPreferences();
  const [priceListId, setPriceListId] = useState('');
  const [productId, setProductId] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [minQuantity, setMinQuantity] = useState('1');
  const [message, setMessage] = useState('');
  // Active lists sort the default first, so the first row is the initial selection.
  const firstList = trpc.sales.pricing.priceLists.list.useQuery({ isActive: true, page: 1, pageSize: 1 }, { retry: false });
  const prices = trpc.sales.pricing.prices.forProduct.useQuery({ productId }, { enabled: Boolean(productId), retry: false });
  const setPrice = trpc.sales.pricing.prices.set.useMutation({ retry: false });
  const removePrice = trpc.sales.pricing.prices.remove.useMutation({ retry: false });
  const selectedPriceListId = priceListId || defaultPriceListId || String(normalizeRows(firstList.data)[0]?.id ?? '');
  const priceRows = normalizeRows(prices.data).map((row) => ({
    ...row,
    currency: row.priceList?.currency ?? currency,
  }));
  const canUpdate = hasPermission(user?.permissions ?? [], 'sales.pricing.update');
  const canDelete = hasPermission(user?.permissions ?? [], 'sales.pricing.delete');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setMessage('');
    try {
      await setPrice.mutateAsync({ priceListId: selectedPriceListId, productId, unitPrice: Number(unitPrice), minQuantity: Number(minQuantity) });
      setUnitPrice('');
      await prices.refetch();
      setMessage('Price saved.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The price could not be saved.');
    }
  };

  return (
    <div className="space-y-6">
      <ResourcePage config={resourceConfigs.pricing} />
      <section className="erp-card overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="font-semibold text-slate-950">Product pricing</h2>
          <p className="mt-1 text-xs text-slate-500">Set quantity breaks and inspect every price configured for a product.</p>
        </div>
        {canUpdate ? <form onSubmit={submit} className="grid gap-4 border-b border-slate-200 bg-slate-50/70 p-5 md:grid-cols-[1fr_1.2fr_0.65fr_0.65fr_auto] md:items-end">
          <div><label htmlFor="pricing-list" className="erp-label">Price list *</label><LookupSelect id="pricing-list" procedure="sales.pricing.priceLists.list" label="Price list" secondaryKey="currency" filters={{ isActive: true }} required value={selectedPriceListId} onChange={(value) => setPriceListId(value)} /></div>
          <div><label htmlFor="pricing-product" className="erp-label">Product *</label><LookupSelect id="pricing-product" procedure="inventory.products.list" label="Product" secondaryKey="sku" filters={{ isActive: true }} required value={productId} onChange={(value) => setProductId(value)} /></div>
          <label><span className="erp-label">Unit price *</span><input required type="number" min="0" step="0.0001" className="erp-input" value={unitPrice} onChange={(event) => setUnitPrice(event.target.value)} /></label>
          <label><span className="erp-label">Minimum qty *</span><input required type="number" min="1" step="1" className="erp-input" value={minQuantity} onChange={(event) => setMinQuantity(event.target.value)} /></label>
          <PrimaryButton type="submit" disabled={setPrice.isPending}>{setPrice.isPending ? 'Saving…' : 'Set price'}</PrimaryButton>
          {message ? <p className={`md:col-span-5 text-sm ${message === 'Price saved.' ? 'text-emerald-700' : 'text-rose-700'}`} role="status">{message}</p> : null}
        </form> : (
          <div className="border-b border-slate-200 bg-slate-50/70 p-5 md:max-w-md">
            <label htmlFor="pricing-product-view" className="erp-label">Product</label>
            <LookupSelect id="pricing-product-view" procedure="inventory.products.list" label="Product" secondaryKey="sku" filters={{ isActive: true }} value={productId} onChange={(value) => setProductId(value)} />
          </div>
        )}
        {!productId ? <EmptyState title="Select a product" description="Choose a product to inspect its prices across every active list." />
          : prices.error ? <ErrorState message={prices.error.message} onRetry={() => prices.refetch()} />
            : priceRows.length === 0 ? <EmptyState title="No prices for this product" description="Use the form above to establish the first selling price." />
              : <DataTable columns={[
                { key: 'priceList.name', label: 'Price list' },
                { key: 'priceList.currency', label: 'Currency' },
                { key: 'minQuantity', label: 'Minimum qty', format: 'quantity', align: 'right' },
                { key: 'unitPrice', label: 'Unit price', format: 'money', align: 'right' },
              ]} rows={priceRows} rowActions={canDelete ? (row) => <button type="button" className="erp-table-action text-rose-700" disabled={removePrice.isPending} onClick={async () => { if (!window.confirm('Remove this price break?')) return; await removePrice.mutateAsync({ id: String(row.id) }); await prices.refetch(); }}>Remove</button> : undefined} />}
      </section>
    </div>
  );
}
