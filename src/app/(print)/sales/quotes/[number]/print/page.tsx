import { PrintQuotePage } from '@/components/erp/print-page';

export default async function Page({ params }: { params: Promise<{ number: string }> }) {
  return <PrintQuotePage number={(await params).number} />;
}
