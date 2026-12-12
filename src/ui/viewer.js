// Viewer widget for ema_show_product / ema_show_results (MCP Apps).
//
// Runs inside the host's sandboxed iframe. This file is inlined by
// src/ui/index.js right after the ext-apps browser bundle, inside a block, so
// `EXT_APPS` (App, ...) comes from the bundle and nothing here leaks into the
// bundle's module scope. All data is rendered with textContent, never as HTML.

const { App } = EXT_APPS;

const root = document.getElementById("root");
const app = new App({ name: "ema-idmp-viewer", version: "1.0.0" }, {}, { autoResize: true });

const state = {
  view: "loading", // loading | product | results | error
  loadingText: "Φόρτωση…",
  error: null,
  results: null, // structuredContent of ema_show_results (+ appended pages)
  product: null, // structuredContent of ema_show_product
  productFromResults: false,
  tab: null,
  displayMode: "inline",
  fullscreenAvailable: false,
  locale: "el-GR",
};

// ---------------------------------------------------------------------------
// tiny DOM helpers
// ---------------------------------------------------------------------------

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const DASH = "—";
const MA_TYPE_CODE = "220000000061"; // "Marketing authorisation" regulatory authorisation type
const isRawLabel = (label) => !label || /^SPOR code /.test(label);

/** A SPOR coding {code, label}: readable label, or the raw code when unresolved. */
function coding(c) {
  if (!c || (!c.code && !c.label)) return DASH;
  if (!isRawLabel(c.label)) return h("span", { title: c.code ? `SPOR ${c.code}` : null }, c.label);
  return h("span", { class: "code", title: c.label ?? null }, c.code);
}
function codingText(c) {
  if (!c) return "";
  return isRawLabel(c.label) ? (c.code ?? "") : c.label;
}

function fmtDate(iso) {
  if (!iso) return DASH;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return d.toLocaleDateString(state.locale, { year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

const locId = (ref) => (ref ? (String(ref).match(/LOC-\d+/)?.[0] ?? String(ref)) : null);
const list = (arr) => (arr && arr.length ? arr.join(", ") : DASH);
const textOf = (res) =>
  (res?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");

function statusBadge(c) {
  if (!c) return null;
  const text = codingText(c);
  let variant = "badge";
  if (/current|valid|authori[sz]ed|active/i.test(text)) variant = "badge badge-mint";
  else if (/provisional|pending/i.test(text)) variant = "badge badge-warn";
  else if (/withdrawn|suspend|revoked|expired|nullified|refused/i.test(text)) variant = "badge badge-danger";
  return h("span", { class: variant, title: c.code ? `SPOR ${c.code}` : null }, text || DASH);
}

function spinnerButton(btn, busy) {
  btn.disabled = busy;
  if (busy) btn.prepend(h("span", { class: "spinner", "aria-hidden": "true" }));
  else btn.querySelector(".spinner")?.remove();
}

// ---------------------------------------------------------------------------
// host calls
// ---------------------------------------------------------------------------

async function callTool(name, args) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) throw new Error(textOf(res) || `Το ${name} απέτυχε.`);
  if (!res.structuredContent) throw new Error(`Το ${name} δεν επέστρεψε δεδομένα για το widget.`);
  return res;
}

/** Tell the model what the user is now looking at (ignored by hosts without support). */
async function shareWithModel(text) {
  try {
    await app.updateModelContext({ content: [{ type: "text", text }] });
  } catch {
    // optional host feature
  }
}

async function openProduct(id) {
  state.view = "loading";
  state.loadingText = `Φόρτωση προϊόντος ${id}…`;
  render();
  try {
    const res = await callTool("ema_show_product", { id });
    showProduct(res.structuredContent, true);
    shareWithModel(`The user opened this product in the EMA widget:\n${textOf(res)}`);
  } catch (err) {
    state.view = state.results ? "results" : "error";
    state.error = err.message;
    render();
  }
}

async function rerunSearch(query) {
  state.view = "loading";
  state.loadingText = "Αναζήτηση…";
  render();
  try {
    const res = await callTool("ema_show_results", query);
    showResults(res.structuredContent);
  } catch (err) {
    state.view = "error";
    state.error = err.message;
    render();
  }
}

async function loadMore(btn) {
  const r = state.results;
  if (!r?.nextToken) return;
  spinnerButton(btn, true);
  try {
    const res = await callTool("ema_show_results", { ...r.query, continuationToken: r.nextToken });
    const next = res.structuredContent;
    r.matches = [...r.matches, ...(next.matches ?? [])];
    r.nextToken = next.nextToken ?? null;
    if (next.total !== null && next.total !== undefined) r.total = next.total;
    state.error = null;
  } catch (err) {
    state.error = err.message;
  }
  render();
}

async function toggleFullscreen() {
  const mode = state.displayMode === "fullscreen" ? "inline" : "fullscreen";
  try {
    const res = await app.requestDisplayMode({ mode });
    setDisplayMode(res?.mode ?? mode);
  } catch {
    // host refused; keep the current mode
  }
}

function setDisplayMode(mode) {
  state.displayMode = mode ?? "inline";
  document.body.classList.toggle("is-fullscreen", state.displayMode === "fullscreen");
  render();
}

// ---------------------------------------------------------------------------
// views
// ---------------------------------------------------------------------------

function toolButtons() {
  const tools = [];
  if (state.view === "product" && state.productFromResults) {
    tools.push(
      h("button", {
        class: "btn btn-secondary btn-sm",
        onclick: () => {
          state.view = "results";
          state.error = null;
          render();
        },
      }, "← Αποτελέσματα"),
    );
  }
  if (state.fullscreenAvailable) {
    const full = state.displayMode === "fullscreen";
    tools.push(
      h("button", {
        class: "btn btn-ghost btn-sm",
        title: full ? "Έξοδος από πλήρη οθόνη" : "Πλήρης οθόνη",
        "aria-label": full ? "Έξοδος από πλήρη οθόνη" : "Πλήρης οθόνη",
        onclick: toggleFullscreen,
      }, full ? "⤡" : "⤢"),
    );
  }
  return tools.length ? h("div", { class: "ema-tools" }, tools) : null;
}

function errorNotice(message) {
  return h("div", { class: "notice", role: "alert" },
    h("strong", null, "Κάτι πήγε στραβά"),
    h("p", { class: "small" }, message),
    h("p", { class: "small muted" },
      "Αν το σφάλμα αφορά σύνδεση ή credentials, ζήτησε από το Claude να τρέξει το ema_auth_status."),
  );
}

function table(headers, rows, { emptyText = "Δεν υπάρχουν εγγραφές." } = {}) {
  if (!rows.length) return h("div", { class: "empty" }, emptyText);
  return h("div", { class: "table-wrap scroll" },
    h("table", null,
      h("thead", null, h("tr", null, headers.map((x) => (x instanceof Node ? x : h("th", null, x))))),
      h("tbody", null, rows),
    ),
  );
}

// --- product ---------------------------------------------------------------

function strengthCell(strengths) {
  if (!strengths?.length) return DASH;
  return strengths.map((s) =>
    h("div", null,
      s.presentation?.human ?? DASH,
      s.concentration?.human ? h("span", { class: "sub" }, `συγκέντρωση ${s.concentration.human}`) : null,
      (s.referenceStrength ?? []).map((r) =>
        h("span", { class: "sub" },
          `αναφορά: ${r.strength?.human ?? ""} ${codingText(r.substance)}`.trim()),
      ),
    ),
  );
}

function containerText(c) {
  const parts = [codingText(c.type) || "?"];
  if (c.quantity) parts[0] = `${c.quantity} × ${parts[0]}`;
  const mats = (c.material ?? []).map(codingText).filter(Boolean);
  if (mats.length) parts[0] += ` (${mats.join(", ")})`;
  for (const inner of c.inner ?? []) parts.push(containerText(inner));
  return parts.join(" → ");
}

const PRODUCT_TABS = [
  {
    id: "auth",
    label: "Άδειες",
    items: (d) => d.authorizations ?? [],
    render: (items) =>
      table(
        ["Αρ. άδειας", "Περιοχή", "Κατάσταση", "1η έγκριση", "Κάτοχος (MAH)", "Διαδικασία"],
        items.map((a) =>
          h("tr", null,
            h("td", { class: "nowrap" }, h("b", null, list(a.maNumber)),
              // only flag the unusual types (e.g. orphan designation), not every plain MA
              a.type && a.type.code !== MA_TYPE_CODE ? h("span", { class: "sub" }, codingText(a.type)) : null),
            h("td", null, coding(a.region)),
            h("td", null, statusBadge(a.status) ?? DASH,
              a.statusDate ? h("span", { class: "sub" }, fmtDate(a.statusDate)) : null),
            h("td", { class: "nowrap" }, fmtDate(a.dateOfFirstAuthorisation)),
            h("td", { class: "nowrap" }, a.holder ? h("span", { class: "code", title: a.holder }, locId(a.holder)) : DASH),
            h("td", null,
              (a.procedures ?? []).length
                ? a.procedures.map((p) =>
                    h("div", null, p.number ?? DASH,
                      p.type ? h("span", { class: "sub" }, codingText(p.type)) : null))
                : DASH),
          ),
        ),
      ),
  },
  {
    id: "ingredients",
    label: "Ουσίες",
    items: (d) =>
      [...(d.ingredients ?? [])].sort((a, b) =>
        Number(/excipient/i.test(codingText(a.role))) - Number(/excipient/i.test(codingText(b.role)))),
    render: (items) =>
      table(
        ["Ουσία", "Ρόλος", "Περιεκτικότητα"],
        items.map((i) =>
          h("tr", null,
            h("td", null,
              h("b", null, i.substance?.name ?? DASH),
              i.substance?.greekName ? h("span", { class: "sub" }, i.substance.greekName) : null,
              i.substance?.code ? h("span", { class: "sub code" }, `SMS ${i.substance.code}`) : null),
            h("td", null, coding(i.role)),
            h("td", null, strengthCell(i.strengths)),
          ),
        ),
      ),
  },
  {
    id: "forms",
    label: "Μορφές χορήγησης",
    items: (d) => d.administrableForms ?? [],
    render: (items) =>
      table(
        ["Μορφή", "Μονάδα παρουσίασης", "Οδοί χορήγησης"],
        items.map((f) =>
          h("tr", null,
            h("td", null, coding(f.doseForm)),
            h("td", null, coding(f.unitOfPresentation)),
            h("td", null, (f.routesOfAdministration ?? []).length
              ? f.routesOfAdministration.map((r) => h("div", null, coding(r)))
              : DASH),
          ),
        ),
      ),
  },
  {
    id: "packages",
    label: "Συσκευασίες",
    items: (d) => d.packages ?? [],
    count: (d) => d.packagesTotal ?? (d.packages ?? []).length,
    render: (items, d) => [
      table(
        ["Συσκευασία", "Περιγραφή", "Μέγεθος", "Περιέκτης"],
        items.map((p) =>
          h("tr", null,
            h("td", { class: "nowrap" }, h("span", { class: "code" }, p.id),
              (p.identifiers ?? []).map((x) => h("span", { class: "sub" }, x))),
            h("td", null, p.description ? h("div", { class: "clamp", title: p.description }, p.description) : DASH),
            h("td", { class: "nowrap" },
              (p.packSize ?? []).length
                ? p.packSize.map((q) => `${q.value ?? "?"} ${q.unit ?? q.unitCode ?? ""}`.trim()).join(" + ")
                : DASH),
            h("td", null, (p.containers ?? []).length ? p.containers.map((c) => h("div", null, containerText(c))) : DASH),
          ),
        ),
      ),
      (d.packagesTotal ?? 0) > items.length
        ? h("p", { class: "small muted" },
            `Εμφανίζονται ${items.length} από ${d.packagesTotal} συσκευασίες.`)
        : null,
    ],
  },
  {
    id: "names",
    label: "Ονομασίες",
    items: (d) => d.product?.names ?? [],
    render: (items) =>
      table(
        ["Ονομασία", "Χώρα", "Γλώσσα"],
        items.map((n) =>
          h("tr", null,
            h("td", null, n.productName ?? DASH),
            h("td", null, (n.usage ?? []).map((u) => h("div", null, coding(u.country)))),
            h("td", null, (n.usage ?? []).map((u) => h("div", null, coding(u.language)))),
          ),
        ),
      ),
  },
  {
    id: "indication",
    label: "Ένδειξη",
    items: (d) => (d.product?.indication ? [d.product.indication] : []),
    count: () => null,
    render: (items) => h("p", { class: "prose" }, items[0]),
  },
];

function renderProduct() {
  const d = state.product ?? {};
  const p = d.product ?? {};
  const tabs = PRODUCT_TABS.filter((t) => t.items(d).length);
  if (!tabs.some((t) => t.id === state.tab)) state.tab = tabs[0]?.id ?? null;
  const active = tabs.find((t) => t.id === state.tab);

  const facts = [
    ["Φαρμακοτεχνική μορφή", p.combinedDoseForm],
    ["Καθεστώς διάθεσης", p.legalStatusOfSupply],
    ["ATC", (p.classifications ?? [])[0]],
    ["Επιπλέον παρακολούθηση", p.additionalMonitoring],
    ["Παιδιατρική χρήση", p.pediatricUse],
    ["Πεδίο", p.domain],
  ].filter(([, v]) => v);

  return [
    h("header", { class: "ema-head" },
      h("div", { class: "ema-head-main" },
        h("div", { class: "eyebrow" }, "ΠΡΟΪΟΝ · EMA PMS"),
        h("h1", { class: "ema-title" }, p.name ?? "(χωρίς όνομα)"),
        h("div", { class: "ema-meta" },
          h("span", null, "PMS ", h("b", { class: "code" }, p.id ?? DASH)),
          (p.identifiers ?? []).length ? h("span", null, "XEVMPD ", h("b", { class: "code" }, list(p.identifiers))) : null,
          p.lastUpdated ? h("span", null, "Ενημέρωση ", h("b", null, fmtDate(p.lastUpdated))) : null,
          statusBadge(p.status),
        ),
      ),
      toolButtons(),
    ),
    state.error ? errorNotice(state.error) : null,
    facts.length
      ? h("dl", { class: "facts" },
          facts.map(([k, v]) => h("div", { class: "fact" }, h("dt", null, k), h("dd", null, coding(v)))))
      : null,
    tabs.length
      ? h("div", null,
          h("div", { class: "tabs", role: "tablist" },
            tabs.map((t) => {
              const n = t.count ? t.count(d) : t.items(d).length;
              return h("button", {
                class: "tab",
                role: "tab",
                "aria-selected": String(t.id === state.tab),
                onclick: () => {
                  state.tab = t.id;
                  render();
                },
              }, t.label, n !== null && n !== undefined ? h("span", { class: "n" }, n) : null);
            }),
          ),
          h("div", { role: "tabpanel" }, active.render(active.items(d), d)),
        )
      : h("div", { class: "empty" }, "Δεν υπάρχουν λεπτομέρειες για αυτό το προϊόν."),
    h("footer", { class: "foot" },
      h("span", null, `Πηγή: EMA PMS Public API${d.fetchedAt ? ` · ${new Date(d.fetchedAt).toLocaleString(state.locale)}` : ""}`),
      h("span", null, "Κάτοχοι: αναγνωριστικά SPOR OMS (LOC-…)"),
    ),
  ];
}

// --- results ---------------------------------------------------------------

const FILTER_LABELS = {
  name: "Όνομα",
  identifier: "XEVMPD",
  status: "Κατάσταση",
  lastUpdatedAfter: "Ενημέρωση μετά",
  doseForm: "Μορφή",
  packageId: "Συσκευασία",
  maNumber: "Αρ. άδειας",
  packageMaNumber: "Αρ. άδειας συσκ.",
  region: "Περιοχή",
  holder: "Κάτοχος",
  regulator: "Αρχή",
  procedureType: "Τύπος διαδικασίας",
  procedureNumber: "Διαδικασία",
  atcCode: "ATC",
  substanceCode: "Ουσία",
  substancePresentationStrength: "Ουσία+περιεκτικότητα",
  substanceConcentrationStrength: "Ουσία+συγκέντρωση",
};

function sortHeader(label, key) {
  const current = state.results?.query?.sort ?? "name";
  const dir = current === key ? "ascending" : current === `-${key}` ? "descending" : null;
  return h("th", { "aria-sort": dir },
    h("button", {
      class: "sort",
      "aria-sort": dir,
      title: "Ταξινόμηση",
      onclick: () => rerunSearch({ ...state.results.query, sort: current === key ? `-${key}` : key }),
    }, label, h("span", { class: "arrow", "aria-hidden": "true" }, dir === "descending" ? "▼" : "▲")),
  );
}

function applyQuickFilter(tbody, text) {
  const q = text.trim().toLowerCase();
  let shown = 0;
  for (const tr of tbody.rows) {
    const hit = !q || tr.dataset.search.includes(q);
    tr.hidden = !hit;
    if (hit) shown++;
  }
  return shown;
}

function renderResults() {
  const r = state.results ?? { matches: [], query: {} };
  const chips = Object.entries(r.query ?? {})
    .filter(([k]) => k !== "count" && k !== "sort")
    .map(([k, v]) => h("span", { class: "badge badge-teal", title: k }, `${FILTER_LABELS[k] ?? k}: ${v}`));

  const rows = r.matches.map((m) =>
    h("tr", {
      class: "clickable",
      tabindex: "0",
      "data-search": [m.name, m.id, ...(m.identifiers ?? [])].join(" ").toLowerCase(),
      onclick: () => openProduct(m.id),
      onkeydown: (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openProduct(m.id);
        }
      },
    },
      h("td", null, h("b", null, m.name ?? DASH)),
      h("td", null, h("span", { class: "code" }, m.id)),
      h("td", null, h("span", { class: "code" }, list(m.identifiers))),
      h("td", null, statusBadge(m.status) ?? DASH),
      h("td", { class: "nowrap" }, fmtDate(m.lastUpdated)),
    ),
  );

  const tbl = table(
    [sortHeader("Όνομα", "name"), sortHeader("PMS id", "id"), "XEVMPD", "Κατάσταση", sortHeader("Ενημέρωση", "lastUpdated")],
    rows,
    { emptyText: "Δεν βρέθηκαν προϊόντα με αυτά τα κριτήρια." },
  );
  const tbody = tbl.querySelector?.("tbody");
  const counter = h("span", null, `Φορτώθηκαν ${r.matches.length}${r.total !== null && r.total !== undefined ? ` από ${r.total}` : ""}`);
  const filterBox = tbody
    ? h("input", {
        class: "input",
        type: "search",
        placeholder: "Φίλτρο στα φορτωμένα…",
        "aria-label": "Φίλτρο στα φορτωμένα αποτελέσματα",
        oninput: (e) => {
          const shown = applyQuickFilter(tbody, e.target.value);
          counter.textContent = e.target.value.trim()
            ? `${shown} από ${r.matches.length} φορτωμένα ταιριάζουν`
            : `Φορτώθηκαν ${r.matches.length}${r.total !== null && r.total !== undefined ? ` από ${r.total}` : ""}`;
        },
      })
    : null;

  const moreBtn = r.nextToken
    ? h("button", { class: "btn btn-secondary btn-sm", onclick: (e) => loadMore(e.currentTarget) }, "Φόρτωση επόμενων")
    : null;

  return [
    h("header", { class: "ema-head" },
      h("div", { class: "ema-head-main" },
        h("div", { class: "eyebrow" }, "ΑΝΑΖΗΤΗΣΗ ΠΡΟΪΟΝΤΩΝ · EMA PMS"),
        h("h1", { class: "ema-title" },
          r.total === null || r.total === undefined ? "Αποτελέσματα" : `${r.total} ${r.total === 1 ? "προϊόν" : "προϊόντα"}`),
      ),
      toolButtons(),
    ),
    state.error ? errorNotice(state.error) : null,
    chips.length || filterBox ? h("div", { class: "toolbar" }, h("div", { class: "chips" }, chips), filterBox) : null,
    tbl,
    h("footer", { class: "foot" },
      counter,
      h("span", null, rows.length ? "Κλικ σε γραμμή για την κάρτα του προϊόντος" : null),
      moreBtn,
    ),
  ];
}

// --- shell -----------------------------------------------------------------

function renderLoading() {
  return [
    h("div", { class: "loading" },
      h("div", { class: "spinner", "aria-hidden": "true" }),
      h("span", { class: "muted small" }, state.loadingText)),
    h("div", { class: "skel" },
      h("div", { class: "skeleton", style: "width:55%;height:1.4em" }),
      h("div", { class: "skeleton", style: "width:35%" }),
      h("div", { class: "skeleton", style: "height:6em" })),
  ];
}

function render() {
  let view;
  if (state.view === "product") view = renderProduct();
  else if (state.view === "results") view = renderResults();
  else if (state.view === "error") view = [h("header", { class: "ema-head" }, h("div", { class: "eyebrow" }, "EMA PMS"), toolButtons()), errorNotice(state.error ?? "Άγνωστο σφάλμα.")];
  else view = renderLoading();
  root.replaceChildren(...[view].flat().filter(Boolean));
  // a re-render resets the tab strip's horizontal scroll: bring the active tab back
  root.querySelector('.tab[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function showProduct(data, fromResults) {
  state.product = data;
  state.productFromResults = Boolean(fromResults && state.results);
  state.tab = "auth";
  state.view = "product";
  state.error = null;
  render();
  window.scrollTo(0, 0);
}

function showResults(data) {
  state.results = { ...data, matches: [...(data.matches ?? [])] };
  state.view = "results";
  state.error = null;
  render();
}

function handleToolResult(res) {
  if (res?.isError) {
    state.view = "error";
    state.error = textOf(res) || "Το εργαλείο επέστρεψε σφάλμα.";
    render();
    return;
  }
  const data = res?.structuredContent;
  if (data?.kind === "product") showProduct(data, false);
  else if (data?.kind === "results") showResults(data);
  else {
    state.view = "error";
    state.error = "Δεν υπάρχουν δεδομένα για εμφάνιση.";
    render();
  }
}

function applyHostContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) document.documentElement.dataset.theme = ctx.theme === "dark" ? "dark" : "light";
  if (ctx.locale) state.locale = ctx.locale;
  if (ctx.availableDisplayModes) state.fullscreenAvailable = ctx.availableDisplayModes.includes("fullscreen");
  if (ctx.displayMode) {
    state.displayMode = ctx.displayMode;
    document.body.classList.toggle("is-fullscreen", ctx.displayMode === "fullscreen");
  }
}

// Theme before the host answers: follow the OS setting.
if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
  document.documentElement.dataset.theme = "dark";
}

// Handlers must be set before connect(): the host may send these right away.
app.ontoolinput = ({ arguments: args }) => {
  if (state.view !== "loading") return;
  state.loadingText = args?.id
    ? `Φόρτωση προϊόντος ${args.id}…`
    : `Αναζήτηση${args?.name ? ` «${args.name}»` : ""}…`;
  render();
};
app.ontoolresult = handleToolResult;
app.ontoolcancelled = () => {
  state.view = "error";
  state.error = "Η κλήση ακυρώθηκε.";
  render();
};
app.onhostcontextchanged = (ctx) => {
  applyHostContext(ctx);
  render();
};
app.onteardown = async () => ({});

try {
  await app.connect();
  applyHostContext(app.getHostContext());
  render();
} catch (err) {
  state.view = "error";
  state.error = `Δεν ήταν δυνατή η σύνδεση με την εφαρμογή: ${err?.message ?? err}`;
  render();
}
