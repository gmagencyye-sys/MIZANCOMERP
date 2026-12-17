import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(__dirname, "../src/db/migrations");
const schemaPath = resolve(__dirname, "../src/db/schema.ts");

const sqlFiles = readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

if (sqlFiles.length < 5) {
  throw new Error(`Expected >= 5 SQL migration files, found ${sqlFiles.length}`);
}

const combinedSql = sqlFiles.map((f) => readFileSync(resolve(migrationsDir, f), "utf8")).join("\n");
const sqlWithoutComments = combinedSql
  .replace(/--[^\n]*/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const drizzleSchema = readFileSync(schemaPath, "utf8");

// 1. ZERO FLOAT / REAL / DOUBLE PRECISION in SQL DDL or Drizzle
const forbiddenSqlTypes = /\b(FLOAT|FLOAT4|FLOAT8|REAL|DOUBLE\s+PRECISION|DOUBLE)\b/i;
if (forbiddenSqlTypes.test(sqlWithoutComments)) {
  throw new Error("AUDIT FAILURE: Forbidden floating-point SQL type detected in migrations!");
}
const forbiddenDrizzleTypes = /\b(real|doublePrecision)\s*\(/;
if (forbiddenDrizzleTypes.test(drizzleSchema)) {
  throw new Error("AUDIT FAILURE: Forbidden floating-point Drizzle column type detected!");
}

// 2. Mandatory PostgreSQL security & accounting constructs
const requiredPatterns: readonly [string, RegExp][] = [
  ["Three NOBYPASSRLS roles", /mizan_owner[\s\S]*NOBYPASSRLS[\s\S]*mizan_internal[\s\S]*NOBYPASSRLS[\s\S]*mizan_app[\s\S]*NOBYPASSRLS/],
  ["ENABLE + FORCE RLS", /ENABLE ROW LEVEL SECURITY[\s\S]*FORCE ROW LEVEL SECURITY/],
  ["SECURITY DEFINER pinned search_path", /SECURITY DEFINER\s+SET search_path = pg_catalog, pg_temp/],
  ["DEFERRABLE INITIALLY DEFERRED double-entry trigger", /DEFERRABLE INITIALLY DEFERRED/],
  ["btree_gist non-overlapping fiscal periods", /EXCLUDE USING gist/],
  ["exchange_rates Append-Only trigger (AUD-04)", /trg_exchange_rates_append_only[\s\S]*BEFORE UPDATE OR DELETE ON public\.exchange_rates/],
  ["journal_entries Append-Only trigger", /trg_journal_entries_append_only/],
  ["audit_logs Append-Only trigger", /trg_audit_logs_append_only/],
  ["security_invoker = true view", /WITH\s*\(\s*security_invoker\s*=\s*true\s*\)/],
  ["Owner Decision 3 attribution columns", /created_by_user_id[\s\S]*created_at_utc[\s\S]*updated_by_user_id[\s\S]*approved_by_user_id/],
];

for (const [label, regex] of requiredPatterns) {
  if (!regex.test(combinedSql)) {
    throw new Error(`AUDIT FAILURE: Missing required SQL construct -> ${label}`);
  }
}

console.log(
  `SQL & Drizzle Static Audit PASSED (${sqlFiles.length} migrations verified, 0 float types, all security/accounting invariants present).`
);
