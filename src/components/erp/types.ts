export type FieldKind =
  | 'text'
  | 'email'
  | 'password'
  | 'tel'
  | 'number'
  | 'date'
  | 'textarea'
  | 'select'
  | 'boolean'
  | 'lookup';

export interface SelectOption {
  label: string;
  value: string;
}

export interface FieldConfig {
  name: string;
  label: string;
  kind?: FieldKind;
  required?: boolean;
  placeholder?: string;
  help?: string;
  options?: SelectOption[];
  lookupPath?: string;
  lookupLabel?: string;
  lookupSecondary?: string;
  /** Server-side filters for the lookup list procedure; defaults to { isActive: true }. */
  lookupInput?: Record<string, unknown>;
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: string | number | boolean;
  fullWidth?: boolean;
  createOnly?: boolean;
  updateOnly?: boolean;
}

export interface ColumnConfig {
  key: string;
  label: string;
  format?: 'text' | 'money' | 'date' | 'datetime' | 'status' | 'boolean' | 'quantity';
  secondaryKey?: string;
  align?: 'left' | 'right';
}

export interface LineConfig {
  label: string;
  fields: FieldConfig[];
}

export interface RowActionConfig {
  label: string;
  procedure: string;
  input: (row: Record<string, unknown>) => Record<string, unknown>;
  visible?: (row: Record<string, unknown>) => boolean;
  tone?: 'default' | 'positive' | 'danger';
  confirm?: string;
  prompt?: string;
  permission?: string;
  ownerOnly?: boolean;
  hideForCurrentUser?: boolean;
  result?: (value: unknown) => {
    title: string;
    description: string;
    valueLabel?: string;
    value?: string;
    warning?: string;
  };
}

export interface ResourceConfig {
  eyebrow: string;
  title: string;
  description: string;
  noun: string;
  listProcedure: string;
  createProcedure?: string;
  updateProcedure?: string;
  createPermission?: string;
  updatePermission?: string;
  detailProcedure?: string;
  listInput?: Record<string, unknown>;
  paginated?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  statusOptions?: SelectOption[];
  statusParam?: string;
  fields: FieldConfig[];
  columns: ColumnConfig[];
  lineConfig?: LineConfig;
  rowActions?: RowActionConfig[];
  allowCreate?: boolean;
  allowEdit?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  unavailableMessage?: string;
}
