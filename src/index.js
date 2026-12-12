#!/usr/bin/env node
// EMA PMS MCP server.
//
// Exposes the EMA PMS Public API (FHIR R5, medicinal product master data /
// IDMP) as MCP tools: product search with the full set of FHIR search
// parameters, $everything retrieval parsed into a compact structure, the
// skill-compatible active-substance lookup, count queries, SPOR code
// resolution and an auth/credentials health check.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import {
  searchProducts,
  countProducts,
  getProduct,
  getSubstance,
  authStatus,
} from "./ema-client.js";
import { TERM_LABELS, LIST_SYSTEMS, labelForCode, labelForSystem } from "./spor-codes.js";
import { resolveTerm, listIdFromSystem } from "./spor-rms.js";
import { resolveSubstance, searchSubstances, ensureCsv } from "./spor-sms.js";
import { registerUi } from "./ui/index.js";

const server = new McpServer({
  name: "ema-idmp-mcp",
  version: "1.0.0",
});

function json(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function fail(err) {
  return {
    isError: true,
    content: [{ type: "text", text: `Error: ${err?.message ?? String(err)}` }],
  };
}

// Shared search filters. All value filters accept comma-separated values for
// OR logic (per the EMA search syntax).
const FILTERS = {
  name: z.string().optional()
    .describe("Product name, PARTIAL match, e.g. 'Comirnaty' or 'aspirin'."),
  identifier: z.string().optional()
    .describe("XEVMPD product identifier(s), exact match, e.g. 'PRD2589182'. Comma-separate for OR."),
  status: z.string().optional()
    .describe("Product status SPOR code(s), exact match, e.g. '200000005004'."),
  lastUpdatedAfter: z.string().optional()
    .describe("Only products updated AFTER this moment. 'YYYY-MM-DD' or ISO datetime (UTC assumed); sent as _lastUpdated=gt<value>."),
  doseForm: z.string().optional()
    .describe("Authorised pharmaceutical dose form SPOR code(s), e.g. '100000073664'."),
  packageId: z.string().optional()
    .describe("Package PMS id(s) (PackagedProductDefinition id), e.g. '3110076917'."),
  maNumber: z.string().optional()
    .describe("Marketing authorisation number at PRODUCT level, exact, e.g. 'EU/1/20/1528'."),
  packageMaNumber: z.string().optional()
    .describe("Marketing authorisation number at PACKAGE level, exact, e.g. 'EU/1/20/1528/023'."),
  region: z.string().optional()
    .describe("Country/region of authorisation as SPOR country code, e.g. '100000000390'."),
  holder: z.string().optional()
    .describe("Marketing authorisation holder as OMS Location ID, e.g. 'LOC-100047650'."),
  regulator: z.string().optional()
    .describe("Granting regulator as OMS Location ID or full SPOR URL, e.g. 'https://spor.ema.europa.eu/v1/locations/LOC-100020264'."),
  procedureType: z.string().optional()
    .describe("Marketing authorisation procedure type code, e.g. '100000155059'."),
  procedureNumber: z.string().optional()
    .describe("Marketing authorisation procedure number, e.g. 'EMEA/H/C/005735'."),
  atcCode: z.string().optional()
    .describe("ATC classification code of the product (product-classification), e.g. '200000030565'."),
  substanceCode: z.string().optional()
    .describe("SMS substance code used as an ingredient, e.g. '100000090365' (= ibuprofen)."),
  substancePresentationStrength: z.string().optional()
    .describe("Composite: [substance-code]$[num-value]|[num-unit]|[den-value]|[den-unit], e.g. '100000090365$100|100000110655|1|200000002152'."),
  substanceConcentrationStrength: z.string().optional()
    .describe("Same composite format as substancePresentationStrength but matching concentration strength."),
};

server.registerTool(
  "ema_search_products",
  {
    title: "Search EMA medicinal products",
    description:
      "Search the EMA PMS Public API (FHIR MedicinalProductDefinition) for EU " +
      "human medicinal products. Any combination of filters is ANDed; " +
      "comma-separated values inside one filter are ORed. Returns id, name, " +
      "XEVMPD identifiers, status and lastUpdated per match, plus a " +
      "continuation token for paging. Use ema_get_product / ema_get_substance " +
      "with a returned id for full details. Data covers human products with " +
      "Provisional/Current status only; values are SPOR codes, not names.",
    inputSchema: {
      ...FILTERS,
      count: z.number().int().optional()
        .describe("Results per page. API allows 10-100 (clamped). Default 10."),
      sort: z.enum(["name", "-name", "id", "-id", "lastUpdated", "-lastUpdated"]).optional()
        .describe("Sort order. Prefix '-' for descending, e.g. '-lastUpdated'."),
      continuationToken: z.string().optional()
        .describe("nextToken from a previous ema_search_products response, to fetch the next page."),
    },
  },
  async (args) => {
    try {
      return json(await searchProducts(args));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "ema_count_products",
  {
    title: "Count EMA medicinal products",
    description:
      "Return only the total number of products matching the given filters " +
      "(uses _summary=count, cheap). Same filters as ema_search_products.",
    inputSchema: { ...FILTERS },
  },
  async (args) => {
    try {
      return json(await countProducts(args));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "ema_get_product",
  {
    title: "Get full EMA product record",
    description:
      "Fetch the complete record ($everything bundle) of one medicinal product " +
      "by its PMS id and return it parsed into a compact structure: product " +
      "core data (names per country/language, status, dose form, legal status, " +
      "ATC classifications, indication), marketing authorisations (MA numbers, " +
      "regions, holder/regulator OMS ids, procedures), ingredients with " +
      "strengths, administrable forms and packages. SPOR codes are labelled " +
      "when known; unknown codes are shown raw.",
    inputSchema: {
      id: z.string().describe("MedicinalProductDefinition id (PMS ID), e.g. '600000212586'."),
      maxPackages: z.number().int().optional()
        .describe("Cap on returned packages (default 25); big products can have hundreds."),
      includeRaw: z.boolean().optional()
        .describe("Also return the raw FHIR bundle (can be very large). Default false."),
      resolveNames: z.boolean().optional()
        .describe("Resolve ingredient substance codes to real names via the SPOR SMS export (first use downloads ~50 MB, then cached). Default false."),
    },
  },
  async ({ id, maxPackages, includeRaw, resolveNames }) => {
    try {
      return json(
        await getProduct(id, {
          maxPackages: maxPackages ?? 25,
          includeRaw: includeRaw ?? false,
          resolveNames: resolveNames ?? false,
        }),
      );
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "ema_get_substance",
  {
    title: "Get active substance of a product",
    description:
      "Skill-compatible active-substance lookup: search a product/substance by " +
      "name (or pass an explicit id), take the first match, pull $everything " +
      "and return the ingredients as field/value/interpretation rows (same " +
      "shape as the ema-pms-substance skill's Get-EmaSubstance.ps1). Ideal for " +
      "'what is the active substance / strength of X'.",
    inputSchema: {
      name: z.string().optional()
        .describe("Product or substance name to search, e.g. 'ibuprofen'."),
      id: z.string().optional()
        .describe("Skip the search and analyse this MedicinalProductDefinition id directly."),
      count: z.number().int().optional()
        .describe("How many search matches to list (10-100, default 10)."),
      resolveNames: z.boolean().optional()
        .describe("Resolve substance codes to real names (Ibuprofen, ...) via the SPOR SMS export. Default true; set false to skip the ~50 MB download and return raw codes only."),
    },
  },
  async (args) => {
    try {
      return json(await getSubstance(args));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "ema_resolve_spor_code",
  {
    title: "Resolve a SPOR/RMS code",
    description:
      "Resolve a SPOR RMS code (unit, dose form, country, role, status, ATC, " +
      "etc.) to a human name. Uses the built-in map first, then a LIVE lookup " +
      "against the SPOR RMS guest API (no account needed) when a list id can be " +
      "determined - either from the `system` URL or an explicit `listId`. " +
      "Returns the English name plus symbol and all language translations. " +
      "Call without arguments to dump the built-in map. NOTE: substance codes " +
      "(from Ingredient.substance) are SMS, not RMS - use ema_lookup_substance.",
    inputSchema: {
      code: z.string().optional().describe("SPOR term code, e.g. '100000110655'."),
      system: z.string().optional()
        .describe("System/list URL the code came from, e.g. 'http://spor.ema.europa.eu/v1/lists/100000110633'. The list id is extracted from it."),
      listId: z.string().optional()
        .describe("RMS list id, if you know it directly (overrides `system`), e.g. '100000110633'."),
      lang: z.string().optional().describe("Preferred language for the name (default 'en')."),
      live: z.boolean().optional()
        .describe("Force a live RMS lookup even if the code is in the built-in map. Default: live only when the built-in map misses."),
    },
  },
  async ({ code, system, listId, lang, live }) => {
    try {
      if (!code) {
        return json({ knownTermCodes: TERM_LABELS, knownListSystems: LIST_SYSTEMS });
      }
      const builtin = labelForCode(code);
      const list = listId || listIdFromSystem(system);
      const out = {
        code,
        listId: list ?? null,
        listLabel: labelForSystem(system) ?? null,
        builtinLabel: builtin ?? null,
      };
      const wantLive = live || !builtin;
      if (wantLive && list) {
        const term = await resolveTerm(list, code, { lang: lang || "en" });
        if (term) {
          out.name = term.name;
          out.symbol = term.symbol ?? null;
          out.listName = term.listName ?? null;
          out.translations = term.names ?? [];
          out.source = "SPOR RMS guest API (live)";
        }
      }
      out.label = out.name || builtin || null;
      out.resolved = Boolean(out.label);
      if (!out.resolved) {
        out.note = list
          ? "RMS live lookup returned nothing for this code/list combination - check the code."
          : "No list id available. Pass `listId` or a `system` URL so the live RMS lookup can run; otherwise only the built-in map is consulted.";
      }
      return json(out);
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "ema_lookup_substance",
  {
    title: "Look up an SMS substance",
    description:
      "Resolve or search substances in the SPOR SMS public export (no account " +
      "needed). Pass `code` (an SMS substance id from an ingredient, e.g. " +
      "'100000090365') to get its preferred name, Greek name, molecular " +
      "formula, UNII and INN number. Pass `name` to search substances and get " +
      "their SMS codes (usable as substanceCode in ema_search_products). The " +
      "first call downloads the ~50 MB export and caches it (refreshed after " +
      "30 days); later calls are fast.",
    inputSchema: {
      code: z.string().optional().describe("SMS substance id to resolve, e.g. '100000090365'."),
      name: z.string().optional().describe("Substance name (any language) to search for, e.g. 'ibuprofen'."),
      limit: z.number().int().optional().describe("Max search results (default 20)."),
    },
  },
  async ({ code, name, limit }) => {
    try {
      if (code) {
        const sub = await resolveSubstance(code);
        return json(
          sub ?? { code, resolved: false, note: "Not found in the current SMS export (may be non-current or a veterinary substance)." },
        );
      }
      if (name) {
        return json({ query: name, results: await searchSubstances(name, { limit: limit ?? 20 }) });
      }
      // no args: report cache status
      const csv = await ensureCsv();
      return json({ note: "Provide `code` or `name`.", smsExport: csv });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "ema_auth_status",
  {
    title: "Check EMA API auth/credentials health",
    description:
      "Verify the OAuth2 client-credentials setup: where credentials were " +
      "loaded from, whether a token can be obtained, whether the API answers, " +
      "and how long until the client secret expires (warns under 90 days). " +
      "Never returns the secret itself. Run this first when EMA calls fail.",
    inputSchema: {},
  },
  async () => {
    try {
      return json(await authStatus());
    } catch (err) {
      return fail(err);
    }
  },
);

// Display tools with an interactive widget (MCP Apps): ema_show_product,
// ema_show_results. See src/ui/index.js.
registerUi(server, { filters: FILTERS });

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Never log to stdout - it corrupts the stdio JSON-RPC stream. Use stderr.
  console.error("ema-idmp-mcp server running on stdio");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
