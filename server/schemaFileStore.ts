import fs from 'node:fs';
import {
  CURRENT_SCHEMA_VERSION,
  migrateZionDocument,
  type MigrationResult,
  type ZionDocumentKind,
} from '../src/shared/schemaMigrations';

export interface DiskMigrationOutcome<T = Record<string, unknown>>
  extends MigrationResult<T> {
  filePath: string;
  backupPath: string | null;
}

/**
 * Opens a Zion JSON file from disk, runs the schema migration chain if older than `CURRENT_SCHEMA_VERSION`,
 * writes a `.bak-<originalVersion>` backup next to the original before updating, and logs what changed.
 * If the file's `schemaVersion` is NEWER than `CURRENT_SCHEMA_VERSION`, returns `readOnly: true` and
 * NEVER modifies or overwrites the file on disk.
 */
export function openAndMigrateJsonFileOnDisk<T = Record<string, unknown>>(
  filePath: string,
  kind: ZionDocumentKind
): DiskMigrationOutcome<T> {
  const rawBytes = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(rawBytes) as Record<string, unknown>;
  const res = migrateZionDocument<T>(parsed, kind);

  if (res.readOnly) {
    console.warn(
      `[Zion Schema Guard] ${filePath}: ${res.readOnlyReason}`
    );
    return {
      ...res,
      filePath,
      backupPath: null,
    };
  }

  let backupPath: string | null = null;
  if (res.migrated) {
    const candidateBackup = `${filePath}.bak-${res.originalVersion}`;
    backupPath = candidateBackup;
    if (!fs.existsSync(candidateBackup)) {
      fs.writeFileSync(candidateBackup, rawBytes, 'utf8');
    }
    fs.writeFileSync(
      filePath,
      JSON.stringify(res.data, null, 2) + '\n',
      'utf8'
    );
    console.log(
      `[Zion Migration ${res.originalVersion} -> ${CURRENT_SCHEMA_VERSION}] ${filePath} (backup: ${candidateBackup}): ${res.changes.join(' ')}`
    );
  }

  return {
    ...res,
    filePath,
    backupPath,
  };
}

export function assertWritableSchemaDocument(
  filePath: string,
  kind: ZionDocumentKind
): void {
  if (!fs.existsSync(filePath)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const check = migrateZionDocument(raw, kind);
    if (check.readOnly) {
      throw new Error(check.readOnlyReason || 'Document is read-only (newer schemaVersion).');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('newer than this Zion build')) {
      throw err;
    }
  }
}
