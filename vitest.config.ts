import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./src/test/setup.ts'],
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
          exclude: ['src/integration/**'],
        },
      },
      {
        // These share one PostgreSQL database (DATABASE_URL), so their files run one at a time.
        // Without a database they are skipped.
        extends: true,
        test: {
          name: 'database',
          include: ['src/integration/**/*.test.ts'],
          maxWorkers: 1,
          sequence: { groupOrder: 1 },
        },
      },
    ],
    env: {
      JWT_SECRET: 'vitest-only-secret-with-at-least-32-characters',
      JWT_EXPIRES_IN: '15m',
      REFRESH_TOKEN_EXPIRY_DAYS: '7',
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      // The business modules and shared helpers are where most defects have been found; measure
      // them too, so a coverage drop there fails the build.
      include: [
        'src/core/auth/**/*.ts',
        'src/core/permissions/**/*.ts',
        'src/core/security/**/*.ts',
        'src/server/trpc/**/*.ts',
        'src/modules/**/*.ts',
        'src/shared/**/*.ts',
      ],
      exclude: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
      thresholds: {
        branches: 65,
        functions: 75,
        lines: 75,
        statements: 75,
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@/core': path.resolve(__dirname, './src/core'),
      '@/modules': path.resolve(__dirname, './src/modules'),
      '@/shared': path.resolve(__dirname, './src/shared'),
      '@/components': path.resolve(__dirname, './src/components'),
      '@/lib': path.resolve(__dirname, './src/lib'),
    },
  },
});
