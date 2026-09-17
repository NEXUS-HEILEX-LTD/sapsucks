'use client';

import { resourceConfigs, type ResourceConfigKey } from './configs';
import { ResourcePage } from './resource-page';

export function ConfiguredResourcePage({ resource }: { resource: ResourceConfigKey }) {
  return <ResourcePage config={resourceConfigs[resource]} />;
}

