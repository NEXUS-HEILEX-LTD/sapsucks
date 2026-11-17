import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appRouter } from '@/server/trpc/root';
import { resourceConfigs } from './configs';
import type { FieldConfig, ResourceConfig } from './types';

/*
 * The ERP screens look procedures up by name at runtime (resolvePath), so a typo or a renamed
 * procedure only fails in the browser. These tests check every configured name against appRouter.
 */

interface ProcedureDefinition {
  _def: { type: 'query' | 'mutation' | 'subscription'; inputs: Array<{ parse(value: unknown): unknown }> };
}

const procedures = (appRouter as unknown as { _def: { procedures: Record<string, ProcedureDefinition> } })
  ._def.procedures;

const componentDirectory = path.dirname(new URL(import.meta.url).pathname);

const PROCEDURE_NAME = /^[a-z]+(?:\.[A-Za-z]+)+$/;

function configuredFields(config: ResourceConfig): FieldConfig[] {
  return [...config.fields, ...(config.lineConfig?.fields ?? [])];
}

function configuredLookups(): string[] {
  return Object.values(resourceConfigs as Record<string, ResourceConfig>).flatMap((config) =>
    configuredFields(config).flatMap((field) => (field.lookupPath ? [field.lookupPath] : []))
  );
}

/** Procedure names written as literals in the hand-built pages (resolvePath calls and picker props). */
function pageProcedureLiterals(): string[] {
  const names = new Set<string>();
  for (const file of readdirSync(componentDirectory)) {
    if (!file.endsWith('.tsx')) continue;
    const source = readFileSync(path.join(componentDirectory, file), 'utf8');
    for (const match of source.matchAll(/resolvePath\(\s*trpc\s*,\s*'([^'$]+)'\s*\)/g)) names.add(match[1]);
    for (const match of source.matchAll(/procedure="([^"]+)"/g)) names.add(match[1]);
    for (const match of source.matchAll(/procedure=\{([^}]*)\}/g)) {
      for (const literal of match[1].matchAll(/'([^']+)'/g)) names.add(literal[1]);
    }
  }
  return [...names].filter((name) => PROCEDURE_NAME.test(name));
}

function pickerProcedureLiterals(): string[] {
  const names = new Set<string>();
  for (const file of readdirSync(componentDirectory)) {
    if (!file.endsWith('.tsx')) continue;
    const source = readFileSync(path.join(componentDirectory, file), 'utf8');
    for (const match of source.matchAll(/<LookupSelect[^>]*?procedure=(?:"([^"]+)"|\{([^}]*)\})/g)) {
      if (match[1]) names.add(match[1]);
      for (const literal of (match[2] ?? '').matchAll(/'([^']+)'/g)) names.add(literal[1]);
    }
  }
  return [...names].filter((name) => PROCEDURE_NAME.test(name));
}

describe('UI procedure names', () => {
  const configs = Object.entries(resourceConfigs as Record<string, ResourceConfig>);

  it.each(configs)('%s resource references existing procedures of the right kind', (_key, config) => {
    const expectations: Array<[string | undefined, 'query' | 'mutation']> = [
      [config.listProcedure, 'query'],
      [config.detailProcedure, 'query'],
      [config.createProcedure, 'mutation'],
      [config.updateProcedure, 'mutation'],
      ...(config.rowActions ?? []).map((action) => [action.procedure, 'mutation'] as [string, 'mutation']),
      ...configuredFields(config).map((field) => [field.lookupPath, 'query'] as [string | undefined, 'query']),
    ];
    for (const [name, type] of expectations) {
      if (!name) continue;
      expect(procedures[name], `${name} is not an appRouter procedure`).toBeDefined();
      expect(procedures[name]._def.type, `${name} should be a ${type}`).toBe(type);
    }
  });

  it('only uses existing procedures in hand-built pages', () => {
    const names = pageProcedureLiterals();
    expect(names.length).toBeGreaterThan(5);
    const missing = names.filter((name) => !procedures[name]);
    expect(missing).toEqual([]);
  });

  it.each([...new Set([...configuredLookups(), ...pickerProcedureLiterals()])])(
    '%s supports server-side search, paging and id resolution for pickers',
    (name) => {
      const procedure = procedures[name];
      expect(procedure, `${name} is not an appRouter procedure`).toBeDefined();
      const parsed = procedure._def.inputs[0].parse({
        ids: ['record-1'],
        page: 2,
        pageSize: 5,
        search: 'needle',
      }) as Record<string, unknown>;
      expect(parsed).toMatchObject({ ids: ['record-1'], page: 2, pageSize: 5, search: 'needle' });
    }
  );
});
