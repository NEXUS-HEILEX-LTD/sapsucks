'use client';

import { valueAt } from './utils';

// The limits are those of the settings API.
const details = [
  { name: 'street', path: 'address.street', label: 'Street', maxLength: 200, fullWidth: true },
  { name: 'city', path: 'address.city', label: 'City', maxLength: 100 },
  { name: 'state', path: 'address.state', label: 'State / region', maxLength: 100 },
  { name: 'zip', path: 'address.zip', label: 'Postal code', maxLength: 30 },
  { name: 'country', path: 'address.country', label: 'Country', maxLength: 100 },
  { name: 'taxId', path: 'taxId', label: 'Tax ID', maxLength: 100 },
  { name: 'email', path: 'email', label: 'Email', maxLength: 254, type: 'email' },
  { name: 'phone', path: 'phone', label: 'Phone', maxLength: 50, type: 'tel' },
  { name: 'paymentInstructions', path: 'paymentInstructions', label: 'Payment instructions', maxLength: 2_000, fullWidth: true },
] as const;

export type CompanyDetailsForm = Record<(typeof details)[number]['name'], string>;

/** The company details of Organization settings as form values, empty when not set. */
export function companyDetailsForm(settings: unknown): CompanyDetailsForm {
  return Object.fromEntries(
    details.map(({ name, path }) => [name, String(valueAt(settings, path) ?? '')])
  ) as CompanyDetailsForm;
}

/** The form values as the settings API takes them: null clears an emptied detail. */
export function companyDetailsInput(form: CompanyDetailsForm) {
  const text = (value: string) => value.trim() || null;
  const { street, city, state, zip, country } = form;
  return {
    address: [street, city, state, zip, country].some(text) ? { street, city, state, zip, country } : null,
    taxId: text(form.taxId),
    email: text(form.email),
    phone: text(form.phone),
    paymentInstructions: text(form.paymentInstructions),
  };
}

export function CompanyDetailsSection({
  form,
  onChange,
}: {
  form: CompanyDetailsForm;
  onChange: (changes: Partial<CompanyDetailsForm>) => void;
}) {
  return (
    <section className="erp-card p-5 sm:p-6">
      <div className="border-b border-slate-100 pb-4">
        <h2 className="font-semibold text-slate-950">Company details</h2>
        <p className="mt-1 text-sm text-slate-500">Printed with the organization name on quotes, invoices, credit notes and purchase orders.</p>
      </div>
      <div className="mt-5 grid gap-5 sm:grid-cols-2">
        {details.map((detail) => {
          const id = `company-${detail.name}`;
          const common = {
            id,
            className: 'erp-input',
            maxLength: detail.maxLength,
            value: form[detail.name],
          };
          return (
            <div key={detail.name} className={'fullWidth' in detail ? 'sm:col-span-2' : ''}>
              <label htmlFor={id} className="erp-label">{detail.label}</label>
              {detail.name === 'paymentInstructions' ? (
                <>
                  <textarea {...common} rows={4} onChange={(event) => onChange({ [detail.name]: event.target.value })} />
                  <p className="mt-1.5 text-xs text-slate-500">Printed on invoices only. Tell customers how to pay: bank, account number and the reference to use.</p>
                </>
              ) : (
                <input
                  {...common}
                  type={'type' in detail ? detail.type : 'text'}
                  // Browsers accept addresses without a top-level domain; the server does not.
                  pattern={detail.name === 'email' ? '[^@\\s]+@[^@\\s]+\\.[^@\\s]+' : undefined}
                  title={detail.name === 'email' ? 'An address such as billing@example.com' : undefined}
                  onChange={(event) => onChange({ [detail.name]: event.target.value })}
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
