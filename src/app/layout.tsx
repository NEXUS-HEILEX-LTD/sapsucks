import type { Metadata } from 'next';
import './globals.css';
import { TRPCProvider } from '@/lib/trpc/provider';
import { AuthProvider } from '@/hooks/useAuth';

export const metadata: Metadata = {
  title: 'SAPSucks - Open Source ERP',
  description: 'Free and open source alternative to SAP ERP',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <AuthProvider>
          <TRPCProvider>{children}</TRPCProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
