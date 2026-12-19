import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { organizationTables, rowsOf } from './organization-data';

const models = Prisma.dmmf.datamodel.models;
const modelNamed = (name: string) => models.find((model) => model.name === name)!;
const foreignKeys = (name: string) =>
  modelNamed(name).fields.filter((field) => (field.relationFromFields ?? []).length > 0);

describe('the list of organization tables', () => {
  it('has every table in the schema, so that none is missing from exports or deletion', () => {
    expect(organizationTables.map(([model]) => model).sort()).toEqual(models.map((model) => model.name).sort());
  });

  it.each(organizationTables)('reaches the organization from %s', (model, table) => {
    const fields = modelNamed(model).fields.map((field) => field.name);
    if (model === 'Organization') return;
    if (!table.parent) {
      expect(fields).toContain('orgId');
      expect(rowsOf('org-1', [model, table])).toEqual({ orgId: 'org-1' });
      return;
    }
    // A row without a parent would belong to nobody, so the link has to be required.
    const parent = foreignKeys(model).find((field) => field.name === table.parent);
    expect(parent?.isRequired).toBe(true);
    expect(modelNamed(parent!.type).fields.map((field) => field.name)).toContain('orgId');
    expect(rowsOf('org-1', [model, table])).toEqual({ [table.parent]: { orgId: 'org-1' } });
  });

  it('puts every table after the ones it refers to', () => {
    const position = new Map(organizationTables.map(([model], index) => [model as string, index]));
    const misplaced = organizationTables.flatMap(([model]) =>
      foreignKeys(model)
        .filter((field) => field.type !== model && position.get(field.type)! > position.get(model)!)
        .map((field) => `${model} must come after ${field.type}`));
    expect(misplaced).toEqual([]);
  });

  it('marks every column that looks like a secret', () => {
    const unmarked = organizationTables
      .filter(([, table]) => !table.secret)
      .flatMap(([model, table]) => modelNamed(model).fields
        .filter((field) => /hash|token|secret|password|digest/i.test(field.name) && field.type !== 'Boolean')
        .filter((field) => field.kind === 'scalar' && !table.secrets?.includes(field.name))
        .map((field) => `${model}.${field.name}`));
    expect(unmarked).toEqual([]);
  });
});
