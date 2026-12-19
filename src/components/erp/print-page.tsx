'use client';

import { useEffect, type CSSProperties, type ReactNode } from 'react';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';
import { useOrganizationPreferences } from '@/hooks/useOrganizationPreferences';
import { hasPermission } from '@/core/permissions';
import { ErrorState, LoadingTable, PrimaryButton, TextLink } from './page-primitives';
import {
  addressLines,
  printableCreditNote,
  printableInvoice,
  printablePurchaseOrder,
  printableQuote,
  type CompanyDetails,
  type PrintableDocument,
} from './printable-document';

/** The document's number, which browsers offer as the PDF's file name, and its mark if it has one. */
function documentName(printable: PrintableDocument): string {
  return [printable.number, printable.mark?.label.toUpperCase()].filter(Boolean).join(' ');
}

/**
 * The paper size is left to the print dialog. The margin boxes name the document and number its
 * pages in browsers that support them. Chromium then leaves out its own header and footer (the
 * date, the title and the web address), also at the top, where the box is empty.
 */
function pageRules(name: string): string {
  const text = 'font: 8pt Arial, Helvetica, sans-serif; color: #475569;';
  return `@page { margin: 15mm 15mm 18mm; }
@page {
  @top-left { content: ""; }
  @bottom-left { content: "${name.replace(/[^\w -]/g, '')}"; ${text} }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); ${text} }
}`;
}

/**
 * A faint diagonal label repeated down the whole sheet, so that every printed page shows it. Not
 * every browser repeats a fixed element on each page; a background continues in all of them.
 */
function watermark(label: string): CSSProperties {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="260"><text x="320" y="130" text-anchor="middle" dominant-baseline="middle" transform="rotate(-18 320 130)" font-family="Arial, Helvetica, sans-serif" font-size="72" font-weight="900" fill="#be123c" fill-opacity="0.13">${label.toUpperCase()}</text></svg>`;
  return {
    backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
    backgroundPosition: 'center top',
    backgroundRepeat: 'repeat-y',
  };
}

function AddressLines({ lines }: { lines: string[] }) {
  return lines.map((line, index) => <p key={index}>{line}</p>);
}

function Party({ label, name, address, taxId }: PrintableDocument['parties'][number]) {
  return (
    <section className="wrap-anywhere">
      <h2 className="text-xs font-bold uppercase tracking-wide text-slate-600">{label}</h2>
      <p className="mt-1 font-semibold">{name}</p>
      <AddressLines lines={address} />
      {taxId ? <p>Tax ID: {taxId}</p> : null}
    </section>
  );
}

// The cells, not the rows, carry the lines: they are drawn reliably on headings repeated by the browser.
const headCell = 'border-b-2 border-slate-900 px-2 py-1.5 align-bottom first:pl-0 last:pr-0';
const bodyCell = 'border-b border-slate-300 px-2 py-1.5 align-top first:pl-0 last:pr-0';
const numeric = 'text-right whitespace-nowrap tabular-nums';

/**
 * The sheet that is printed. When printing, the app's styles hide every header, aside and button
 * element, so it uses none; its columns do not depend on the width of the screen; and no box
 * scrolls, because browsers do not continue a scrolling box on the next page.
 */
function DocumentSheet({ printable, company }: { printable: PrintableDocument; company: CompanyDetails }) {
  const { title, number, mark, facts, parties, lines, hasDiscounts, totals, payable, notes, notesLabel = 'Notes' } = printable;
  return (
    <article
      className="mx-auto max-w-[210mm] bg-white p-5 text-sm leading-5 text-slate-950 shadow-lg [print-color-adjust:exact] sm:p-[15mm] print:max-w-none print:p-0 print:shadow-none"
      style={mark ? watermark(mark.label) : undefined}
    >
      {mark ? (
        <div className="mb-6 break-inside-avoid border-4 border-rose-700 px-4 py-3 text-center text-rose-800">
          <p className="text-3xl font-black uppercase tracking-[0.2em]">{mark.label}</p>
          <p className="mt-1 font-semibold">{mark.text}</p>
        </div>
      ) : null}

      <div className="grid gap-8 sm:grid-cols-2 print:grid-cols-2">
        <div className="wrap-anywhere">
          <p className="text-lg font-bold">{company.name}</p>
          <AddressLines lines={addressLines(company.address)} />
          {company.taxId ? <p>Tax ID: {company.taxId}</p> : null}
          {company.email ? <p>{company.email}</p> : null}
          {company.phone ? <p>{company.phone}</p> : null}
        </div>
        <div className="sm:justify-self-end print:justify-self-end">
          <h1 className="text-2xl font-bold">{title} <span className="whitespace-nowrap">{number}</span></h1>
          <dl className="mt-2 grid grid-cols-[auto_auto] gap-x-6">
            {facts.map((fact) => (
              <div key={fact.label} className="contents">
                <dt className="text-slate-600">{fact.label}</dt>
                <dd className="text-right font-semibold">{fact.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      <div className="mt-6 grid gap-8 sm:grid-cols-2 print:grid-cols-2">
        {parties.map((party) => <Party key={party.label} {...party} />)}
      </div>

      <div className="mt-6 overflow-x-auto print:overflow-visible">
        <table className="w-full border-separate border-spacing-0 text-left text-[13px] leading-5" aria-label="Lines">
          {/* Browsers repeat the headings on every page if they cannot be split. */}
          <thead className="break-inside-avoid">
            <tr>
              <th scope="col" className={headCell}>SKU</th>
              <th scope="col" className={`${headCell} w-full min-w-32`}>Item</th>
              <th scope="col" className={`${headCell} ${numeric}`}>Quantity</th>
              <th scope="col" className={headCell}>Unit</th>
              <th scope="col" className={`${headCell} ${numeric}`}>Unit price</th>
              {hasDiscounts ? <th scope="col" className={`${headCell} ${numeric}`}>Discount</th> : null}
              <th scope="col" className={`${headCell} ${numeric}`}>Total</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => (
              <tr key={index} className="break-inside-avoid">
                {/* A short SKU stays on one line; a long one may break anywhere. */}
                <td className={`${bodyCell} ${line.sku.length > 20 ? 'min-w-24 wrap-anywhere' : 'whitespace-nowrap'}`}>{line.sku}</td>
                <td className={`${bodyCell} wrap-anywhere`}>{line.name}</td>
                <td className={`${bodyCell} ${numeric}`}>{line.quantity}</td>
                <td className={`${bodyCell} whitespace-nowrap`}>{line.unit}</td>
                <td className={`${bodyCell} ${numeric}`}>{line.unitPrice}</td>
                {hasDiscounts ? <td className={`${bodyCell} ${numeric}`}>{line.discount ?? '—'}</td> : null}
                <td className={`${bodyCell} ${numeric}`}>{line.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Kept in one piece and on the page of the last line. On a phone the totals come first. */}
      <div className="mt-3 grid gap-6 break-inside-avoid break-before-avoid sm:grid-cols-2 print:grid-cols-2">
        <section aria-label="Totals" className="sm:order-1 sm:col-start-2 print:order-1 print:col-start-2">
          <dl>
            {totals.map((total) => (
              <div key={total.label} className={`flex justify-between gap-6 py-1 ${total.strong ? 'border-t border-slate-900 font-bold' : ''}`}>
                <dt>{total.label}</dt>
                <dd className="whitespace-nowrap tabular-nums">{total.value}</dd>
              </div>
            ))}
          </dl>
        </section>
        {payable && company.paymentInstructions ? (
          <section className="py-1 wrap-anywhere">
            <h2 className="font-bold">Payment instructions</h2>
            <p className="whitespace-pre-wrap">{company.paymentInstructions}</p>
          </section>
        ) : null}
      </div>

      {notes?.trim() ? (
        <section className="mt-6 break-inside-avoid wrap-anywhere">
          <h2 className="font-bold">{notesLabel}</h2>
          <p className="whitespace-pre-wrap">{notes}</p>
        </section>
      ) : null}
    </article>
  );
}

interface DocumentQuery<T> {
  data: T | null | undefined;
  error: { message: string; data?: { code?: string } | null } | null;
  isLoading: boolean;
  refetch: () => unknown;
}

function PrintMessage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="erp-card mx-auto max-w-xl p-6 text-sm leading-6 text-slate-600" role="alert">
      <h1 className="text-lg font-bold text-slate-950">{title}</h1>
      <p className="mt-2">{children}</p>
    </div>
  );
}

function PrintPage<T>({
  noun,
  listPath,
  number,
  query,
  toPrintable,
  refusal,
}: {
  noun: string;
  listPath: string;
  number: string;
  query: DocumentQuery<T>;
  toPrintable: (record: T) => PrintableDocument;
  /** Why a record cannot be printed, if it cannot. */
  refusal?: (record: T) => string | undefined;
}) {
  const { user } = useAuth();
  const company = trpc.admin.organization.companyDetails.useQuery(undefined, { retry: false });
  const preferences = useOrganizationPreferences();
  // Without the company details or the organization's formats, the document would be wrong.
  const failed = [query, company, preferences].find((request) => request.error);
  const refused = query.data ? refusal?.(query.data) : undefined;
  const ready = !failed && !refused && query.data && company.data
    ? { printable: toPrintable(query.data), company: company.data }
    : null;
  const name = ready ? documentName(ready.printable) : '';

  useEffect(() => {
    if (!name) return;
    const previousTitle = document.title;
    document.title = name;
    return () => { document.title = previousTitle; };
  }, [name]);

  let content: ReactNode;
  if (query.error?.data?.code === 'FORBIDDEN') {
    content = (
      <PrintMessage title={`You cannot open this ${noun}`}>
        Your account has no access to {noun}s. Ask an administrator if you need it.
      </PrintMessage>
    );
  } else if (query.error?.data?.code === 'NOT_FOUND' || query.data === null) {
    content = (
      <PrintMessage title={`${noun.charAt(0).toUpperCase()}${noun.slice(1)} ${number} was not found`}>
        It may have been deleted, or the address of this page may be wrong.
      </PrintMessage>
    );
  } else if (refused) {
    content = <PrintMessage title={`${noun.charAt(0).toUpperCase()}${noun.slice(1)} ${number} cannot be printed here`}>{refused}</PrintMessage>;
  } else if (failed?.error) {
    content = (
      <div className="erp-card mx-auto max-w-[210mm] p-1">
        <ErrorState message={failed.error.message} onRetry={() => failed.refetch()} />
      </div>
    );
  } else if (!ready) {
    content = <div className="erp-card mx-auto max-w-[210mm]"><LoadingTable columns={4} /></div>;
  } else {
    const company = ready.printable.company ?? ready.company;
    const { address, taxId, email, phone, paymentInstructions } = company;
    const noDetails = !address && !taxId && !email && !phone && !paymentInstructions;
    const settings = <TextLink href="/administration/organization">Organization settings</TextLink>;
    content = (
      <>
        <style>{pageRules(name)}</style>
        {noDetails && hasPermission(user?.permissions ?? [], 'settings.update') ? (
          <p className="mx-auto mb-4 max-w-[210mm] rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900 print:hidden">
            {ready.printable.company ? (
              <>
                This {noun} was issued without company details, and an issued {noun} does not change. Enter them in {settings} so
                that the next ones have them.
              </>
            ) : (
              <>
                Your company details are empty, so only the organization name is printed. Add your address, tax ID, contact
                details and payment instructions in {settings}.
              </>
            )}
          </p>
        ) : null}
        <DocumentSheet printable={ready.printable} company={company} />
      </>
    );
  }

  return (
    <>
      <div className="mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm print:hidden">
        <TextLink href={listPath}>Back to {noun}s</TextLink>
        <PrimaryButton disabled={!ready} onClick={() => window.print()}>Print or save as PDF</PrimaryButton>
        {ready ? (
          <p className="w-full text-slate-600">
            For a file, choose “Save as PDF” in the print dialog. If your browser adds a date or web address to the
            pages, turn off its “Headers and footers” option there.
          </p>
        ) : null}
      </div>
      {content}
    </>
  );
}

export function PrintQuotePage({ number }: { number: string }) {
  const query = trpc.sales.quotes.getByNumber.useQuery({ quoteNumber: number }, { retry: false });
  return <PrintPage noun="quote" listPath="/sales/quotes" number={number} query={query} toPrintable={printableQuote} />;
}

/**
 * An opening invoice was issued by the company's previous system. Only its open amount was brought
 * over, so a print from here would be a second, different invoice with the same number.
 */
const issuedElsewhere = (invoice: { openingDate: Date | null }) => invoice.openingDate
  ? 'It was issued by your previous system, and only its open amount was brought over, without its lines and tax. ' +
    'Send your customer a copy from there or from your files.'
  : undefined;

export function PrintInvoicePage({ number }: { number: string }) {
  const query = trpc.sales.invoices.getByNumber.useQuery({ invoiceNumber: number }, { retry: false });
  return (
    <PrintPage noun="invoice" listPath="/sales/invoices" number={number} query={query} toPrintable={printableInvoice} refusal={issuedElsewhere} />
  );
}

export function PrintCreditNotePage({ number }: { number: string }) {
  const query = trpc.sales.creditNotes.getByNumber.useQuery({ creditNoteNumber: number }, { retry: false });
  return <PrintPage noun="credit note" listPath="/sales/credit-notes" number={number} query={query} toPrintable={printableCreditNote} />;
}

export function PrintPurchaseOrderPage({ number }: { number: string }) {
  const query = trpc.purchasing.purchaseOrders.getByNumber.useQuery({ orderNumber: number }, { retry: false });
  return (
    <PrintPage noun="purchase order" listPath="/purchasing/purchase-orders" number={number} query={query} toPrintable={printablePurchaseOrder} />
  );
}
