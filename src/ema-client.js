// EMA PMS Public API client (FHIR R5).
//
// Handles OAuth2 client-credentials auth against the EMA Azure AD tenant,
// token caching, 401 refresh, 429 Retry-After backoff, and parsing of the
// two public endpoints:
//   GET /MedicinalProductDefinition            (search)
//   GET /MedicinalProductDefinition/{id}/$everything
//
// Credentials resolution order (first hit wins per field):
//   1. env vars  EMA_PMS_TOKEN_URL / EMA_PMS_CLIENT_ID / EMA_PMS_CLIENT_SECRET
//                / EMA_PMS_SCOPE / EMA_PMS_BASE_URL / EMA_PMS_SECRET_EXPIRES
//   2. JSON file at EMA_PMS_CREDENTIALS (path), else credentials.json in the
//      repo root (gitignored).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { interpretCoding, labelForCode } from "./spor-codes.js";
import { resolveSubstance } from "./spor-sms.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BASE = "https://api.pms.ema.europa.eu/public/v1";

// ---------------------------------------------------------------------------
// Credentials + token
// ---------------------------------------------------------------------------

export function loadConfig() {
  const filePath =
    process.env.EMA_PMS_CREDENTIALS ||
    path.join(__dirname, "..", "credentials.json");
  let file = {};
  let fileFound = false;
  try {
    // strip a UTF-8 BOM if present (PowerShell's Out-File adds one)
    file = JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^﻿/, ""));
    fileFound = true;
  } catch {
    // env-only configuration is fine
  }
  const cfg = {
    tokenUrl: process.env.EMA_PMS_TOKEN_URL || file.tokenUrl,
    clientId: process.env.EMA_PMS_CLIENT_ID || file.clientId,
    clientSecret: process.env.EMA_PMS_CLIENT_SECRET || file.clientSecret,
    scope: process.env.EMA_PMS_SCOPE || file.scope,
    baseUrl: process.env.EMA_PMS_BASE_URL || file.baseUrl || DEFAULT_BASE,
    secretExpires:
      process.env.EMA_PMS_SECRET_EXPIRES || file.secretExpires || null,
    credentialFile: fileFound ? filePath : null,
  };
  cfg.complete = Boolean(
    cfg.tokenUrl && cfg.clientId && cfg.clientSecret && cfg.scope,
  );
  return cfg;
}

let tokenCache = { value: null, expiresAt: 0 };

async function getToken(force = false) {
  const now = Date.now();
  // refresh 2 minutes before expiry
  if (!force && tokenCache.value && now < tokenCache.expiresAt - 120_000) {
    return tokenCache.value;
  }
  const cfg = loadConfig();
  if (!cfg.complete) {
    throw new Error(
      "Missing EMA PMS credentials. Provide credentials.json " +
        "(tokenUrl/clientId/clientSecret/scope) next to the server or set " +
        "EMA_PMS_* environment variables.",
    );
  }
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    scope: cfg.scope,
  });
  const res = await fetch(cfg.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    const detail = json.error_description || json.error || `HTTP ${res.status}`;
    throw new Error(
      `OAuth token request failed: ${detail}. ` +
        "If the client secret has expired, request a new one via the EMA " +
        "account registration process and update credentials.json.",
    );
  }
  tokenCache = {
    value: json.access_token,
    expiresAt: now + (json.expires_in ?? 3600) * 1000,
  };
  return tokenCache.value;
}

/** Report auth/config health without ever exposing the secret. */
export async function authStatus() {
  const cfg = loadConfig();
  const status = {
    configComplete: cfg.complete,
    credentialSource: cfg.credentialFile
      ? `file: ${cfg.credentialFile}`
      : "environment variables only",
    baseUrl: cfg.baseUrl,
    clientId: cfg.clientId
      ? cfg.clientId.slice(0, 8) + "..." + cfg.clientId.slice(-4)
      : null,
    secretExpires: cfg.secretExpires,
  };
  if (cfg.secretExpires) {
    const days = Math.floor(
      (new Date(cfg.secretExpires).getTime() - Date.now()) / 86_400_000,
    );
    status.secretDaysRemaining = days;
    if (days < 0) {
      status.secretWarning = "Client secret has EXPIRED - request a new one from EMA.";
    } else if (days < 90) {
      status.secretWarning = `Client secret expires in ${days} days - plan rotation with EMA now.`;
    }
  }
  if (!cfg.complete) return status;
  try {
    await getToken();
    status.tokenOk = true;
    status.tokenExpiresInSeconds = Math.max(
      0,
      Math.round((tokenCache.expiresAt - Date.now()) / 1000),
    );
    // cheap live probe: count-only query that matches nothing
    const probe = await apiGet(
      "/MedicinalProductDefinition?identifier=PRD0000000000&_summary=count",
    );
    status.apiOk = typeof probe.total === "number";
  } catch (err) {
    status.tokenOk = status.tokenOk ?? false;
    status.error = err.message;
  }
  return status;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function apiGet(pathAndQuery, { retriedAuth = false, retried429 = false } = {}) {
  const cfg = loadConfig();
  const token = await getToken();
  const res = await fetch(cfg.baseUrl + pathAndQuery, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/fhir+json",
    },
  });
  if (res.status === 401 && !retriedAuth) {
    await getToken(true);
    return apiGet(pathAndQuery, { retriedAuth: true, retried429 });
  }
  if (res.status === 429 && !retried429) {
    const wait = Math.min(Number(res.headers.get("retry-after")) || 5, 60);
    await new Promise((r) => setTimeout(r, wait * 1000));
    return apiGet(pathAndQuery, { retriedAuth, retried429: true });
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      `EMA PMS API ${res.status} for ${pathAndQuery} :: ${body.slice(0, 500)}`,
    );
  }
  return res.json();
}

// ---------------------------------------------------------------------------
// FHIR helpers
// ---------------------------------------------------------------------------

const first = (x) => (Array.isArray(x) ? x[0] : x);

/** Compact a FHIR coding into {code, system, label} (label = display or map). */
function codingInfo(coding) {
  const c = first(coding?.coding) ?? first(coding);
  if (!c || (!c.code && !c.display)) return null;
  return {
    code: c.code ?? null,
    system: c.system ?? null,
    label: interpretCoding(c),
  };
}

function ratioInfo(ratio) {
  if (!ratio) return null;
  const num = ratio.numerator ?? {};
  const den = ratio.denominator ?? {};
  const numUnit = labelForCode(num.code) ?? num.unit ?? num.code ?? "";
  const denUnit = labelForCode(den.code) ?? den.unit ?? den.code ?? "";
  return {
    numerator: { value: num.value ?? null, unitCode: num.code ?? null, unit: numUnit },
    denominator: { value: den.value ?? null, unitCode: den.code ?? null, unit: denUnit },
    human: `${num.value ?? "?"} ${numUnit} / ${den.value && den.value !== 1 ? den.value + " " : ""}${denUnit}`.trim(),
  };
}

function dropEmpty(obj) {
  return Object.fromEntries(
    Object.entries(obj).filter(
      ([, v]) =>
        v !== null &&
        v !== undefined &&
        !(Array.isArray(v) && v.length === 0) &&
        !(typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0),
    ),
  );
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/** friendly tool param -> FHIR search parameter */
const SEARCH_PARAM_MAP = {
  name: "name",
  identifier: "identifier",
  status: "status",
  doseForm: "authorised-dose-form",
  packageId: "_has:PackagedProductDefinition:package-for:_id",
  maNumber: "_has:RegulatedAuthorization:subject:identifier",
  packageMaNumber:
    "_has:PackagedProductDefinition:package-for:_has:RegulatedAuthorization:subject:identifier",
  region: "_has:RegulatedAuthorization:subject:region",
  holder: "_has:RegulatedAuthorization:subject:holder",
  regulator: "_has:RegulatedAuthorization:subject:regulator",
  procedureType: "_has:RegulatedAuthorization:subject:case-type",
  procedureNumber: "_has:RegulatedAuthorization:subject:case",
  atcCode: "product-classification",
  substanceCode: "_has:Ingredient:for:substance-code",
  substancePresentationStrength:
    "_has:Ingredient:for:substance-code-presentation-strength",
  substanceConcentrationStrength:
    "_has:Ingredient:for:substance-code-concentration-strength",
};

function buildSearchQuery(filters, extras = {}) {
  const q = new URLSearchParams();
  for (const [key, fhirName] of Object.entries(SEARCH_PARAM_MAP)) {
    const v = filters[key];
    if (v !== undefined && v !== null && v !== "") q.set(fhirName, String(v));
  }
  if (filters.lastUpdatedAfter) {
    const v = String(filters.lastUpdatedAfter);
    q.set("_lastUpdated", v.startsWith("gt") ? v : `gt${v}`);
  }
  for (const [k, v] of Object.entries(extras)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

function summarizeMatch(resource) {
  const nameObj = first(resource.name);
  return dropEmpty({
    id: resource.id,
    name: nameObj?.productName ?? null,
    identifiers: (resource.identifier ?? []).map((i) => i.value).filter(Boolean),
    status: codingInfo(resource.status),
    domain: codingInfo(resource.domain),
    lastUpdated: resource.meta?.lastUpdated ?? null,
  });
}

function nextTokenFromBundle(bundle) {
  const next = (bundle.link ?? []).find((l) => l.relation === "next");
  if (!next?.url) return null;
  try {
    return new URL(next.url).searchParams.get("_ct");
  } catch {
    return null;
  }
}

export async function searchProducts(filters = {}) {
  let count = filters.count ?? 10;
  count = Math.max(10, Math.min(100, count)); // API rejects anything outside 10-100
  const extras = { _count: count };
  if (filters.sort) extras._sort = filters.sort;
  if (filters.continuationToken) extras._ct = filters.continuationToken;
  const bundle = await apiGet("/MedicinalProductDefinition?" + buildSearchQuery(filters, extras));
  return dropEmpty({
    total: bundle.total ?? null,
    returned: (bundle.entry ?? []).length,
    matches: (bundle.entry ?? []).map((e) => summarizeMatch(e.resource)),
    nextToken: nextTokenFromBundle(bundle),
    note:
      bundle.total > (bundle.entry ?? []).length
        ? "More results available - pass nextToken as continuationToken to get the next page."
        : null,
  });
}

export async function countProducts(filters = {}) {
  const bundle = await apiGet(
    "/MedicinalProductDefinition?" + buildSearchQuery(filters, { _summary: "count" }),
  );
  return { total: bundle.total ?? null };
}

// ---------------------------------------------------------------------------
// $everything + parsing
// ---------------------------------------------------------------------------

export async function getEverything(id) {
  return apiGet(`/MedicinalProductDefinition/${encodeURIComponent(id)}/$everything`);
}

function parseIngredient(ing) {
  const sub = ing.substance ?? {};
  const subCoding = first(sub.code?.concept?.coding);
  const strengths = (Array.isArray(sub.strength) ? sub.strength : [sub.strength])
    .filter(Boolean)
    .map((s) =>
      dropEmpty({
        presentation: ratioInfo(s.presentationRatio),
        presentationRange: s.presentationRatioRange ?? null,
        concentration: ratioInfo(s.concentrationRatio),
        concentrationRange: s.concentrationRatioRange ?? null,
        comparator: (() => {
          const c = first(s.extension)?.valueCoding;
          return c ? { code: c.code, label: interpretCoding(c) } : null;
        })(),
        referenceStrength: (s.referenceStrength ?? []).map((r) =>
          dropEmpty({
            substance: codingInfo(r.substance?.concept),
            strength: ratioInfo(r.strengthRatio),
          }),
        ),
      }),
    );
  return dropEmpty({
    ingredientId: ing.id,
    role: codingInfo(ing.role),
    substance: subCoding
      ? {
          code: subCoding.code,
          system: subCoding.system,
          name: subCoding.display ?? null,
        }
      : null,
    strengths,
    for: (Array.isArray(ing.for) ? ing.for : [ing.for])
      .filter(Boolean)
      .map((f) => f.reference),
  });
}

/** Skill-compatible field/value/interpretation rows for one ingredient. */
function ingredientRows(ing) {
  const p = parseIngredient(ing);
  const rows = [];
  if (p.substance) {
    rows.push({
      field: "Substance code",
      value: p.substance.code,
      interpretation: p.substance.name
        ? `IDMP substance (SPOR SMS) - ${p.substance.name}`
        : "IDMP substance (SPOR SMS)",
    });
    if (p.substance.system) {
      rows.push({
        field: "Substance system",
        value: p.substance.system,
        interpretation: "SPOR SubstanceDefinition service",
      });
    }
  }
  if (p.role) {
    rows.push({ field: "Role", value: p.role.code, interpretation: p.role.label });
  }
  const s = (p.strengths ?? [])[0];
  const ratio = s?.presentation ?? s?.concentration;
  if (ratio) {
    rows.push({
      field: "Strength",
      value: `${ratio.numerator.value} / ${ratio.denominator.value}`,
      interpretation: s.presentation
        ? "numerator / denominator (presentation strength)"
        : "numerator / denominator (concentration strength)",
    });
    rows.push({
      field: "Numerator unit",
      value: ratio.numerator.unitCode,
      interpretation: ratio.numerator.unit,
    });
    rows.push({
      field: "Denominator unit",
      value: ratio.denominator.unitCode,
      interpretation: ratio.denominator.unit,
    });
    rows.push({
      field: "Strength (human)",
      value: ratio.human,
      interpretation: "Interpreted strength",
    });
    if (s.comparator) {
      rows.push({
        field: "Comparator",
        value: s.comparator.code,
        interpretation: s.comparator.label,
      });
    }
  }
  if ((p.for ?? []).length) {
    rows.push({
      field: "For (form ref)",
      value: p.for[0],
      interpretation: "Administrable form",
    });
  }
  return { ingredientId: p.ingredientId, rows };
}

function parseAuthorization(ra) {
  const ext = (url) =>
    (ra.extension ?? []).find((e) => (e.url ?? "").endsWith(url))?.valueDateTime ??
    (ra.extension ?? []).find((e) => (e.url ?? "").endsWith(url))?.valueDate ??
    null;
  return dropEmpty({
    id: ra.id,
    type: codingInfo(ra.type),
    maNumber: (ra.identifier ?? []).map((i) => i.value).filter(Boolean),
    region: codingInfo(first(ra.region)),
    status: codingInfo(ra.status),
    statusDate: ra.statusDate ?? null,
    dateOfFirstAuthorisation: ext("dateOfFirstAuthorisation"),
    internationalBirthDate: ext("internationalBirthDate"),
    holder: ra.holder?.reference ?? ra.holder?.identifier?.value ?? null,
    regulator: ra.regulator?.reference ?? null,
    subject: (Array.isArray(ra.subject) ? ra.subject : [ra.subject])
      .filter(Boolean)
      .map((s) => s.reference),
    procedures: [ra.case]
      .filter(Boolean)
      .flatMap((c) => [c, ...(c.application ?? [])])
      .map((c) =>
        dropEmpty({
          number: c.identifier?.value ?? null,
          type: codingInfo(c.type),
          start: c.datePeriod?.start ?? c.dateDateTime ?? null,
          end: c.datePeriod?.end ?? null,
        }),
      ),
  });
}

function parsePackage(pp) {
  return dropEmpty({
    id: pp.id,
    description: typeof pp.description === "string" ? pp.description : null,
    packSize: (pp.containedItemQuantity ?? []).map((q) =>
      dropEmpty({ value: q.value, unitCode: q.code, unit: labelForCode(q.code) ?? q.unit ?? null }),
    ),
    identifiers: (pp.identifier ?? []).map((i) => i.value).filter(Boolean),
    containers: (pp.packaging ? [pp.packaging] : []).map(function walk(pkg) {
      return dropEmpty({
        type: codingInfo(pkg.type),
        quantity: pkg.quantity ?? null,
        material: (pkg.material ?? []).map((m) => codingInfo(m)),
        inner: (pkg.packaging ?? []).map(walk),
      });
    }),
  });
}

function parseAdministrable(ap) {
  return dropEmpty({
    id: ap.id,
    doseForm: codingInfo(ap.administrableDoseForm),
    unitOfPresentation: codingInfo(ap.unitOfPresentation),
    routesOfAdministration: (ap.routeOfAdministration ?? []).map((r) =>
      codingInfo(r.code),
    ),
  });
}

function parseProduct(mpd) {
  const names = (mpd.name ?? []).map((n) =>
    dropEmpty({
      productName: n.productName,
      parts: (n.part ?? []).map((p) =>
        dropEmpty({ part: p.part, type: codingInfo(p.type) }),
      ),
      usage: (n.usage ?? []).map((u) =>
        dropEmpty({
          country: codingInfo(u.country),
          language: codingInfo(u.language),
        }),
      ),
    }),
  );
  let indication = null;
  if (typeof mpd.indication === "string") {
    indication =
      mpd.indication.length > 1500
        ? mpd.indication.slice(0, 1500) + " ...[truncated]"
        : mpd.indication;
  }
  return dropEmpty({
    id: mpd.id,
    name: first(mpd.name)?.productName ?? null,
    identifiers: (mpd.identifier ?? []).map((i) => i.value).filter(Boolean),
    status: codingInfo(mpd.status),
    statusDate: mpd.statusDate ?? null,
    domain: codingInfo(mpd.domain),
    combinedDoseForm: codingInfo(mpd.combinedPharmaceuticalDoseForm),
    legalStatusOfSupply: codingInfo(mpd.legalStatusOfSupply),
    additionalMonitoring: codingInfo(mpd.additionalMonitoringIndicator) ?? null,
    pediatricUse: codingInfo(mpd.pediatricUseIndicator),
    classifications: (mpd.classification ?? []).map((c) => codingInfo(c)),
    indication,
    names,
    crossReferences: (mpd.crossReference ?? []).map((cr) =>
      dropEmpty({
        product: cr.product?.reference ?? null,
        type: codingInfo(cr.type),
      }),
    ),
    lastUpdated: mpd.meta?.lastUpdated ?? null,
  });
}

/**
 * Fetch $everything and return it as a structured, compact object.
 * `maxPackages` caps the packages array (bundles for big products can carry
 * hundreds of PackagedProductDefinitions).
 */
export async function getProduct(id, { maxPackages = 25, includeRaw = false, resolveNames = false } = {}) {
  const bundle = await getEverything(id);
  const byType = {};
  for (const e of bundle.entry ?? []) {
    const t = e.resource?.resourceType;
    if (!t) continue;
    (byType[t] ??= []).push(e.resource);
  }
  const mpd = (byType.MedicinalProductDefinition ?? [])[0];
  if (!mpd) throw new Error(`No MedicinalProductDefinition in $everything for id ${id}`);

  const ingredients = (byType.Ingredient ?? []).map(parseIngredient);
  if (resolveNames) {
    for (const ing of ingredients) {
      if (!ing.substance?.code || ing.substance.name) continue;
      try {
        const sub = await resolveSubstance(ing.substance.code);
        if (sub?.preferredName) {
          ing.substance.name = sub.preferredName;
          ing.substance.greekName = sub.greekName ?? null;
          ing.substance.molecularFormula = sub.molecularFormula ?? null;
          ing.substance.unii = sub.unii ?? null;
        }
      } catch {
        // SMS export unavailable - leave the code as-is
      }
    }
  }

  const packagesAll = byType.PackagedProductDefinition ?? [];
  const result = dropEmpty({
    product: parseProduct(mpd),
    authorizations: (byType.RegulatedAuthorization ?? []).map(parseAuthorization),
    ingredients,
    administrableForms: (byType.AdministrableProductDefinition ?? []).map(parseAdministrable),
    packages: packagesAll.slice(0, maxPackages).map(parsePackage),
    packagesTotal: packagesAll.length,
    packagesNote:
      packagesAll.length > maxPackages
        ? `Showing ${maxPackages} of ${packagesAll.length} packages - raise maxPackages to see more.`
        : null,
    resourceCounts: Object.fromEntries(
      Object.entries(byType).map(([k, v]) => [k, v.length]),
    ),
  });
  if (includeRaw) result.rawBundle = bundle;
  return result;
}

/**
 * Skill-compatible flow: search by name (or take an explicit id), pick the
 * first match, pull $everything and return ingredient field/value/interpretation
 * rows. Mirrors the JSON shape of Get-EmaSubstance.ps1.
 */
export async function getSubstance({ name, id, count = 10, resolveNames = true } = {}) {
  const result = { query: name ?? null, matches: [], selected: null, ingredients: [] };
  let targetId = id;
  if (!targetId) {
    if (!name) throw new Error("Provide `name` (product/substance to search) or `id`.");
    const sr = await searchProducts({ name, count });
    result.total = sr.total;
    result.matches = (sr.matches ?? []).map((m) => ({
      id: m.id,
      name: m.name,
      status: m.status?.label ?? m.status?.code ?? null,
    }));
    if (!result.matches.length) return result;
    targetId = result.matches[0].id;
  }
  result.selected = targetId;

  const bundle = await getEverything(targetId);
  const resources = (bundle.entry ?? []).map((e) => e.resource).filter(Boolean);
  const mpd = resources.find((r) => r.resourceType === "MedicinalProductDefinition");
  if (mpd) {
    result.product = {
      id: mpd.id,
      name: first(mpd.name)?.productName ?? null,
      status: codingInfo(mpd.status)?.label ?? null,
      domain: codingInfo(mpd.domain)?.label ?? codingInfo(mpd.domain)?.code ?? null,
    };
  }
  const ingredientResources = resources.filter((r) => r.resourceType === "Ingredient");
  result.ingredients = ingredientResources.map(ingredientRows);

  // Enrich each ingredient's substance code with its real name from SPOR SMS
  // (best-effort; a failure just leaves the code unresolved).
  if (resolveNames) {
    const substanceNames = [];
    for (const ing of result.ingredients) {
      const codeRow = ing.rows.find((r) => r.field === "Substance code");
      if (!codeRow?.value) continue;
      let sub = null;
      try {
        sub = await resolveSubstance(codeRow.value);
      } catch {
        // SMS export unavailable - keep the raw code
      }
      if (sub?.preferredName) {
        codeRow.interpretation = `IDMP substance (SPOR SMS) - ${sub.preferredName}`;
        ing.substanceName = sub.preferredName;
        ing.substanceGreekName = sub.greekName ?? null;
        ing.molecularFormula = sub.molecularFormula ?? null;
        ing.unii = sub.unii ?? null;
        ing.innNumber = sub.innNumber ?? null;
        substanceNames.push(sub.preferredName);
      }
    }
    if (substanceNames.length) result.substanceNames = [...new Set(substanceNames)];
  }
  return result;
}
