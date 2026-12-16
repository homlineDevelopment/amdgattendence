// Writes server/schema.ts from db/schema.sql, so the SQL ships inside the function bundle.
//   npm run schema:gen     (a test fails if server/schema.ts is out of date)
import { readFileSync, writeFileSync } from "node:fs";

const sql = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8").replaceAll("\r\n", "\n");
writeFileSync(
  new URL("../server/schema.ts", import.meta.url),
  `// Generated from db/schema.sql by scripts/gen-schema.ts. Do not edit by hand: run \`npm run schema:gen\`.\nexport const SCHEMA_SQL = ${JSON.stringify(sql)};\n`,
);
console.log("server/schema.ts written");
