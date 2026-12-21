// BIMja Render: engineering services read from what a model carries about its elements.
// A Navisworks export gives every element a name, a layer, a category, a type, its branch of the selection tree and its
// source file. Service codes and names live there (a layer "M-CHWS-L02", a branch "Fire Water", a file "…-ELE-…").
// This file reads them, and says for every answer where it was read from, so nothing is passed off as engineering data:
// an element with no sign of a service stays unclassified. When the element carries its own service or system
// (keys service, system, system_name, system_type, written by an exporter that reads the properties), that wins.
// Pure functions, no DOM: used by the material rules, the selects, the reports and the tests.

const two = (re) => new RegExp(re, "i");
/** The services, in the order they are tried. codes: whole tokens (CHWS, CHWS01, chws); words: text anywhere. material: the library material the service gets from material.services. */
export const SERVICES = [
  { id: "chilled_water", name: "Chilled water", discipline: "Mechanical", material: "blue pipe", codes: ["CHW", "CHWS", "CHWR", "CHWP", "CHS", "CHR"], words: two("chill(ed)?[ _-]?water") },
  { id: "condenser_water", name: "Condenser water", discipline: "Mechanical", material: "green pipe", codes: ["CDW", "CDWS", "CDWR", "CWS", "CWR", "CND"], words: two("condens(er|ing)[ _-]?water") },
  { id: "elv", name: "ELV and controls", discipline: "ELV", material: "grey plastic", codes: ["ELV", "BMS", "CCTV", "ACS", "FAS", "PAS", "ICT", "SCS", "SEC", "COMM", "TEL"], words: two("extra[ _-]?low[ _-]?voltage|cctv|access[ _-]?control|fire[ _-]?alarm|public[ _-]?address|structured[ _-]?cabling|data[ _-]?cabl|telecom|communication") },
  { id: "fire_water", name: "Fire water", discipline: "Fire protection", material: "red pipe", codes: ["FWS", "FPS", "SPR", "FHR", "FW", "FP", "FH", "FS"], words: two("fire[ _-]?water|sprinkler|fire[ _-]?(protection|fighting|main|hydrant|hose|pump|suppression)|hydrant|wet[ _-]?riser|deluge") },
  { id: "drainage", name: "Drainage", discipline: "Plumbing", material: "pvc", codes: ["DRN", "SAN", "SWD", "RWP", "RWD", "DR", "SD", "WW", "SS", "SW", "VP"], words: two("drain|sewer|sewage|waste[ _-]?water|storm[ _-]?water|rain[ _-]?water|soil[ _-]?(pipe|stack|vent)|sanitary") },
  { id: "domestic_water", name: "Domestic water", discipline: "Plumbing", material: "copper", codes: ["DCW", "DHW", "CWM", "MWS", "HWS", "HWR", "DW", "PW"], words: two("domestic[ _-]?(cold|hot)?[ _-]?water|potable|cold[ _-]?water|hot[ _-]?water|make[ _-]?up[ _-]?water|mains[ _-]?water") },
  { id: "refrigerant", name: "Refrigerant", discipline: "Mechanical", material: "copper", codes: ["REF", "RL", "RG", "RS"], words: two("refrigerant") },
  { id: "fuel", name: "Fuel", discipline: "Mechanical", material: "yellow pipe", codes: ["FOS", "FOR", "DSL", "FO"], words: two("fuel[ _-]?oil|diesel|fuel[ _-]?(pipe|line|tank|supply|return)") },
  { id: "gas", name: "Gas and compressed air", discipline: "Mechanical", material: "yellow pipe", codes: ["LPG", "GAS", "NG", "CA"], words: two("natural[ _-]?gas|compressed[ _-]?air|nitrogen") },
  { id: "hvac_duct", name: "HVAC ducts", discipline: "Mechanical", material: "galvanised", codes: ["SAD", "RAD", "EAD", "FAD", "OAD", "SA", "RA", "EA", "OA"], words: two("\\bduct|supply[ _-]?air|return[ _-]?air|exhaust[ _-]?air|fresh[ _-]?air|outside[ _-]?air|air[ _-]?terminal|diffuser|grille") },
  { id: "cable_tray", name: "Cable trays", discipline: "Electrical", material: "galvanised", codes: ["CTR", "CBT", "LDR", "TRK"], words: two("cable[ _-]?(tray|ladder|basket|carrier|trunking)|trunking|raceway|wireway|cable[ _-]?containment") },
  { id: "electrical", name: "Electrical", discipline: "Electrical", material: "dark equipment", codes: ["ELEC", "UPS", "PDU", "RMU", "MDB", "SMDB", "ATS", "STS", "GEN", "BUS", "EL", "LV", "MV", "HV", "DB", "TX"], words: two("electrical|switch[ _-]?(gear|board)|transformer|bus[ _-]?(bar|duct|way)|generator|distribution[ _-]?board|panel[ _-]?board|conduit|lighting|luminaire|IfcElectric|IfcCableSegment") },
  { id: "hvac_equipment", name: "HVAC equipment", discipline: "Mechanical", material: "equipment", codes: ["AHU", "FCU", "CRAH", "CRAC", "PAU", "MAU", "VAV", "FAHU"], words: two("air[ _-]?handling|fan[ _-]?coil|chiller|cooling[ _-]?tower|heat[ _-]?exchanger") },
  { id: "it_racks", name: "Racks and IT", discipline: "IT", material: "server rack", codes: ["RACK", "SRV"], words: two("\\bserver|it[ _-]?rack|data[ _-]?hall[ _-]?rack|network[ _-]?rack") },
];
export const serviceNamed = (text) => { const t = String(text || "").toLowerCase().trim(); return SERVICES.find((s) => s.id === t || s.name.toLowerCase() === t) || null; };
const CODE = new Map(); for (const s of SERVICES) for (const c of s.codes) if (!CODE.has(c)) CODE.set(c, s);

const DISCIPLINES = [["Architecture", two("architect"), ["ARC", "ARCH", "AR"]], ["Structure", two("structur"), ["STR", "STRUCT", "ST"]], ["Civil", two("civil|external[ _-]?works"), ["CIV", "CIVIL"]], ["Fire protection", two("fire[ _-]?(protection|fighting)"), ["FF", "FPR", "FIRE"]],
  ["Plumbing", two("plumbing|public[ _-]?health"), ["PLB", "PLUMB", "PH", "PLU"]], ["Electrical", two("electrical"), ["ELE", "ELEC", "EL"]], ["ELV", two("extra[ _-]?low[ _-]?voltage"), ["ELV", "ICT"]], ["Mechanical", two("mechanical|hvac"), ["MEC", "MECH", "HVAC", "ME"]], ["MEP", two("\\bmep\\b"), ["MEP"]]];

const tokens = (s) => String(s).split(/[^A-Za-z0-9]+/).filter(Boolean).map((t) => t.toUpperCase().replace(/\d+$/, "")).filter(Boolean);
const seen = new Map(); /* one answer per text: a heavy model repeats a few thousand texts over millions of elements */
/** What one text says: { service, how: "words" | "code" | "short code", matched } or null. */
function read(text) {
  let r = seen.get(text); if (r !== undefined) return r; r = null;
  for (const s of SERVICES) { const m = s.words.exec(text); if (m) { r = { service: s, how: "words", matched: m[0] }; break; } }
  if (!r) { let short = null; for (const t of tokens(text)) { const s = CODE.get(t); if (!s) continue; if (t.length >= 3) { r = { service: s, how: "code", matched: t }; break; } short ??= { service: s, how: "short code", matched: t }; } r ??= short; }
  if (seen.size > 200000) seen.clear(); seen.set(text, r); return r;
}
const own = (el) => { for (const k of ["service", "system_type", "system_name", "system"]) if (typeof el[k] === "string" && el[k]) return [k, el[k]]; return null; };
const cache = new WeakMap();
/**
 * The service of an element: { id, name, discipline, system, from, matched, confidence } or null (no sign of one).
 * from: where it was read ("its own service", "layer", "tree branch", "name", "type", "category", "source file").
 * confidence: "stated" (the element carries it), "name" (a service name or a code of three letters or more),
 * "short code" (a two-letter code alone, such as SA or FW: check it).
 */
export function serviceOf(el) {
  if (!el || typeof el !== "object") return null; let r = cache.get(el); if (r !== undefined) return r; r = null;
  const done = (x, from, text, stated) => ({ id: x.service.id, name: x.service.name, discipline: x.service.discipline, system: stated || (from === "layer" || from === "tree branch" ? String(text) : null), from, matched: x.matched, confidence: stated ? "stated" : x.how === "short code" ? "short code" : "name" });
  const o = own(el);
  if (o) { const x = read(o[1]); r = x ? done(x, "its own " + o[0].replace("_", " "), o[1], o[1]) : { id: "other", name: o[1], discipline: typeof el.discipline === "string" ? el.discipline : null, system: o[1], from: "its own " + o[0].replace("_", " "), matched: o[1], confidence: "stated" }; }
  else {
    const src = []; if (el.layer) src.push(["layer", el.layer]); if (Array.isArray(el.path)) for (const p of el.path) if (p) src.push(["tree branch", p]); if (el.name) src.push(["name", el.name]); if (el.type) src.push(["type", el.type]); if (el.category) src.push(["category", el.category]); if (el.class || el.ifc_class) src.push(["category", el.class || el.ifc_class]); if (el.source) src.push(["source file", String(el.source).split(/[\\/]/).pop().replace(/\.[A-Za-z0-9]{2,5}$/, "")]);
    let short = null; for (const [from, text] of src) { const x = read(String(text)); if (!x) continue; if (x.how !== "short code") { r = done(x, from, text); break; } if (!short && from !== "category" && from !== "source file") short = done(x, from, text); }
    r ??= short;
  }
  cache.set(el, r); return r;
}
const dseen = new Map();
/** The discipline of an element: what it carries (discipline), else its service's, else what its source file or tree says. null when nothing says. */
export function disciplineOf(el) {
  if (!el || typeof el !== "object") return null; if (typeof el.discipline === "string" && el.discipline && !/^(other|unknown|generic)$/i.test(el.discipline)) return el.discipline; const s = serviceOf(el); if (s?.discipline) return s.discipline;
  const texts = []; if (el.source) texts.push(String(el.source).split(/[\\/]/).pop()); if (Array.isArray(el.path)) texts.push(...el.path.slice(-2)); if (el.layer) texts.push(el.layer);
  for (const text of texts) { let d = dseen.get(text); if (d === undefined) { d = null; for (const [name, re] of DISCIPLINES) if (re.test(text)) { d = name; break; } if (!d) { const ts = tokens(text); for (const [name, , codes] of DISCIPLINES) if (ts.some((t) => t.length >= 3 && codes.includes(t))) { d = name; break; } } if (dseen.size > 50000) dseen.clear(); dseen.set(text, d); } if (d) return d; }
  return null;
}
/** The text a rule or a select is matched against, for the fields service, discipline and system ("" when the element has none). */
export function serviceField(field, el) { if (field === "discipline") return disciplineOf(el) || ""; const s = serviceOf(el); if (!s) return ""; return field === "system" ? s.system || "" : `${s.name} | ${s.id}`; }
