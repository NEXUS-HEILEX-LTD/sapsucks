import type { Prisma } from '@prisma/client';
import { settingsObject } from './business-date';

/** What printed documents show about the organization. All but the name is optional. */
export interface CompanyDetails {
  name: string;
  address: { street?: string; city?: string; state?: string; zip?: string; country?: string } | null;
  taxId: string | null;
  email: string | null;
  phone: string | null;
  paymentInstructions: string | null;
}

/** The organization's name and the company details of its settings. */
export function companyDetailsOf(organization: { name: string; settings: Prisma.JsonValue }): CompanyDetails {
  const settings = settingsObject(organization.settings) as Partial<CompanyDetails>;
  return {
    name: organization.name,
    address: settings.address ?? null,
    taxId: settings.taxId ?? null,
    email: settings.email ?? null,
    phone: settings.phone ?? null,
    paymentInstructions: settings.paymentInstructions ?? null,
  };
}
