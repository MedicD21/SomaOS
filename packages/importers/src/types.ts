import type { TransactionSql } from 'postgres';
import type { Permission } from '@soma/auth';

/** A transaction running as the signed-in user (role `authenticated`), so RLS and SQL scope checks apply. */
export type Tx = TransactionSql;

/** One field a CSV column can be mapped to. */
export type ImportField = {
  key: string;
  label: string;
  /** Must be mapped to a column. */
  required?: boolean;
  /** Header names (any case, spaces/punctuation ignored) suggested for this field. */
  aliases: readonly string[];
  /** What to put in the column, for the mapping step. */
  hint?: string;
};

/** A cell problem, keyed by field. */
export type CellError = { field: string; message: string };

/** The mapped cells of one row, by field key; only fields that are mapped are present. */
export type RawRow = Record<string, string>;

/** Validated values for one row (JSON-serialisable; stored in import_rows.data). */
export type RowValues = Record<string, string | number | boolean | null>;

export type Validated = { ok: true; values: RowValues } | { ok: false; errors: CellError[] };

/** What a row would do. `error` = the row is valid but cannot be applied (e.g. no matching member). */
export type PlannedAction = 'create' | 'update' | 'skip' | 'error';
export type Plan = { action: PlannedAction; entityId: string | null; message: string | null };

/** The outcome of writing one row. `before`/`after` are kept so the row can be undone safely. */
export type WriteResult = {
  status: 'created' | 'updated' | 'skipped';
  entityId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  message: string | null;
};

export type UndoInput = { status: 'created' | 'updated'; entityId: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null };
export type UndoResult = { status: 'undone' | 'undo_skipped'; message: string };

/**
 * An import target: what a CSV can create or update. Add one by writing a module like
 * `targets/members.ts` and appending it to IMPORT_TARGETS (registry.ts).
 *
 * Every database call receives a transaction running as the user who started the import, so RLS,
 * the SQL functions' own scope checks and the audit trigger apply exactly as on the plain pages.
 */
export type ImportTarget<Refs = unknown> = {
  key: string;
  label: string;
  description: string;
  /** Needed department-wide to import (and to see the import); checked again in SQL for every row. */
  permission: Permission;
  /** Further permissions every row needs department-wide (e.g. reading existing records to find duplicates). */
  alsoNeeds?: readonly Permission[];
  /** Module that must be on; 'admin' is always on. */
  module: string;
  fields: readonly ImportField[];
  /** At least one of these fields must be mapped (how existing records are found). */
  matchAnyOf?: readonly string[];
  /** One sentence: how rows are matched to existing records. */
  matchHelp: string;
  /** Lookup tables the validator needs (ranks, types, categories), loaded as the user. */
  loadRefs: (tx: Tx) => Promise<Refs>;
  /** Pure: turns mapped cells into values using the same zod schemas as the app's forms. */
  validate: (raw: RawRow, refs: Refs) => Validated;
  /** Keys that must be unique within one file (e.g. "employee:123"); a repeat is an error. */
  fileKeys?: (values: RowValues) => string[];
  /** Read-only: what the row would do now. */
  plan: (tx: Tx, values: RowValues) => Promise<Plan>;
  /** Writes the row (plans again first, so a re-run never duplicates). */
  write: (tx: Tx, values: RowValues) => Promise<WriteResult>;
  /** Reverses a created or updated row when that is still safe; never hard-deletes. */
  undo: (tx: Tx, row: UndoInput) => Promise<UndoResult>;
};
