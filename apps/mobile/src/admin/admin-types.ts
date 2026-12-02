export type LocalLabel = readonly [string, string];
export type AdminRow = Record<string, unknown>;
export type Choice = readonly [value: string, label: LocalLabel];
export type FieldType = 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object';

export type FieldShape = {
  name: string;
  type: FieldType;
  itemType?: string;
  required?: boolean;
  choices?: readonly string[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  nullable?: boolean;
};

export type Relation = {
  path: string | ((draft: AdminRow) => string | undefined);
  key: string;
  title: string;
  hint?: string;
  paged?: boolean;
  search?: string;
};

export type FormSpec = {
  path: string;
  method: 'POST' | 'PATCH' | 'PUT';
  fields: readonly FieldShape[];
  defaults?: AdminRow;
  aliases?: Record<string, string>;
  relations?: Record<string, Relation>;
  omit?: readonly string[];
  prefill?: string;
  prepare?: (row: AdminRow) => AdminRow;
  full?: boolean;
};

export type Operation = {
  label: LocalLabel;
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path?: string;
  form?: FormSpec;
  body?: (row: AdminRow) => AdminRow;
  query?: (row: AdminRow) => Record<string, string>;
  show?: (row: AdminRow) => boolean;
  confirm?: boolean;
  download?: boolean;
  result?: readonly string[];
};

export type Filter = {
  key: string;
  label: LocalLabel;
  choices?: readonly Choice[];
  relation?: Relation;
};

export type BatchRequest = { method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; path: string; body?: AdminRow; row?: AdminRow };

export type BatchSpec = {
  label: LocalLabel;
  fields?: readonly FieldShape[];
  relations?: Record<string, Relation>;
  defaults?: AdminRow;
  confirm?: boolean;
  destructive?: boolean;
  output?: 'copy-codes' | 'share-codes';
  requests: (rows: AdminRow[], body: AdminRow, parent?: string) => BatchRequest[];
};

export type Resource = {
  label: LocalLabel;
  path: string;
  key?: string;
  title?: string;
  summary?: readonly string[];
  details?: readonly string[];
  collection?: string;
  singleton?: boolean;
  toolbarOnly?: boolean;
  size?: number;
  paged?: boolean;
  localPage?: boolean;
  layout?: 'mcp-pricing';
  search?: string;
  searchPlaceholder?: LocalLabel;
  filters?: readonly Filter[];
  sort?: readonly Choice[];
  defaults?: Record<string, string>;
  query?: (row?: AdminRow) => Record<string, string>;
  create?: FormSpec;
  edit?: FormSpec;
  remove?: string;
  canChange?: (row: AdminRow, role?: string) => boolean;
  upload?: string;
  uploadAccept?: string;
  children?: readonly Resource[];
  actions?: readonly Operation[];
  batch?: readonly BatchSpec[];
  toolbar?: readonly Operation[];
  order?: {
    path: string;
    method: 'PATCH' | 'POST';
    key: string;
    children?: { path: string; title: string; parentKey: string; childrenKey: string };
  };
};
