import { PrintPurchaseOrderPage } from '@/components/erp/print-page';

export default async function Page({ params }: { params: Promise<{ number: string }> }) {
  return <PrintPurchaseOrderPage number={(await params).number} />;
}
