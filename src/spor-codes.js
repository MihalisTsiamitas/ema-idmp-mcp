// Built-in SPOR code -> human label map.
//
// The PMS Public API returns SPOR *codes* (RMS term IDs, SMS substance IDs,
// OMS location IDs), not names. Resolving arbitrary codes requires a separate
// SPOR RMS/SMS account (anonymous access is rejected with 401), so this module
// only carries labels that have been verified against EMA documentation or
// real API responses. Unknown codes are surfaced as-is - never invent meaning.

/** RMS term ID -> verified human label. */
export const TERM_LABELS = {
  // Ingredient roles (list 100000072050)
  "100000072072": "Active ingredient",
  "100000072076": "Excipient",
  // Quantity operator / comparator
  "100000000049": "equal to (=)",
  // Units of measurement (list 100000110633)
  "100000110655": "mg",
  "100000110654": "g",
  "100000110660": "microgram",
  "100000110693": "mL",
  // Units of presentation
  "200000002152": "per dose unit (e.g. tablet)",
  // Regulatory authorisation types (list 220000000060) - from the PMS Data
  // Elements Reference: 220000000061 marks marketing-authorisation rows,
  // 220000000062 marks orphan-designation rows.
  "220000000061": "Marketing authorisation (regulatory authorisation type)",
  "220000000062": "Orphan designation (regulatory authorisation type)",
};

/** RMS list ID (the `system` URL tail) -> what that list contains. */
export const LIST_SYSTEMS = {
  "100000000002": "Countries (SPOR RMS)",
  "100000000004": "Product domain (SPOR RMS)",
  "100000072050": "Ingredient roles (SPOR RMS)",
  "100000072051": "Legal status of supply (SPOR RMS)",
  "100000072057": "Languages (SPOR RMS)",
  "100000093533": "ATC - Anatomical Therapeutic Chemical classification (SPOR RMS)",
  "100000110633": "Units of measurement (SPOR RMS)",
  "100000073346": "Package item (container) types (SPOR RMS)",
  "100000154442": "Marketing authorisation procedure types (SPOR RMS)",
  "100000160406": "Manufacturing operation types (SPOR RMS)",
  "200000000004": "Pharmaceutical dose forms - manufactured (SPOR RMS)",
  "200000000006": "Combined pharmaceutical dose forms (SPOR RMS)",
  "200000000007": "Pharmaceutical dose forms - administrable (SPOR RMS)",
  "200000000008": "Pharmaceutical dose forms (SPOR RMS)",
  "200000000014": "Units of presentation (SPOR RMS)",
  "200000000324": "XEVMPD product types (SPOR RMS)",
  "200000003199": "Packaging materials (SPOR RMS)",
  "220000000060": "Regulatory authorisation types (SPOR RMS)",
};

/**
 * Resolve a SPOR code to a human label.
 * Returns null when the code is unknown (caller decides how to render that).
 */
export function labelForCode(code) {
  if (code === null || code === undefined) return null;
  return TERM_LABELS[String(code)] ?? null;
}

/** Describe what list a SPOR `system` URL points at, if known. */
export function labelForSystem(system) {
  if (!system) return null;
  const m = String(system).match(/(\d{9,15})\/?$/);
  if (m && LIST_SYSTEMS[m[1]]) return LIST_SYSTEMS[m[1]];
  if (/SubstanceDefinition|\/sms/i.test(system)) return "Substance (SPOR SMS)";
  if (/locations/i.test(system)) return "Organisation location (SPOR OMS)";
  return null;
}

/**
 * Best-effort human text for a FHIR coding: prefer the API-provided display,
 * then the built-in map, then an honest "unknown code" marker.
 */
export function interpretCoding(coding) {
  if (!coding) return null;
  if (coding.display) return coding.display;
  const label = labelForCode(coding.code);
  if (label) return label;
  const sys = labelForSystem(coding.system);
  return sys
    ? `SPOR code ${coding.code} - list: ${sys}`
    : `SPOR code ${coding.code} (see system URL)`;
}
