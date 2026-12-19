import type { ComponentType } from 'react';
import type { ImportKindName } from '@/modules/imports/kinds';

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
  | 'lookup'
  | 'purchaseOrderLine'
  /** A list of values, one per line (or comma separated), sent as a string array. */
  | 'list';

export interface SelectOption {
  label: string;
  value: string;
  /** Offered only to owners. */
  ownerOnly?: boolean;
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
  /** Lookup filters taken from other form fields: { filterParam: formFieldName }. */
  lookupDependsOn?: Record<string, string>;
  /** Form fields filled from the chosen lookup row: { formFieldName: rowPath }. */
  lookupFills?: Record<string, string>;
  /** purchaseOrderLine: the header field that holds the purchase order id. */
  orderField?: string;
  /** purchaseOrderLine: whether the line is being received or billed. */
  orderLinePurpose?: 'receive' | 'bill';
  min?: number;
  max?: number;
  step?: number;
  defaultValue?: string | number | boolean;
  fullWidth?: boolean;
  createOnly?: boolean;
  updateOnly?: boolean;
  /** An empty value is sent as null (clears the field) instead of being omitted. */
  nullable?: boolean;
  /** An edit sends the field only if the user changed it, as its saved value can change elsewhere. */
  onlyIfChanged?: boolean;
  /** New records start with this organization default (Organization settings). */
  preferenceDefault?: 'taxRate' | 'defaultWarehouseId';
}

export interface ColumnConfig {
  key: string;
  label: string;
  /**
   * 'date' is a calendar date; 'instantDate' is the day of a timestamp in the organization's zone.
   * 'exactMoney' shows every decimal of amounts that are not rounded to cents. 'code' and 'action'
   * put codes such as BANK_TRANSFER into words.
   */
  format?: 'text' | 'code' | 'action' | 'money' | 'exactMoney' | 'date' | 'instantDate' | 'datetime' | 'status' | 'boolean' | 'quantity' | 'list';
  secondaryKey?: string;
  /** A remark about the record, shown under the value where a secondary value would be. */
  note?: (row: Record<string, unknown>) => string | undefined;
  align?: 'left' | 'right';
}

export interface LineConfig {
  label: string;
  fields: FieldConfig[];
  /** Offers to add every open line of the purchase order chosen in a header field. */
  purchaseOrderSource?: { orderField: string; purpose: 'receive' | 'bill' };
  /** Fills each line's price from the price lists of the customer chosen in a header field. */
  priceDefaults?: { customerField: string; priceField: string };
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

export interface RowDialogProps {
  row: Record<string, unknown>;
  onClose: () => void;
  /** Closes the dialog and reloads the list. */
  onSaved: () => Promise<void>;
}

/** A row action that opens a form of its own. */
export interface RowDialogConfig {
  label: string;
  permission: string;
  visible?: (row: Record<string, unknown>) => boolean;
  dialog: ComponentType<RowDialogProps>;
}

export interface DetailSectionProps {
  record: Record<string, unknown>;
  currency: string;
  /** Reloads the record and the list. */
  onChanged: () => Promise<void>;
}

export interface ResourceConfig {
  eyebrow: string;
  title: string;
  description: string;
  noun: string;
  /** The noun for several records, when it isn't the title. */
  plural?: string;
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
  rowDialogs?: RowDialogConfig[];
  /** Shown below the lines in the detail panel. */
  detailSection?: ComponentType<DetailSectionProps>;
  allowCreate?: boolean;
  allowEdit?: boolean;
  /** Offers to import these records from a spreadsheet to people who can create them. */
  importKind?: ImportKindName;
  /** Restricts editing to some records, for example drafts. */
  editable?: (row: Record<string, unknown>) => boolean;
  /** The printable page of a record, if it has one, offered in its row and its detail panel. */
  printPath?: (row: Record<string, unknown>) => string | undefined;
  emptyTitle?: string;
  emptyDescription?: string;
  unavailableMessage?: string;
}
