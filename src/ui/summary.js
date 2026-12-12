// Short text versions of what the viewer widget shows. These go into the tool
// result's `content`, i.e. what the model reads; the full data travels in
// `structuredContent` for the widget.

const label = (c) => (c ? c.label || c.code || null : null);
const locId = (ref) => (ref ? (String(ref).match(/LOC-\d+/)?.[0] ?? String(ref)) : null);
const joinOr = (arr, fallback = "-") => (arr && arr.length ? arr.join(", ") : fallback);

const MAX_LINES = 15;

function capped(lines, total, noun) {
  const out = lines.slice(0, MAX_LINES);
  if (total > MAX_LINES) out.push(`  ... and ${total - MAX_LINES} more ${noun}`);
  return out;
}

export function productSummary(data) {
  const p = data.product ?? {};
  const lines = [
    "EMA product card shown to the user in the chat (interactive widget).",
    `Name: ${p.name ?? "-"} | PMS id: ${p.id ?? "-"} | XEVMPD: ${joinOr(p.identifiers)}`,
    `Status: ${label(p.status) ?? "-"} | Last updated: ${p.lastUpdated ?? "-"}`,
    `Dose form: ${label(p.combinedDoseForm) ?? "-"} | Legal status of supply: ${label(p.legalStatusOfSupply) ?? "-"}`,
    `ATC / classifications: ${joinOr((p.classifications ?? []).map(label).filter(Boolean))}`,
  ];

  const auths = data.authorizations ?? [];
  lines.push(`Marketing authorisations (${auths.length}):`);
  lines.push(
    ...capped(
      auths.map(
        (a) =>
          `  - ${joinOr(a.maNumber)} | region ${label(a.region) ?? "-"} | ${label(a.status) ?? "-"}` +
          ` | holder ${locId(a.holder) ?? "-"}` +
          (a.procedures?.[0]?.number ? ` | procedure ${a.procedures[0].number}` : ""),
      ),
      auths.length,
      "authorisations",
    ),
  );

  const ings = data.ingredients ?? [];
  lines.push(`Ingredients (${ings.length}):`);
  lines.push(
    ...capped(
      ings.map((i) => {
        const s = i.strengths?.[0];
        const strength = s?.presentation?.human ?? s?.concentration?.human ?? "-";
        const name = i.substance?.name ?? `substance ${i.substance?.code ?? "?"}`;
        return `  - ${name} | ${strength} | ${label(i.role) ?? "-"}`;
      }),
      ings.length,
      "ingredients",
    ),
  );

  const forms = data.administrableForms ?? [];
  if (forms.length) {
    lines.push(
      `Administrable forms: ${forms
        .map((f) => `${label(f.doseForm) ?? "-"} (${joinOr((f.routesOfAdministration ?? []).map(label))})`)
        .join("; ")}`,
    );
  }
  const shown = (data.packages ?? []).length;
  lines.push(`Packages: ${data.packagesTotal ?? shown} in total, ${shown} shown in the widget.`);
  lines.push("For the full JSON (e.g. to analyse further) call ema_get_product with the same id.");
  return lines.join("\n");
}

export function resultsSummary(data) {
  const filters = Object.entries(data.query ?? {})
    .filter(([k]) => k !== "count")
    .map(([k, v]) => `${k}=${v}`);
  const matches = data.matches ?? [];
  const lines = [
    "EMA product search results shown to the user in the chat (interactive widget).",
    `Filters: ${joinOr(filters, "none")} | total matches: ${data.total ?? "?"} | on this page: ${matches.length}`,
    ...matches.map(
      (m, i) => `${i + 1}. ${m.name ?? "-"} | PMS id ${m.id} | ${label(m.status) ?? "-"}`,
    ),
  ];
  if (data.nextToken) {
    lines.push(
      "More results exist: the user can load them from the widget, or call " +
        "ema_search_products with continuationToken=" + data.nextToken,
    );
  }
  return lines.join("\n");
}
