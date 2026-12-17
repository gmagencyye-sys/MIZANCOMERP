import type { MizanBatch3PersistencePort } from "./batch3-port.js";
import { createPgBatch3AssetsFxPeriodRepo } from "./pg-batch3-assets-fx-period-repo.js";
import { createPgBatch3ReportsRepo } from "./pg-batch3-reports-repo.js";
import { createPgBatch3TreasuryRepo } from "./pg-batch3-treasury-repo.js";
import type { PgSessionRunner } from "./pg-repository.js";

export function createPgBatch3PersistencePort(runner: PgSessionRunner): MizanBatch3PersistencePort {
  return {
    ...createPgBatch3TreasuryRepo(runner),
    ...createPgBatch3AssetsFxPeriodRepo(runner),
    ...createPgBatch3ReportsRepo(runner),
  };
}
