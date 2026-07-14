// Direct smoke test of the EMA client (no MCP transport).
// Run: node scripts/smoke.js
import {
  authStatus,
  searchProducts,
  countProducts,
  getSubstance,
  getProduct,
} from "../src/ema-client.js";
import { resolveTerm } from "../src/spor-rms.js";
import { resolveSubstance, searchSubstances } from "../src/spor-sms.js";

const show = (label, v) => {
  console.log(`\n===== ${label} =====`);
  console.log(JSON.stringify(v, null, 2));
};

const auth = await authStatus();
show("auth_status", auth);
if (!auth.tokenOk) process.exit(1);

show("count name=ibuprofen", await countProducts({ name: "ibuprofen" }));

const sr = await searchProducts({ name: "ibuprofen", count: 10, sort: "name" });
show("search name=ibuprofen (first 3 matches)", {
  total: sr.total,
  returned: sr.returned,
  matches: sr.matches.slice(0, 3),
  nextToken: sr.nextToken ? sr.nextToken.slice(0, 30) + "..." : null,
});

show("RMS live resolve: unit mg (list 100000110633 / term 100000110655)",
  await resolveTerm("100000110633", "100000110655"));
show("RMS live resolve: dose form (list 200000000004 / term 100000073665)",
  await resolveTerm("200000000004", "100000073665"));

show("SMS resolve substance 100000090365", await resolveSubstance("100000090365"));
show("SMS search 'paracetamol' (first 5)", (await searchSubstances("paracetamol", { limit: 5 })));

const sub = await getSubstance({ name: "ibuprofen" });
show("get_substance ibuprofen (product + first ingredient, names resolved)", {
  product: sub.product,
  selected: sub.selected,
  substanceNames: sub.substanceNames,
  firstIngredient: sub.ingredients[0] ?? null,
});

if (sub.selected) {
  const prod = await getProduct(sub.selected, { maxPackages: 3 });
  show("get_product (structure overview)", {
    product: prod.product,
    authorizations: prod.authorizations,
    ingredients: prod.ingredients,
    administrableForms: prod.administrableForms,
    packagesTotal: prod.packagesTotal,
    firstPackage: (prod.packages ?? [])[0] ?? null,
    resourceCounts: prod.resourceCounts,
  });
}

console.log("\nSmoke test finished OK.");
