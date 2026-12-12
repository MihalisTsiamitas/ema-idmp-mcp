// MCP Apps widget for the EMA PMS server.
//
// Registers one UI resource (ui://ema-idmp/viewer.html, a self-contained HTML
// page) and two DISPLAY tools that render into it inside the chat:
//   ema_show_product  - interactive product card
//   ema_show_results  - search results table with paging and drill-down
// The data tools (ema_search_products, ema_get_product, ...) stay UI-free, so
// skills that call them many times do not fill the conversation with widgets.
//
// Hosts that do not support MCP Apps (e.g. Claude Code in a terminal) ignore
// the UI metadata and just show the text content of the result.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";

import { searchProducts, getProduct } from "../ema-client.js";
import { enrichSporLabels } from "./enrich.js";
import { productSummary, resultsSummary } from "./summary.js";

export const VIEWER_URI = "ui://ema-idmp/viewer.html";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// HTML assembly
// ---------------------------------------------------------------------------

/**
 * The ext-apps browser bundle is one ES module ending in `export{a as App,...}`.
 * Turn that export list into a plain `const EXT_APPS = {App: a, ...}` so the
 * bundle and the viewer code can share one inline <script type="module"> -
 * no build step and no extra network request from the sandboxed iframe.
 */
function inlineExtAppsBundle() {
  const file = require.resolve("@modelcontextprotocol/ext-apps/app-with-deps");
  const src = fs.readFileSync(file, "utf8");
  const m = src.match(/export\s*\{([^}]*)\}\s*;?\s*$/);
  if (!m) throw new Error(`Unexpected format of the ext-apps bundle (${file}): no trailing export list.`);
  const entries = m[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [local, exported] = s.split(/\s+as\s+/);
      return `${JSON.stringify(exported ?? local)}:${local}`;
    });
  return src.slice(0, m.index) + `\nconst EXT_APPS={${entries.join(",")}};\n`;
}

// "</script" inside inline JS would end the script element early.
const safeForScript = (js) => js.replace(/<\/script/gi, "<\\/script");

let viewerHtml = null;
export function getViewerHtml() {
  if (viewerHtml) return viewerHtml;
  const read = (name) => fs.readFileSync(path.join(__dirname, name), "utf8");
  // Function replacers: the bundle is full of `$` sequences that a string
  // replacement would interpret as patterns.
  viewerHtml = read("viewer.html")
    .replace("/*__ELPEN_THEME_CSS__*/", () => read("elpen-theme.css"))
    .replace("/*__VIEWER_CSS__*/", () => read("viewer.css"))
    .replace("/*__EXT_APPS_BUNDLE__*/", () => safeForScript(inlineExtAppsBundle()))
    .replace("/*__VIEWER_JS__*/", () => safeForScript(read("viewer.js")));
  return viewerHtml;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

function fail(err) {
  return {
    isError: true,
    content: [{ type: "text", text: `Error: ${err?.message ?? String(err)}` }],
  };
}

const UI_META = { ui: { resourceUri: VIEWER_URI } };

/**
 * @param {import("@modelcontextprotocol/sdk/server/mcp.js").McpServer} server
 * @param {{ filters: Record<string, import("zod").ZodTypeAny> }} opts  the
 *   shared search filters of ema_search_products, reused by ema_show_results
 */
export function registerUi(server, { filters }) {
  registerAppResource(
    server,
    "EMA IDMP viewer",
    VIEWER_URI,
    {
      description: "Interactive viewer for EMA PMS products and product search results.",
      _meta: { ui: { prefersBorder: true } },
    },
    async () => ({
      contents: [
        {
          uri: VIEWER_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: getViewerHtml(),
          _meta: { ui: { prefersBorder: true } },
        },
      ],
    }),
  );

  registerAppTool(
    server,
    "ema_show_product",
    {
      title: "Show EMA product card",
      description:
        "DISPLAY tool: shows one EMA medicinal product to the user as an " +
        "interactive card inside the chat (authorisations, active substances " +
        "and strengths, administrable forms, packages, names per country, " +
        "indication). Use it when the user wants to SEE a product, or once at " +
        "the end of a workflow to present the product you settled on. Call it " +
        "once per product, not for every product you inspect: to read data for " +
        "your own reasoning use ema_get_product instead. Returns a short text " +
        "summary for you; the full data goes to the widget. SPOR codes and " +
        "substance names are resolved to readable names where possible.",
      inputSchema: {
        id: z.string().describe("MedicinalProductDefinition id (PMS ID), e.g. '600000212586'."),
        maxPackages: z.number().int().optional()
          .describe("Cap on packages shown (default 50)."),
        resolveNames: z.boolean().optional()
          .describe("Resolve substance codes to names via the SPOR SMS export (first use downloads ~50 MB, then cached). Default true."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: UI_META,
    },
    async ({ id, maxPackages, resolveNames }) => {
      try {
        const product = await getProduct(id, {
          maxPackages: maxPackages ?? 50,
          resolveNames: resolveNames ?? true,
        });
        await enrichSporLabels(product);
        return {
          content: [{ type: "text", text: productSummary(product) }],
          structuredContent: { kind: "product", fetchedAt: new Date().toISOString(), ...product },
        };
      } catch (err) {
        return fail(err);
      }
    },
  );

  registerAppTool(
    server,
    "ema_show_results",
    {
      title: "Show EMA product search results",
      description:
        "DISPLAY tool: runs an EMA product search (same filters as " +
        "ema_search_products) and shows the matches to the user as an " +
        "interactive table inside the chat. In the widget the user can sort, " +
        "filter the loaded rows, load more pages and open any product's card. " +
        "Use it when the user wants to SEE or browse a list of products. For " +
        "searches you only need for your own reasoning use ema_search_products.",
      inputSchema: {
        ...filters,
        count: z.number().int().optional()
          .describe("Results per page. API allows 10-100 (clamped). Default 25."),
        sort: z.enum(["name", "-name", "id", "-id", "lastUpdated", "-lastUpdated"]).optional()
          .describe("Sort order. Prefix '-' for descending. Default 'name'."),
        continuationToken: z.string().optional()
          .describe("nextToken from a previous result, to fetch the next page (used by the widget)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: UI_META,
    },
    async (args) => {
      try {
        const { continuationToken, ...rest } = args;
        const query = Object.fromEntries(
          Object.entries({ count: 25, sort: "name", ...rest }).filter(
            ([, v]) => v !== undefined && v !== null && v !== "",
          ),
        );
        const sr = await searchProducts({ ...query, continuationToken });
        const data = {
          kind: "results",
          fetchedAt: new Date().toISOString(),
          query,
          total: sr.total ?? null,
          matches: sr.matches ?? [],
          nextToken: sr.nextToken ?? null,
        };
        await enrichSporLabels(data.matches, { timeoutMs: 5000 });
        return {
          content: [{ type: "text", text: resultsSummary(data) }],
          structuredContent: data,
        };
      } catch (err) {
        return fail(err);
      }
    },
  );
}
