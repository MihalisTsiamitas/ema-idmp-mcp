// myDATA REST client — pulls ONLY the authenticated entity's own documents.
// Endpoints per AADE myDATA API Documentation (confirm params against the latest v2.0.2).
//   RequestTransmittedDocs : documents the entity ISSUED  (your sell-in invoices)
//   RequestDocs            : documents issued TO the entity (received / counterpart)
// Auth headers: aade-user-id + Ocp-Apim-Subscription-Key.

import { parseXml, asArray } from "./xml.js";

export function loadCredentials(json) {
  const required = ["aadeUserId", "subscriptionKey", "baseUrl"];
  for (const k of required) if (!json[k]) throw new Error(`credentials.json missing "${k}"`);
  return json;
}

async function call(cred, endpoint, params) {
  const url = new URL(endpoint, cred.baseUrl);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, v);

  const res = await fetch(url, {
    method: "GET",
    headers: {
      "aade-user-id": cred.aadeUserId,
      "Ocp-Apim-Subscription-Key": cred.subscriptionKey,
      "Accept": "application/xml",
    },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`myDATA ${endpoint} -> HTTP ${res.status}: ${body.slice(0, 300)}`);
  return parseXml(body);
}

// Pulls all pages. myDATA pages via continuation keys (nextPartitionKey / nextRowKey).
async function pullAll(cred, endpoint, { dateFrom, dateTo, extraParams = {} } = {}) {
  const invoices = [];
  let mark = "0";
  let nextPartitionKey, nextRowKey, guard = 0;

  do {
    const doc = await call(cred, endpoint, {
      mark,
      dateFrom,
      dateTo,
      entityVatNumber: cred.entityVatNumber,
      nextPartitionKey,
      nextRowKey,
      ...extraParams,
    });
    const requested = doc.RequestedDoc || doc.RequestedDocs || {};
    for (const grp of asArray(requested.invoicesDoc)) {
      for (const inv of asArray(grp.invoice)) invoices.push(inv);
    }
    const cont = requested.continuationToken || {};
    nextPartitionKey = cont.nextPartitionKey;
    nextRowKey = cont.nextRowKey;
  } while (nextPartitionKey && nextRowKey && ++guard < 10000);

  return invoices;
}

export const requestTransmittedDocs = (cred, opts) => pullAll(cred, "RequestTransmittedDocs", opts);
export const requestDocs = (cred, opts) => pullAll(cred, "RequestDocs", opts);

// Convenience: parse an already-downloaded XML file (offline / test).
export function parseSavedXml(xmlText) {
  const doc = parseXml(xmlText);
  const requested = doc.RequestedDoc || doc.RequestedDocs || {};
  const invoices = [];
  for (const grp of asArray(requested.invoicesDoc)) {
    for (const inv of asArray(grp.invoice)) invoices.push(inv);
  }
  return invoices;
}
