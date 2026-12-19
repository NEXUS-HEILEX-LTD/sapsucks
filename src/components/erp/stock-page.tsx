'use client';

import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { hasPermission } from '@/core/permissions';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { LookupSelect, type LookupRow } from './lookup-select';
import { DataTable, EmptyState, ErrorState, LoadingTable, PageHeader, PrimaryButton, SecondaryButton } from './page-primitives';
import { formatNumber, normalizeRows } from './utils';

export function StockPage() {
  const { user } = useAuth();
  const { currency, defaultWarehouseId: configuredWarehouseId } = useOrganizationPreferences();
  const [warehouseId, setWarehouseId] = useState('');
  const [pickedWarehouse, setPickedWarehouse] = useState<LookupRow | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transfer, setTransfer] = useState({ fromWarehouseId: '', toWarehouseId: '', productId: '', quantity: '1', reason: '' });
  const [message, setMessage] = useState('');
  const utils = trpc.useUtils();
  // Start with the organization's default warehouse; otherwise the first active one.
  const firstWarehouse = trpc.inventory.warehouses.list.useQuery(
    configuredWarehouseId ? { ids: [configuredWarehouseId], page: 1, pageSize: 1 } : { isActive: true, page: 1, pageSize: 1 },
    { retry: false },
  );
  const defaultWarehouse: LookupRow | undefined = normalizeRows(firstWarehouse.data)[0];
  const selectedWarehouseId = warehouseId || String(defaultWarehouse?.id ?? '');
  const stock = trpc.inventory.stock.getStockByWarehouse.useQuery(
    { warehouseId: selectedWarehouseId },
    { enabled: Boolean(selectedWarehouseId), retry: false },
  );
  const movements = trpc.inventory.stock.getMovements.useQuery(
    { warehouseId: selectedWarehouseId || undefined, limit: 50 },
    { retry: false },
  );
  const transferMutation = trpc.inventory.stock.transfer.useMutation({ retry: false });
  const stockRows: Record<string, unknown>[] = normalizeRows(stock.data).map((row) => ({ ...row, currency }));
  const movementRows = normalizeRows(movements.data);
  const canAdjust = hasPermission(user?.permissions ?? [], 'inventory.adjustments.create');
  const canTransfer = hasPermission(user?.permissions ?? [], 'inventory.stock.transfer');

  const submitTransfer = async (event: FormEvent) => {
    event.preventDefault();
    setMessage('');
    try {
      await transferMutation.mutateAsync({
        fromWarehouseId: transfer.fromWarehouseId,
        toWarehouseId: transfer.toWarehouseId,
        productId: transfer.productId,
        quantity: Number(transfer.quantity),
        reason: transfer.reason || undefined,
      });
      setTransferOpen(false);
      setTransfer((current) => ({ ...current, toWarehouseId: '', productId: '', quantity: '1', reason: '' }));
      await utils.inventory.stock.invalidate();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The transfer could not be completed.');
    }
  };

  const selectedWarehouse = warehouseId ? pickedWarehouse : defaultWarehouse;
  const onHand = stockRows.reduce((sum, item) => sum + Number(item.quantity ?? 0), 0);
  const reserved = stockRows.reduce((sum, item) => sum + Number(item.reserved ?? 0), 0);
  const available = stockRows.reduce((sum, item) => sum + Number(item.available ?? Number(item.quantity ?? 0) - Number(item.reserved ?? 0)), 0);

  return (
    <>
      <PageHeader
        eyebrow="Inventory"
        title="Stock overview"
        description="See on-hand, reserved, and available quantities by warehouse and trace every movement."
        actions={canAdjust || canTransfer ? (
          <>
            {canAdjust ? <Link href="/inventory/adjustments?new=1" className="erp-button erp-button-secondary">New adjustment</Link> : null}
            {canTransfer ? <PrimaryButton onClick={() => {
              setTransfer((current) => ({ ...current, fromWarehouseId: selectedWarehouseId }));
              setTransferOpen(true);
            }}>Transfer stock</PrimaryButton> : null}
          </>
        ) : undefined}
      />

      <section className="mb-5 grid gap-4 lg:grid-cols-[1.2fr_repeat(3,1fr)]">
        <article className="erp-card p-5">
          <label htmlFor="stock-warehouse" className="erp-label">Warehouse</label>
          <LookupSelect
            id="stock-warehouse"
            procedure="inventory.warehouses.list"
            label="Warehouse"
            secondaryKey="code"
            filters={{ isActive: true }}
            value={selectedWarehouseId}
            onChange={(value, row) => { setWarehouseId(value); setPickedWarehouse(row); }}
          />
          <p className="mt-2 text-xs text-slate-500">{selectedWarehouse?.isDefault ? 'Default fulfillment warehouse' : 'Warehouse-level inventory'}</p>
        </article>
        {[
          ['On hand', onHand, 'Physical quantity'],
          ['Reserved', reserved, 'Committed to demand'],
          ['Available', available, 'Ready to promise'],
        ].map(([label, value, detail]) => (
          <article key={String(label)} className="erp-card p-5">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">{label}</p>
            <p className="mt-3 text-2xl font-bold text-slate-950">{stock.isLoading ? '—' : formatNumber(value, 4)}</p>
            <p className="mt-2 text-xs text-slate-500">{detail}</p>
          </article>
        ))}
      </section>

      <section className="erp-card overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="font-semibold text-slate-950">Warehouse stock</h2>
          <p className="mt-0.5 text-xs text-slate-500">Current quantity position by product</p>
        </div>
        {!selectedWarehouseId ? <EmptyState title="Choose a warehouse" description="Select a warehouse above to inspect its stock position." />
          : stock.isLoading ? <LoadingTable columns={5} />
            : stock.error ? <ErrorState message={stock.error.message} onRetry={() => stock.refetch()} />
              : stockRows.length === 0 ? <EmptyState title="No stock in this warehouse" description="Receive goods, or enter what you already had under Finance → Opening balances." />
                : <DataTable columns={[
                  { key: 'product.sku', label: 'SKU' },
                  { key: 'product.name', label: 'Product' },
                  { key: 'quantity', label: 'On hand', format: 'quantity', align: 'right' },
                  { key: 'reserved', label: 'Reserved', format: 'quantity', align: 'right' },
                  { key: 'available', label: 'Available', format: 'quantity', align: 'right' },
                  { key: 'product.reorderLevel', label: 'Reorder at (all warehouses)', format: 'quantity', align: 'right' },
                ]} rows={stockRows} />}
      </section>

      <section className="mt-5 erp-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="font-semibold text-slate-950">Movement history</h2>
            <p className="mt-0.5 text-xs text-slate-500">Most recent inventory transactions</p>
          </div>
          <button type="button" className="text-sm font-semibold text-indigo-700 hover:underline" onClick={() => movements.refetch()}>Refresh</button>
        </div>
        {movements.isLoading ? <LoadingTable columns={6} />
          : movements.error ? <ErrorState message={movements.error.message} onRetry={() => movements.refetch()} />
            : movementRows.length === 0 ? <EmptyState title="No movements found" description="Stock receipts, issues, transfers, and reservations will appear here." />
              : <DataTable columns={[
                { key: 'createdAt', label: 'Date', format: 'datetime' },
                { key: 'product.sku', label: 'SKU' },
                { key: 'product.name', label: 'Product' },
                { key: 'type', label: 'Type', format: 'status' },
                { key: 'quantity', label: 'Quantity', format: 'quantity', align: 'right' },
                { key: 'referenceType', label: 'Reference', format: 'code' },
              ]} rows={movementRows} />}
      </section>

      {transferOpen && canTransfer ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="transfer-title">
          <button type="button" className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm" onClick={() => setTransferOpen(false)} aria-label="Close transfer form" />
          <form onSubmit={submitTransfer} className="relative w-full max-w-xl rounded-3xl bg-white shadow-2xl">
            <div className="border-b border-slate-200 px-6 py-5">
              <p className="erp-eyebrow">Inventory operation</p>
              <h2 id="transfer-title" className="mt-1 text-xl font-bold text-slate-950">Transfer stock</h2>
            </div>
            <div className="grid gap-5 p-6 sm:grid-cols-2">
              {message ? <div className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800" role="alert">{message}</div> : null}
              <div><label htmlFor="transfer-from" className="erp-label">From warehouse *</label><LookupSelect id="transfer-from" procedure="inventory.warehouses.list" label="Warehouse" secondaryKey="code" filters={{ isActive: true }} required value={transfer.fromWarehouseId} onChange={(value) => setTransfer({ ...transfer, fromWarehouseId: value })} /></div>
              <div><label htmlFor="transfer-to" className="erp-label">To warehouse *</label><LookupSelect id="transfer-to" procedure="inventory.warehouses.list" label="Warehouse" secondaryKey="code" filters={{ isActive: true }} required value={transfer.toWarehouseId} onChange={(value) => setTransfer({ ...transfer, toWarehouseId: value })} /></div>
              <div className="sm:col-span-2"><label htmlFor="transfer-product" className="erp-label">Product *</label><LookupSelect id="transfer-product" procedure="inventory.products.list" label="Product" secondaryKey="sku" filters={{ isActive: true }} required value={transfer.productId} onChange={(value) => setTransfer({ ...transfer, productId: value })} /></div>
              <label><span className="erp-label">Quantity *</span><input className="erp-input" type="number" min="0.01" step="0.0001" required value={transfer.quantity} onChange={(event) => setTransfer({ ...transfer, quantity: event.target.value })} /></label>
              <label><span className="erp-label">Reason</span><input className="erp-input" value={transfer.reason} onChange={(event) => setTransfer({ ...transfer, reason: event.target.value })} placeholder="Rebalancing stock" /></label>
            </div>
            <div className="flex justify-end gap-2 rounded-b-3xl border-t border-slate-200 bg-slate-50 px-6 py-4">
              <SecondaryButton onClick={() => setTransferOpen(false)}>Cancel</SecondaryButton>
              <PrimaryButton type="submit" disabled={transferMutation.isPending}>{transferMutation.isPending ? 'Transferring…' : 'Complete transfer'}</PrimaryButton>
            </div>
          </form>
        </div>
      ) : null}
    </>
  );
}
