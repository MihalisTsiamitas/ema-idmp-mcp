// SPOR RMS (Referentials Management Service) live code resolution.
//
// The PMS API returns RMS *codes* (units, dose forms, countries, roles,
// statuses...). RMS itself offers anonymous "guest" access: GET /v1/sporguest
// sets a `guest-jwt-token` cookie which is then sent as a Bearer token to
// GET /v1/lists/{listId}/terms/{termId}?lang=en. That returns the term with
// names in every EU language. This module wraps that flow with JWT + result
// caching so an assistant can turn any RMS code into a human name without any
// registered account.
//
// Failures are non-fatal: callers fall back to the built-in map / raw code.

const RMS_BASE = "https://spor.ema.europa.eu";
const UA = "ema-pms-mcp (https://github.com/)";

let jwtCache = { value: null, expiresAt: 0 };
const termCache = new Map(); // `${listId}/${termId}/${lang}` -> resolved object

function decodeJwtExp(jwt) {
  try {
    const payload = JSON.parse(
      Buffer.from(jwt.split(".")[1], "base64").toString("utf8"),
    );
    return payload.exp ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

async function getGuestJwt(force = false) {
  const now = Date.now();
  if (!force && jwtCache.value && now < jwtCache.expiresAt - 60_000) {
    return jwtCache.value;
  }
  const res = await fetch(`${RMS_BASE}/v1/sporguest`, {
    headers: { "User-Agent": UA },
  });
  if (!res.ok) throw new Error(`RMS guest handshake failed: HTTP ${res.status}`);
  // The token comes back as a Set-Cookie: guest-jwt-token=...
  const setCookie = res.headers.get("set-cookie") || "";
  const m = setCookie.match(/guest-jwt-token=([^;]+)/);
  if (!m) throw new Error("RMS guest handshake returned no guest-jwt-token cookie.");
  const jwt = m[1];
  jwtCache = {
    value: jwt,
    expiresAt: decodeJwtExp(jwt) || now + 90 * 60_000,
  };
  return jwt;
}

/** Extract the numeric RMS list id from a FHIR `system` URL, if present. */
export function listIdFromSystem(system) {
  if (!system) return null;
  const m = String(system).match(/\/lists\/(\d{9,15})/);
  return m ? m[1] : null;
}

function pickName(termNames, lang) {
  const arr = Array.isArray(termNames?.["term-name"])
    ? termNames["term-name"]
    : termNames?.["term-name"]
      ? [termNames["term-name"]]
      : [];
  const names = arr.map((x) => x.name).filter(Boolean);
  const hit =
    names.find((n) => n.lang === lang) ||
    names.find((n) => n.lang === "en") ||
    names[0];
  return { chosen: hit?.text ?? null, all: names.map((n) => ({ lang: n.lang, text: n.text })) };
}

/**
 * Resolve one RMS term to a name. Returns null on any failure so the caller
 * can gracefully fall back.
 */
export async function resolveTerm(listId, termId, { lang = "en", retried = false } = {}) {
  if (!listId || !termId) return null;
  const key = `${listId}/${termId}/${lang}`;
  if (termCache.has(key)) return termCache.get(key);
  let jwt;
  try {
    jwt = await getGuestJwt();
  } catch {
    return null;
  }
  const res = await fetch(
    `${RMS_BASE}/v1/lists/${listId}/terms/${termId}?lang=${encodeURIComponent(lang)}`,
    { headers: { "User-Agent": UA, Accept: "application/json", Authorization: `Bearer ${jwt}` } },
  );
  if ((res.status === 401 || res.status === 403) && !retried) {
    await getGuestJwt(true);
    return resolveTerm(listId, termId, { lang, retried: true });
  }
  if (!res.ok) {
    termCache.set(key, null);
    return null;
  }
  const json = await res.json().catch(() => null);
  const ct = json?.["term-details"]?.["controlled-term"];
  if (!ct) {
    termCache.set(key, null);
    return null;
  }
  const { chosen, all } = pickName(ct["term-names"], lang);
  const out = {
    listId,
    listName: ct["list-reference"]?.name ?? null,
    termId,
    name: chosen,
    symbol: ct.symbols?.symbol?.name?.text ?? null,
    status: ct.status?.code ?? null,
    names: all,
  };
  termCache.set(key, out);
  return out;
}

/** Resolve a FHIR coding {code, system} via RMS. Null if not resolvable. */
export async function resolveCoding(coding, opts = {}) {
  if (!coding?.code) return null;
  const listId = listIdFromSystem(coding.system);
  if (!listId) return null;
  return resolveTerm(listId, coding.code, opts);
}
