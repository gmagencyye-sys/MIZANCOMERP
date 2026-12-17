import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildMizanOpenApi31Document,
  validateOpenApiContractInvariants,
} from "../src/contracts/openapi-generator.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(__dirname, "../openapi/mizan-v2.openapi.json");

const doc = buildMizanOpenApi31Document();
validateOpenApiContractInvariants(doc);

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
console.log(`Generated & validated OpenAPI 3.1.0 contract at ${outPath}`);
