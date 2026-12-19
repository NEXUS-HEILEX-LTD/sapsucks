import { PrintShell } from '@/components/erp/print-shell';

export default function PrintLayout({ children }: { children: React.ReactNode }) {
  return <PrintShell>{children}</PrintShell>;
}
