import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * MIZAN ERP — Forward-Only PostgreSQL Migration Runner (ADR-023 / Batch 4)
 *
 * - Compatible with both `pg.Pool` / `pg.PoolClient` (PostgreSQL 16/17/18 TCP)
 *   and embedded PostgreSQL WASM (`@electric-sql/pglite`) via a minimal SQL executor interface.
 * - Tracks applied filenames + SHA-256 checksums in `public.schema_migrations`.
 * - Fails closed if a previously applied migration file was mutated on disk (Forward-Only guarantee).
 */

export interface SqlQueryResult<Row = Record<string, unknown>> {
  readonly rows: readonly Row[];
  readonly rowCount?: number | null;
}

export interface SqlExecutor {
  query<Row = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[]
  ): Promise<SqlQueryResult<Row>>;
  exec?(sql: string): Promise<unknown>;
}

export interface AppliedMigrationRecord {
  readonly filename: string;
  readonly sha256: string;
  readonly newlyApplied: boolean;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MIGRATIONS_DIR = resolve(__dirname, "./migrations");

export function listMigrationFiles(migrationsDir: string = DEFAULT_MIGRATIONS_DIR): readonly string[] {
  return readdirSync(migrationsDir)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
}

export async function runForwardOnlyMigrations(
  executor: SqlExecutor,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR
): Promise<readonly AppliedMigrationRecord[]> {
  await executor.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL CHECK (char_length(sha256) = 64),
      applied_at_utc TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  const existingResult = await executor.query<{ filename: string; sha256: string }>(
    `SELECT filename, sha256 FROM public.schema_migrations ORDER BY filename ASC`
  );
  const existingMap = new Map(existingResult.rows.map((r) => [r.filename, r.sha256]));

  const files = listMigrationFiles(migrationsDir);
  if (files.length === 0) {
    throw new Error(`No forward-only SQL migrations found in ${migrationsDir}`);
  }

  const results: AppliedMigrationRecord[] = [];

  for (const filename of files) {
    const fullPath = resolve(migrationsDir, filename);
    const sql = readFileSync(fullPath, "utf8");
    const digest = createHash("sha256").update(sql, "utf8").digest("hex");

    const priorDigest = existingMap.get(filename);
    if (priorDigest !== undefined) {
      if (priorDigest !== digest) {
        throw new Error(
          `FORWARD_ONLY_MIGRATION_TAMPERED: migration '${filename}' checksum mismatch (db=${priorDigest}, disk=${digest})`
        );
      }
      results.push({ filename, sha256: digest, newlyApplied: false });
      continue;
    }

    await executor.query("BEGIN");
    try {
      if (executor.exec) {
        await executor.exec(sql);
      } else {
        await executor.query(sql);
      }
      await executor.query(
        `INSERT INTO public.schema_migrations (filename, sha256) VALUES ($1, $2)`,
        [filename, digest]
      );
      await executor.query("COMMIT");
      results.push({ filename, sha256: digest, newlyApplied: true });
    } catch (err) {
      await executor.query("ROLLBACK").catch(() => undefined);
      throw err;
    }
  }

  return results;
}
