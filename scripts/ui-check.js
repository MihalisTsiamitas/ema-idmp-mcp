// Offline check of the MCP Apps widget wiring (no EMA credentials needed).
// Starts the server over stdio like Claude Desktop does, then verifies that:
//   - ema_show_product / ema_show_results point at the viewer resource,
//   - the viewer resource is served as an MCP App HTML page,
//   - the page's inline module script is valid JavaScript.
// Run: node scripts/ui-check.js

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, "..", "src", "index.js");

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures++;
};

const client = new Client({ name: "ui-check", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [serverPath], stderr: "ignore" }),
);

const { tools } = await client.listTools();
const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
let uri = null;
for (const name of ["ema_show_product", "ema_show_results"]) {
  const t = byName[name];
  check(Boolean(t), `${name} is registered`);
  const u = t?._meta?.ui?.resourceUri;
  check(typeof u === "string" && u.startsWith("ui://"), `${name} has _meta.ui.resourceUri (${u})`);
  uri ??= u;
}
for (const name of ["ema_search_products", "ema_get_product", "ema_get_substance"]) {
  check(byName[name] && !byName[name]._meta?.ui, `${name} stays without a widget`);
}

const { resources } = await client.listResources();
check(resources.some((r) => r.uri === uri), `resource ${uri} is listed`);

const read = await client.readResource({ uri });
const item = read.contents?.[0];
check(item?.mimeType === "text/html;profile=mcp-app", `resource mimeType is ${item?.mimeType}`);
const html = item?.text ?? "";
check(html.startsWith("<!doctype html>"), `resource is an HTML page (${Math.round(html.length / 1024)} KB)`);
check(!html.includes("/*__"), "all template placeholders were filled");

const scripts = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)];
check(scripts.length === 1, "exactly one inline module script");
if (scripts.length) {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ema-ui-")), "viewer.mjs");
  fs.writeFileSync(tmp, scripts[0][1]);
  try {
    execFileSync(process.execPath, ["--check", tmp], { stdio: "pipe" });
    check(true, "inline script parses as an ES module");
  } catch (err) {
    check(false, `inline script parses as an ES module:\n${err.stderr}`);
  }
}

await client.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
