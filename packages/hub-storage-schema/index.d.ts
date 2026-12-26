export interface SQLiteStatementLike<T = unknown> {
  all(...parameters: unknown[]): T[];
  get(...parameters: unknown[]): T | undefined;
  run(...parameters: unknown[]): unknown;
}

export interface SQLiteDatabaseLike {
  exec(sql: string): unknown;
  prepare<T = Record<string, unknown>>(sql: string): SQLiteStatementLike<T>;
}

export interface HubStorageMigrationDescriptor {
  readonly id: string;
  readonly owner: string;
  readonly kind: 'sql' | 'callback';
  readonly checksumSha256: string;
  readonly expectedObjects: readonly string[];
}

export interface HubStorageMigrationResult {
  readonly id: string;
  readonly result: 'applied' | 'already-applied';
}

export interface HubStorageMigrationRecord {
  readonly id: string;
  readonly owner: string;
  readonly checksumSha256: string;
  readonly status: 'APPLIED';
  readonly startedAt: string;
  readonly appliedAt: string;
}

export interface HubStorageSchemaVerification {
  readonly status: 'verified';
  readonly packageVersion: string;
  readonly schemaVersion: 1;
  readonly integrity: 'ok';
  readonly foreignKeyViolations: 0;
  readonly migrationCount: 4;
  readonly migrations: readonly HubStorageMigrationRecord[];
  readonly objects: readonly string[];
}

export interface HubStorageMigrationOptions {
  /**
   * Must call the matching @oblivion-control-hub/nexus-sqlite-queue
   * ensureSchema() implementation with the same database handle.
   * The callback owns its SQLite transaction; it must not be wrapped
   * in a transaction opened by this package.
   */
  ensureNexusQueueSchema: (db: SQLiteDatabaseLike) => void;
  now?: Date | string | number | (() => Date | string | number);
}

export class HubStorageSchemaError extends Error {
  readonly code: string;
  readonly details?: unknown;
}

export const PACKAGE_VERSION: '0.1.0';
export const NEXUS_SCHEMA_VERSION: 1;

/**
 * Return the immutable migration sequence and source SQL checksums.
 * The Nexus migration is represented by a versioned ownership descriptor;
 * its SQL remains exclusively owned by the Nexus SQLite Queue package.
 */
export function getHubStorageMigrationPlan(): readonly HubStorageMigrationDescriptor[];

/**
 * Initialize a fresh Hub database. Existing untracked schema is rejected;
 * this is deliberately not a legacy-database adoption/migration routine.
 * No rows are seeded into projects, agents, permissions, tasks or events.
 */
export function migrateHubStorage(
  db: SQLiteDatabaseLike,
  options: HubStorageMigrationOptions
): HubStorageSchemaVerification & {
  readonly applied: readonly HubStorageMigrationResult[];
};

/** Verify migration ledger, owned schema objects, Nexus version, SQLite integrity and foreign keys. */
export function verifyHubStorageSchema(
  db: SQLiteDatabaseLike
): HubStorageSchemaVerification;
