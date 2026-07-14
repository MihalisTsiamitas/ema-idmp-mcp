// SPOR SMS (Substances Management Service) code resolution via the public
// substance export.
//
// The PMS API references ingredients by SMS substance id (e.g. 100000090365)
// but there is no anonymous per-substance API. EMA does publish a full public
// CSV export of current substances, which maps SMS_ID -> names (all languages)
// plus molecular formula, UNII, INN number, EV code etc. This module downloads
// that CSV once (cached to disk, refreshed after a configurable age) and builds
// an in-memory index for id lookups and name search.
//
// CSV columns:
//   #SMS_ID, Substance_Name, Is_Preferred_Name, Language, Name_Source,
//   Substance_Domain, Status, Substance_Type, Molecular_Formula,
//   Molecular_Weight, Inchikey, Comment, Created_Date, Last_Updated_Date,
//   EV_Code, SVG_Flag, UNII, INN_Number, PhEur_Number, EC_List/Number,
//   Parent_Substance, Replacement_Substance

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CSV_URL = "https://spor.ema.europa.eu/web-ui-data-backend/download/csv";
const UA = "ema-pms-mcp (https://github.com/)";

function cacheDir() {
  return process.env.EMA_PMS_CACHE || path.join(__dirname, "..", ".cache");
}
function csvPath() {
  return path.join(cacheDir(), "sms-substances.csv");
}
function maxAgeMs() {
  const days = Number(process.env.EMA_PMS_SMS_MAX_AGE_DAYS || 30);
  return days * 86_400_000;
}

/** Parse one CSV line into fields, honouring "quoted, fields" and "" escapes. */
function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQ = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

async function downloadCsv() {
  fs.mkdirSync(cacheDir(), { recursive: true });
  const res = await fetch(CSV_URL, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`SMS export download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(csvPath(), buf);
  return buf.length;
}

/** Ensure the CSV exists and is fresh. Returns {path, ageDays, downloaded}. */
export async function ensureCsv({ force = false } = {}) {
  const p = csvPath();
  let stat = null;
  try {
    stat = fs.statSync(p);
  } catch {
    // missing
  }
  const stale = !stat || Date.now() - stat.mtimeMs > maxAgeMs();
  let downloaded = false;
  if (force || stale) {
    await downloadCsv();
    downloaded = true;
    stat = fs.statSync(p);
  }
  return {
    path: p,
    sizeBytes: stat.size,
    ageDays: Math.floor((Date.now() - stat.mtimeMs) / 86_400_000),
    downloaded,
  };
}

// Column indices (0-based) from the header above.
const COL = {
  id: 0, name: 1, preferred: 2, language: 3, source: 4, domain: 5, status: 6,
  type: 7, formula: 8, weight: 9, inchikey: 10, evCode: 14, unii: 16,
  inn: 17, phEur: 18, ecNumber: 19,
};

let indexCache = null; // Map id -> substance core

async function buildIndex() {
  await ensureCsv();
  const byId = new Map();
  const rl = readline.createInterface({
    input: fs.createReadStream(csvPath(), { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  let first = true;
  for await (const line of rl) {
    if (first) {
      first = false;
      continue;
    }
    if (!line) continue;
    const f = parseCsvLine(line);
    const id = f[COL.id];
    if (!id) continue;
    let rec = byId.get(id);
    if (!rec) {
      rec = {
        id,
        preferredName: null,
        names: [],
        greekName: null,
        molecularFormula: f[COL.formula] || null,
        molecularWeight: f[COL.weight] || null,
        unii: f[COL.unii] || null,
        innNumber: f[COL.inn] || null,
        evCode: f[COL.evCode] || null,
        domain: f[COL.domain] || null,
        substanceType: f[COL.type] || null,
        status: f[COL.status] || null,
      };
      byId.set(id, rec);
    }
    const name = f[COL.name];
    const lang = f[COL.language];
    const isPref = f[COL.preferred] === "True";
    if (isPref) rec.preferredName = name;
    if (!rec.greekName && /greek/i.test(lang || "")) rec.greekName = name;
    // keep English variants for search/context; cap to avoid bloat
    if (/english/i.test(lang || "") && rec.names.length < 8) {
      rec.names.push({ lang, name, source: f[COL.source] || null, preferred: isPref });
    }
  }
  // fall back: if no explicit preferred name, use first English name
  for (const rec of byId.values()) {
    if (!rec.preferredName) rec.preferredName = rec.names[0]?.name ?? null;
  }
  indexCache = byId;
  return byId;
}

async function getIndex() {
  if (!indexCache) await buildIndex();
  return indexCache;
}

/** Resolve one SMS substance id to its core record. Null if unknown. */
export async function resolveSubstance(id) {
  if (!id) return null;
  const idx = await getIndex();
  return idx.get(String(id)) ?? null;
}

/**
 * Search substances by name (any language, case-insensitive substring).
 * Returns up to `limit` distinct substances with their preferred name + id.
 */
export async function searchSubstances(term, { limit = 20 } = {}) {
  if (!term) return [];
  await ensureCsv();
  const needle = term.toLowerCase();
  const found = new Map(); // id -> {id, preferredName, matchedName, ...}
  const rl = readline.createInterface({
    input: fs.createReadStream(csvPath(), { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  let first = true;
  for await (const line of rl) {
    if (first) {
      first = false;
      continue;
    }
    if (!line) continue;
    // cheap pre-filter before the full parse
    if (!line.toLowerCase().includes(needle)) continue;
    const f = parseCsvLine(line);
    const name = f[COL.name] || "";
    if (!name.toLowerCase().includes(needle)) continue;
    const id = f[COL.id];
    if (!id) continue;
    const isPref = f[COL.preferred] === "True";
    const existing = found.get(id);
    if (!existing) {
      if (found.size >= limit && !isPref) continue;
      found.set(id, {
        id,
        preferredName: isPref ? name : null,
        matchedName: name,
        matchedLanguage: f[COL.language] || null,
        molecularFormula: f[COL.formula] || null,
        unii: f[COL.unii] || null,
        innNumber: f[COL.inn] || null,
        domain: f[COL.domain] || null,
      });
    } else if (isPref && !existing.preferredName) {
      existing.preferredName = name;
    }
  }
  const results = [...found.values()].slice(0, limit);
  // best-effort fill of any missing preferred names from the index
  if (results.some((r) => !r.preferredName)) {
    const idx = await getIndex();
    for (const r of results) {
      if (!r.preferredName) r.preferredName = idx.get(r.id)?.preferredName ?? r.matchedName;
    }
  }
  return results;
}
