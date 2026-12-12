// Best-effort SPOR label enrichment for the viewer widget.
//
// The PMS API returns SPOR codes; the parser in ema-client.js labels the ones
// in the built-in map and marks the rest as "SPOR code <n> ...". For display we
// try to replace those with real names from the SPOR RMS guest API (no account
// needed). Everything here is best-effort and time-bounded: a lookup that fails
// or is too slow just leaves the code as it was.

import { resolveCoding, resolveTerm } from "../spor-rms.js";

// Lists a bare unit code (ratio / pack size quantities carry no system URL) is
// tried against, in order: units of measurement, then units of presentation.
const UNIT_LISTS = ["100000110633", "200000000014"];

const isUnresolved = (label) => !label || /^SPOR code /.test(label);
const looksLikeCode = (s) => typeof s === "string" && /^\d{9,15}$/.test(s);

function collect(node, found, seen = new Set()) {
  if (!node || typeof node !== "object" || seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node)) {
    for (const item of node) collect(item, found, seen);
    return;
  }
  if (
    typeof node.code === "string" &&
    typeof node.system === "string" &&
    "label" in node &&
    isUnresolved(node.label)
  ) {
    found.codings.push(node);
  }
  // Units are always looked up, even when the built-in map knows them: its
  // labels are written for strength denominators ("per dose unit (e.g.
  // tablet)") and read badly in pack sizes. RMS gives "mg", "Tablet", ...
  if (looksLikeCode(node.unitCode)) found.units.push(node);
  if (node.numerator && node.denominator && "human" in node) {
    found.ratios.push(node);
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "rawBundle") continue;
    collect(value, found, seen);
  }
}

async function runPool(tasks, concurrency, deadline) {
  let next = 0;
  const worker = async () => {
    while (next < tasks.length && Date.now() < deadline) {
      const task = tasks[next++];
      try {
        await task();
      } catch {
        // best-effort: keep the raw code
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker));
}

/** Same text format as ratioInfo() in ema-client.js. */
function ratioHuman(r) {
  const num = r.numerator ?? {};
  const den = r.denominator ?? {};
  const denValue = den.value && den.value !== 1 ? den.value + " " : "";
  return `${num.value ?? "?"} ${num.unit ?? ""} / ${denValue}${den.unit ?? ""}`.trim();
}

/**
 * Replace unresolved SPOR labels in `root` (mutated in place) with names from
 * the SPOR RMS guest API. Returns how many codes were resolved.
 */
export async function enrichSporLabels(root, { timeoutMs = 8000, concurrency = 6 } = {}) {
  const found = { codings: [], units: [], ratios: [] };
  collect(root, found);
  if (!found.codings.length && !found.units.length) return 0;

  const deadline = Date.now() + timeoutMs;
  const codingNames = new Map(); // "system|code" -> name
  const unitNames = new Map(); // code -> symbol or name

  const tasks = [];
  for (const key of new Set(found.codings.map((c) => `${c.system}|${c.code}`))) {
    const [system, code] = [key.slice(0, key.lastIndexOf("|")), key.slice(key.lastIndexOf("|") + 1)];
    tasks.push(async () => {
      const term = await resolveCoding({ system, code });
      if (term?.name) codingNames.set(key, term.name);
    });
  }
  for (const code of new Set(found.units.map((u) => u.unitCode))) {
    tasks.push(async () => {
      for (const list of UNIT_LISTS) {
        const term = await resolveTerm(list, code);
        if (term?.name) {
          unitNames.set(code, term.symbol || term.name);
          return;
        }
      }
    });
  }

  // Only results that arrived before the deadline are applied; slower lookups
  // still finish in the background and land in spor-rms.js's cache.
  await Promise.race([
    runPool(tasks, concurrency, deadline),
    new Promise((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now()))),
  ]);

  let resolved = 0;
  for (const c of found.codings) {
    const name = codingNames.get(`${c.system}|${c.code}`);
    if (name) {
      c.label = name;
      resolved++;
    }
  }
  for (const u of found.units) {
    const name = unitNames.get(u.unitCode);
    if (name) {
      u.unit = name;
      resolved++;
    }
  }
  for (const r of found.ratios) r.human = ratioHuman(r);
  return resolved;
}
