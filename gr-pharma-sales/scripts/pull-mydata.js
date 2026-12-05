// Live pull from YOUR myDATA account. Requires credentials.json (copy from credentials.example.json).
// Pulls documents you ISSUED in a date range and writes sell-in rows to data/sellin-<from>-<to>.json.
//   node scripts/pull-mydata.js 01/01/2025 31/03/2025
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadCredentials, requestTransmittedDocs } from "../src/mydata/client.js";
import { toSellInRows, monthlyByCounterpart } from "../src/mydata/summarize.js";

const here = dirname(fileURLToPath(import.meta.url));
const credPath = join(here, "../credentials.json");
if (!existsSync(credPath)) {
  console.error("Missing credentials.json. Copy credentials.example.json and fill in your AADE key.");
  process.exit(1);
}
const cred = loadCredentials(JSON.parse(readFileSync(credPath, "utf8")));

const [dateFrom = "01/01/2025", dateTo = "31/01/2025"] = process.argv.slice(2);
console.log(`Pulling transmitted docs ${dateFrom} .. ${dateTo} for VAT ${cred.entityVatNumber} ...`);

const invoices = await requestTransmittedDocs(cred, { dateFrom, dateTo });
const rows = toSellInRows(invoices);
const out = join(here, `../data/sellin-${dateFrom}-${dateTo}`.replace(/\//g, "") + ".json");
writeFileSync(out, JSON.stringify(rows, null, 2));

console.log(`\n${invoices.length} invoices -> ${rows.length} rows written to ${out}`);
console.table(monthlyByCounterpart(rows).slice(0, 20));
