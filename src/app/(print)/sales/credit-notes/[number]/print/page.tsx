import { PrintCreditNotePage } from '@/components/erp/print-page';

export default async function Page({ params }: { params: Promise<{ number: string }> }) {
  return <PrintCreditNotePage number={(await params).number} />;
}
