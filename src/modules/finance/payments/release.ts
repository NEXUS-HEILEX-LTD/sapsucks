import type { Prisma } from '@prisma/client';
import { isoDay, laterDay } from '@/shared/business-date';
import { writeAudit, type TransactionClient } from '@/shared/db/erp';
import { DomainError } from '@/shared/domain';
import { minDecimal, sumDecimals, toDecimal, type Decimal } from '@/shared/money';
import { withAllocation } from './service';

/*
 * A credit note can leave less to pay on an invoice than was already paid. The payments then don't
 * belong to the invoice in full any more: the excess is released, which makes it money on the
 * customer's account again, to be refunded or applied to another invoice.
 *
 * An application is never changed or deleted. Its release is an application of the negative amount,
 * from the day both the credit note and the application count. So the applications up to any day
 * still add up to what was applied on that day, and aging shows past days as they were.
 */

interface Application {
  paymentId: string;
  amount: Decimal;
  appliedOn: Date;
}

/** Which applications to release, and from which day, so that `amount` less is applied. */
export function planReleases(applications: Application[], amount: Decimal, date: Date): Application[] {
  // Earlier releases count against what their payment has applied.
  const applied = new Map<string, Decimal>();
  for (const application of applications) {
    applied.set(application.paymentId, toDecimal(applied.get(application.paymentId)).plus(application.amount));
  }
  const releases: Application[] = [];
  let left = amount;
  // The last to be applied go first: they paid what is no longer owed.
  const latestFirst = applications
    .filter((application) => application.amount.greaterThan(0))
    .sort((a, b) => b.appliedOn.getTime() - a.appliedOn.getTime());
  for (const { paymentId, amount: applicable, appliedOn } of latestFirst) {
    const released = minDecimal(minDecimal(applicable, applied.get(paymentId)!), left);
    if (released.isZero()) continue;
    applied.set(paymentId, applied.get(paymentId)!.minus(released));
    left = left.minus(released);
    releases.push({ paymentId, amount: released, appliedOn: laterDay(appliedOn, date) });
  }
  if (!left.isZero()) throw new DomainError('The payments applied to this invoice do not add up to its paid amount', 'CONFLICT');
  return releases;
}

const perPayment = (applications: Application[]) =>
  [...new Set(applications.map((application) => application.paymentId))].map((paymentId) => ({
    paymentId,
    amount: sumDecimals(applications.filter((application) => application.paymentId === paymentId).map(({ amount }) => amount)),
  }));

interface CreditedInvoice {
  orgId: string;
  actorId: string;
  invoice: { id: string; invoiceNumber: string };
  creditNote: { id: string; creditNoteNumber: string };
}

/** Releases `amount` of the payments applied to a credited invoice. */
export async function releasePayments(
  tx: TransactionClient,
  { orgId, actorId, invoice, creditNote }: CreditedInvoice,
  amount: Decimal,
  date: Date
): Promise<void> {
  const applications = await tx.finPaymentApplication.findMany({
    where: { invoiceId: invoice.id, payment: { orgId, reversedAt: null } },
    select: { paymentId: true, amount: true, appliedOn: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const releases = planReleases(applications, amount, date);
  await tx.finPaymentApplication.createMany({
    data: releases.map((release) => ({
      ...release,
      amount: release.amount.negated(),
      invoiceId: invoice.id,
      creditNoteId: creditNote.id,
    })),
  });
  for (const { paymentId, amount: released } of perPayment(releases)) {
    await writeAudit(tx, {
      orgId,
      userId: actorId,
      entityType: 'FinPayment',
      entityId: paymentId,
      action: 'RELEASE',
      newValues: { released: released.toNumber(), invoiceNumber: invoice.invoiceNumber, creditNoteNumber: creditNote.creditNoteNumber },
    });
  }
}

/** The releases of a credit note with their payments, as applyAgain needs them. */
export const releasesOfCreditNote = {
  where: { amount: { lt: 0 } },
  include: { payment: { include: { applications: true, refunds: true } } },
} satisfies Prisma.SalesCreditNote$paymentApplicationsArgs;

type Release = Prisma.FinPaymentApplicationGetPayload<typeof releasesOfCreditNote>;

/**
 * Applies to the invoice again what a credit note had released, as the credit note is cancelled on
 * `date`. Returns the sum. Throws if some of that money is no longer on account; `remedy` says what
 * to do then. A payment that was reversed since has nothing to apply.
 */
export async function applyAgain(
  tx: TransactionClient,
  { orgId, actorId, invoice, creditNote }: CreditedInvoice,
  releases: Release[],
  date: Date,
  remedy: string
): Promise<Decimal> {
  const standing = releases.filter((release) => !release.payment.reversedAt);
  const again = standing.map(({ paymentId, amount, appliedOn }) => ({
    paymentId,
    amount: amount.negated(),
    appliedOn: laterDay(appliedOn, date),
  }));
  for (const { paymentId, amount } of perPayment(again)) {
    const { payment } = standing.find((release) => release.paymentId === paymentId)!;
    const { unappliedAmount } = withAllocation(payment);
    if (amount.greaterThan(unappliedAmount)) {
      throw new DomainError(
        `This credit note put ${amount.toFixed(2)} of the payment of ${isoDay(payment.date)} on the customer's account, ` +
          `and ${amount.minus(unappliedAmount).toFixed(2)} of it has been refunded or applied to another invoice since. ${remedy}`,
        'CONFLICT'
      );
    }
    await writeAudit(tx, {
      orgId,
      userId: actorId,
      entityType: 'FinPayment',
      entityId: paymentId,
      action: 'APPLY',
      newValues: { applied: amount.toNumber(), invoiceNumber: invoice.invoiceNumber, creditNoteNumber: creditNote.creditNoteNumber },
    });
  }
  await tx.finPaymentApplication.createMany({
    data: again.map((application) => ({ ...application, invoiceId: invoice.id, creditNoteId: creditNote.id })),
  });
  return sumDecimals(again.map((application) => application.amount));
}
