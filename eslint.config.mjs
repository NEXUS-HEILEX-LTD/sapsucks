import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  // These generic ERP renderers intentionally operate on heterogeneous tRPC
  // records and procedure proxies whose concrete shape is selected at runtime.
  {
    files: [
      'src/components/erp/dashboard-page.tsx',
      'src/components/erp/organization-page.tsx',
      'src/components/erp/page-primitives.tsx',
      'src/components/erp/payments-page.tsx',
      'src/components/erp/reports-page.tsx',
      'src/components/erp/stock-page.tsx',
      'src/components/erp/utils.ts',
    ],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    files: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  globalIgnores(['.next/**', 'coverage/**', 'playwright-report/**', 'test-results/**', 'next-env.d.ts']),
]);
