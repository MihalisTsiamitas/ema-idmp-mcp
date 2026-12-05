// Offline demo: parses the sample myDATA XML and prints sell-in rows + monthly rollup.
// Proves the pipeline end-to-end without any credentials or network.
//   node scripts/demo.js
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseSavedXml } from "../src/mydata/client.js";
import { toSellInRows, monthlyByCounterpart } from "../src/mydata/summarize.js";

const here = dirname(fileURLToPath(import.meta.url));
const xml = readFileSync(join(here, "../data/sample-mydata.xml"), "utf8");

const invoices = parseSavedXml(xml);
const rows = toSellInRows(invoices);

console.log(`\nParsed ${invoices.length} invoices -> ${rows.length} sell-in rows\n`);
console.table(rows.map((r) => ({
  mark: r.mark, date: r.date, counterpart: r.counterpartVat,
  net: r.netValue, gross: r.grossValue, lines: r.lineCount,
})));

console.log("\nMonthly rollup by counterpart (your billing to each wholesaler/pharmacy):\n");
console.table(monthlyByCounterpart(rows));
console.log("\nNext: join counterpartVat+date to your ERP for product/barcode-level detail.\n");
