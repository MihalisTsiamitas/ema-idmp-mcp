// Minimal, dependency-free XML -> JS parser.
// Good enough for the myDATA RequestedDoc payloads (no CDATA/namespaces logic beyond stripping prefixes).
// Not a general-purpose parser; keep inputs to the AADE schema.

export function parseXml(xml) {
  let i = 0;
  const n = xml.length;

  function skipProlog() {
    xml = xml.replace(/<\?xml[\s\S]*?\?>/g, "").replace(/<!--[\s\S]*?-->/g, "");
  }
  skipProlog();
  i = 0;

  function parseNode() {
    // find next '<'
    while (i < xml.length && xml[i] !== "<") i++;
    if (i >= xml.length) return null;
    if (xml[i + 1] === "/") return null; // closing tag -> let caller handle

    i++; // skip '<'
    let name = "";
    while (i < xml.length && !/[\s/>]/.test(xml[i])) name += xml[i++];
    name = name.replace(/^.*:/, ""); // strip namespace prefix

    // attributes (ignored, but skip them respecting quotes so '/' inside a value is safe)
    let quote = null;
    while (i < xml.length) {
      const c = xml[i];
      if (quote) { if (c === quote) quote = null; i++; continue; }
      if (c === '"' || c === "'") { quote = c; i++; continue; }
      if (c === ">" || c === "/") break;
      i++;
    }
    let selfClose = false;
    if (xml[i] === "/") { selfClose = true; i++; }
    if (xml[i] === ">") i++;

    const node = { _name: name };
    if (selfClose) return node;

    let text = "";
    while (i < xml.length) {
      if (xml[i] === "<") {
        if (xml[i + 1] === "/") {
          // closing tag
          i += 2;
          while (i < xml.length && xml[i] !== ">") i++;
          i++; // skip '>'
          break;
        } else {
          const child = parseNode();
          if (child) addChild(node, child);
        }
      } else {
        text += xml[i++];
      }
    }
    const t = decode(text.trim());
    if (t) node._text = t;
    return node;
  }

  function addChild(parent, child) {
    const key = child._name;
    const val = simplify(child);
    if (parent[key] === undefined) parent[key] = val;
    else if (Array.isArray(parent[key])) parent[key].push(val);
    else parent[key] = [parent[key], val];
  }

  function simplify(node) {
    const keys = Object.keys(node).filter((k) => k !== "_name");
    if (keys.length === 1 && keys[0] === "_text") return node._text;
    const o = {};
    for (const k of keys) if (k !== "_name") o[k] = node[k];
    return o;
  }

  function decode(s) {
    return s
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&");
  }

  const root = parseNode();
  return root ? { [root._name]: simplify(root) } : {};
}

export function asArray(x) {
  if (x === undefined || x === null) return [];
  return Array.isArray(x) ? x : [x];
}
