# ema-idmp

MCP server (registered in Claude as **`ema-idmp`**; installed at
`Documents\ema-pms-mcp`) for the **EMA PMS Public API** (FHIR R5) — EU medicinal product
master data (IDMP): products, marketing authorisations, ingredients/strengths,
dose forms, packages.

Built for Claude Desktop / Claude Code on a WDAC-restricted machine: pure
Node.js (no native modules), run with the system `node.exe` from
`C:\Program Files\nodejs` (Node 20 or newer).

## Tools

| Tool | What it does |
|---|---|
| `ema_search_products` | Search products with the API's full filter set: name (partial), XEVMPD id, status, last-updated, dose form, package id, MA number (product/package level), region, MAH holder, regulator, procedure type/number, ATC code, substance code, substance+strength composites. Paging via continuation token, sorting, 10–100 per page. |
| `ema_count_products` | Count-only query (`_summary=count`) with the same filters — cheap. |
| `ema_get_product` | `$everything` bundle for one product, parsed into a compact structure: product core data, authorisations (MA numbers, dates, holder/regulator), ingredients with strengths, administrable forms, packages (capped, configurable). `includeRaw` returns the raw FHIR bundle. |
| `ema_get_substance` | The `ema-pms-substance` skill flow: name → first match → ingredients as Πεδίο/Τιμή/Ερμηνεία rows. |
| `ema_resolve_spor_code` | Resolve SPOR codes via the built-in verified map; honest `unknown` otherwise. No args → dump the whole map. |
| `ema_auth_status` | Credentials/token/API health + client-secret expiry countdown (warns < 90 days). Never prints the secret. |
| `ema_show_product` | **Widget.** Shows one product as an interactive card in the chat: authorisations, substances & strengths, administrable forms, packages, names per country, indication. |
| `ema_show_results` | **Widget.** Runs a search (same filters as `ema_search_products`) and shows a table: sort, filter loaded rows, load more pages, click a row to open the product card. |

## Widgets (MCP Apps)

`ema_show_product` and `ema_show_results` render an interactive widget inside
the conversation ([MCP Apps](https://github.com/modelcontextprotocol/ext-apps)
extension). The data tools above stay widget-free on purpose: a skill can call
them many times without filling the chat with cards, then call a `show` tool
once to present the result. Suggested line for a skill's `SKILL.md`:

> At the end, call `ema_show_product` (one product) or `ema_show_results`
> (a list) so the user sees the result in the interactive viewer.

- **Where it shows:** Claude Desktop (local stdio server, as installed here)
  and other MCP Apps hosts. Hosts without MCP Apps support (e.g. Claude Code
  in a terminal) just get the text summary the tool also returns.
- **How it is built:** `src/ui/index.js` serves `ui://ema-idmp/viewer.html`,
  assembled at runtime from `src/ui/viewer.html`, `viewer.css`, `viewer.js`,
  the ELPEN theme (`elpen-theme.css`) and the `@modelcontextprotocol/ext-apps`
  browser bundle from `node_modules`, all inlined into one page. No build step,
  no native modules, no network access from the widget: it only talks to this
  server through the host.
- **Readable codes:** before showing, the server resolves SPOR RMS codes (dose
  forms, countries, units, statuses...) via the SPOR guest API and substance
  names via the SMS export, best-effort with a time limit. Codes it cannot
  resolve are shown raw. MAH/regulator stay as OMS `LOC-...` ids (resolving
  them needs a SPOR account).
- **Check:** `npm run ui-check` starts the server like Claude Desktop does and
  verifies the widget wiring (no EMA credentials needed).

## API facts (from the official OpenAPI documentation)

- Base: `https://api.pms.ema.europa.eu/public/v1` — only 2 endpoints exist:
  `GET /MedicinalProductDefinition` (search) and
  `GET /MedicinalProductDefinition/{id}/$everything`.
- Human products only, Provisional/Current status; manufacturer info,
  excipient strengths and nullified products are excluded (confidential).
- Search syntax: commas = OR within a filter, separate filters = AND,
  `$`/`|` composites for substance+strength.
- `_count` must be 10–100. Pagination via `_ct` continuation token.
- Rate limited per IP: HTTP 429 + `Retry-After` (client auto-waits once).
- Data values are **SPOR codes**: RMS terms (units, forms, countries…),
  SMS substance ids, OMS location ids (MAH/regulator). Resolving arbitrary
  codes needs a registered SPOR account — anonymous SPOR API access gets 401.

## Credentials

OAuth2 client credentials (Azure AD, EMA tenant). Loaded in this order:

1. Env vars: `EMA_PMS_TOKEN_URL`, `EMA_PMS_CLIENT_ID`, `EMA_PMS_CLIENT_SECRET`,
   `EMA_PMS_SCOPE`, optional `EMA_PMS_BASE_URL`, `EMA_PMS_SECRET_EXPIRES`.
2. `credentials.json` next to this README (**gitignored**), or the file named
   by `EMA_PMS_CREDENTIALS`:

```json
{
  "tokenUrl": "https://login.microsoftonline.com/<tenant>/oauth2/v2.0/token",
  "clientId": "...",
  "clientSecret": "...",
  "scope": "api://euema.onmicrosoft.com/upd-apim-secured/.default",
  "baseUrl": "https://api.pms.ema.europa.eu/public/v1",
  "secretExpires": "2028-06-15"
}
```

Tokens live ~1 hour and are cached in-process (refreshed 2 min early; one
automatic retry on 401). **Secret rotation:** the secret is issued by EMA at
registration (see the EMA PMS registration guideline PDF) — request a new one
via EMA before `secretExpires`, update `credentials.json`, done. The
`ema_auth_status` tool counts down and warns from 90 days out.

## Install / register

```powershell
& "C:\Program Files\nodejs\npm.cmd" install   # in this folder
& "C:\Program Files\nodejs\node.exe" scripts\smoke.js   # live API smoke test
& "C:\Program Files\nodejs\node.exe" scripts\ui-check.js   # widget wiring check (offline)
```

Claude Desktop — merge into `%APPDATA%\Claude\claude_desktop_config.json`
(see `claude_desktop_config.example.json`), then restart Claude Desktop.

Claude Code:

```powershell
claude mcp add ema-idmp -- "C:\Program Files\nodejs\node.exe" "C:\Users\<YOU>\Documents\ema-pms-mcp\src\index.js"
```
