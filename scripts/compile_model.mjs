// Domain-agnostic model compiler: lowers a `.onto` specification via ontoc CLI (lower_json)
// AND emits dari-model/v5 contract, ontology-knowledge-data-v1 knowledge payload,
// type_symbols/scalar_types tables, and resolve_navigation edge table as a Telora module.
//
// Usage:
//   node scripts/compile_model.mjs --input <model.onto> --out <generated.telora>
//     [--namespace <ns>] [--catalog <source_catalog.json>]
//     [--term-mappings <knowledge_term_mappings.json>] [--extra-meta <extra_meta.json>]
//     [--reuse-lower]
// Override compiler path with TELORA_BIN.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DEFAULT_TELORA = path.resolve(ROOT, "../telora/target/release/telora");
const TELORA_BIN = process.env.TELORA_BIN || DEFAULT_TELORA;

function parseArgs(argv) {
  const opts = {
    input: null,
    out: null,
    namespace: null,
    catalog: null,
    termMappings: null,
    extraMeta: null,
    reuseLower: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--input") opts.input = path.resolve(argv[++i]);
    else if (a === "--out") opts.out = path.resolve(argv[++i]);
    else if (a === "--namespace") opts.namespace = argv[++i];
    else if (a === "--catalog") opts.catalog = path.resolve(argv[++i]);
    else if (a === "--term-mappings") opts.termMappings = path.resolve(argv[++i]);
    else if (a === "--extra-meta") opts.extraMeta = path.resolve(argv[++i]);
    else if (a === "--reuse-lower") opts.reuseLower = true;
    else {
      console.error(`[compile_model] Unknown argument: ${a}`);
      process.exit(1);
    }
  }
  if (!opts.input || !opts.out) {
    console.error("[compile_model] Usage: node compile_model.mjs --input <model.onto> --out <generated.telora> [--namespace <ns>] [--catalog <file>] [--term-mappings <file>] [--extra-meta <file>] [--reuse-lower]");
    process.exit(1);
  }
  return opts;
}

const OPTS = parseArgs(process.argv.slice(2));
const ONTO_FILE = OPTS.input;
const OUT_FILE = OPTS.out;
const SOURCE_NAME = path.basename(ONTO_FILE);

// --- 1. Lower .onto via ontoc CLI (or reuse previously lowered StaticModel with --reuse-lower) ---
const ontoSrc = fs.readFileSync(ONTO_FILE, "utf8");
function stripOntoComments(src) {
  let out = "";
  let i = 0;
  let inStr = false;
  let esc = false;
  let depth = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (depth > 0) {
      if (ch === "/" && next === "*") { depth++; i += 2; }
      else if (ch === "*" && next === "/") { depth--; i += 2; }
      else { if (ch === "\n") out += "\n"; i++; }
    } else if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      i++;
    } else if (ch === '"') {
      inStr = true;
      out += ch;
      i++;
    } else if (ch === "/" && next === "/") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i++;
    } else if (ch === "/" && next === "*") {
      depth = 1;
      i += 2;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}
const strippedOntoSrc = stripOntoComments(ontoSrc);
const nsMatch = strippedOntoSrc.match(/^\s*ontology\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/m);
const NS = OPTS.namespace ?? (nsMatch ? nsMatch[1] : "");
const NS_PREFIX = NS ? `${NS}::` : "";
const reuseLower = OPTS.reuseLower;
let lowerMs = "0.0";
let m;
let preds;
if (reuseLower && fs.existsSync(OUT_FILE)) {
  const existing = fs.readFileSync(OUT_FILE, "utf8");
  const mm = existing.match(/(?:def|static) MODEL_STATIC:[^=]+=\s*match json::decode@\[table::StaticModel\]\(("(?:\\.|[^"\\])*")\)/);
  const pm = existing.match(/(?:def|static) MODEL_PRED_IDS:[^=]+=\s*match json::decode@\[Array\(Int\)\]\(("(?:\\.|[^"\\])*")\)/);
  const sm = existing.match(/(?:def|static) MODEL_PRED_SQLS:[^=]+=\s*match json::decode@\[Array\(String\)\]\(("(?:\\.|[^"\\])*")\)/);
  if (!mm || !pm || !sm) {
    console.error("[compile_model] --reuse-lower failed: could not parse existing generated file");
    process.exit(1);
  }
  m = JSON.parse(JSON.parse(mm[1]));
  const predIds = JSON.parse(JSON.parse(pm[1]));
  const predSqls = JSON.parse(JSON.parse(sm[1]));
  preds = predIds.map((id, idx) => ["", id, predSqls[idx]]);
  console.log(`[compile_model] Reused lowered model: datasets=${m.datasets.length / 8}, fields=${m.fields.length / 6}, relations=${m.relations.length / 7}, enum_maps=${m.enum_maps.length / 4}, predicates=${preds.length}`);
} else {
  const tLower = performance.now();
  console.log(`[compile_model] Lowering ${SOURCE_NAME} (${ontoSrc.length} chars, ns=${NS || "<none>"}) via ${TELORA_BIN}...`);

  const reqPayload = JSON.stringify({
    method: "compile",
    input: {
      source_name: SOURCE_NAME,
      target: "lower_json",
      source: ontoSrc,
    },
  });

  const cliOut = execFileSync(
    TELORA_BIN,
    ["-C", path.join(ROOT, "ontoc"), "run", "@src/cli"],
    { input: reqPayload, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" }
  );
  const cliLines = cliOut.trim().split("\n").filter(Boolean);
  const parsedCli = JSON.parse(cliLines[cliLines.length - 1]);
  const reply = parsedCli.result ?? parsedCli.output ?? parsedCli;
  if (!reply || reply.ok !== true || !reply.lowered) {
    console.error("[compile_model] ontoc CLI failed:", JSON.stringify(parsedCli).slice(0, 1000));
    process.exit(1);
  }

  lowerMs = (performance.now() - tLower).toFixed(1);
  m = reply.lowered.model;
  preds = reply.lowered.predicates;
  console.log(
    `[compile_model] Lowered in ${lowerMs}ms: datasets=${m.datasets.length / 8}, fields=${m.fields.length / 6}, relations=${m.relations.length / 7}, enum_maps=${m.enum_maps.length / 4}, predicates=${preds.length}`
  );
}

// --- 2. Read optional metadata catalogs & domain extra metadata ---
function loadJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

const sourceCatalog = loadJsonIfExists(OPTS.catalog);
const catalogByTable = new Map();
if (sourceCatalog && Array.isArray(sourceCatalog.datasets)) {
  for (const ds of sourceCatalog.datasets) {
    if (ds.table) catalogByTable.set(ds.table, ds);
    if (ds.name && !catalogByTable.has(ds.name)) catalogByTable.set(ds.name, ds);
  }
}
const termMappings = loadJsonIfExists(OPTS.termMappings);
const extraMeta = loadJsonIfExists(OPTS.extraMeta) ?? {};

// --- 3. Parse .onto declarations for publication metadata ---
function stripComment(line) {
  let inStr = false;
  let esc = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === "\\") { esc = true; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === "/" && line[i + 1] === "/") return line.slice(0, i);
  }
  return line;
}

function readBraceBlock(lines, startIdx, raw) {
  let i = startIdx;
  const openIdx = raw.indexOf("{");
  let body = raw.slice(openIdx + 1);
  let depth = 1;
  let inStr = false;
  let esc = false;
  const scan = (text) => {
    for (let k = 0; k < text.length; k++) {
      const ch = text[k];
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch === "\\") { esc = true; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return k;
      }
    }
    return -1;
  };
  const sameEnd = scan(body);
  if (sameEnd >= 0) {
    return { inner: body.slice(0, sameEnd), nextIdx: i + 1 };
  }
  while (depth > 0 && i + 1 < lines.length) {
    i++;
    const cl = stripComment(lines[i]);
    const endPos = scan(cl);
    if (endPos >= 0) {
      body += "\n" + cl.slice(0, endPos);
      break;
    }
    body += "\n" + cl;
  }
  return { inner: body, nextIdx: i + 1 };
}

function parseIcOnto(src) {
  const lines = src.split(/\r?\n/);
  const domains = new Map(); // name -> { name, terms: [{id, label}], codec: { storage: 'String'|'Int', map: Map<id, wires[]> } | null }
  const datasets = new Map(); // SYM -> { sym, id, table, fields: [], grain: [], units: Map }
  const subsets = []; // { sym, id, parentSym, parentId, member, equals, isTrait }
  const traits = new Map(); // name -> { name, fields: [{name, type, nullable}] }
  const impls = []; // { trait, targetSym, targetId, mappings: Map }
  const unionsets = []; // { sym, id, rowType, members: [] }
  const relations = []; // { sym, id, kind, fromSym, toSym, fromRole, toRole, optional, hops }

  let i = 0;
  while (i < lines.length) {
    const raw = stripComment(lines[i]).trim();
    if (!raw) { i++; continue; }

    // domain Name { ... }
    let match = raw.match(/^domain\s+(\w+)\s*\{/);
    if (match) {
      const name = match[1];
      const { inner, nextIdx } = readBraceBlock(lines, i, raw);
      const terms = [];
      for (const tm of inner.matchAll(/term\s+(\w+)(?:\s+of\s+(\w+)::(\w+))?(?:\s+zh="([^"]*)")?\s*;/g)) {
        terms.push({ id: tm[1], label: tm[4] || tm[1] });
      }
      domains.set(name, { name, terms, codec: null });
      i = nextIdx;
      continue;
    }

    // default codec for Name : Text|Integer { ... }
    match = raw.match(/^default\s+codec\s+for\s+(\w+)\s*:\s*(Text|Integer|String|Int)\s*\{/);
    if (match) {
      const name = match[1];
      const storage = match[2] === "Integer" || match[2] === "Int" ? "Int" : "String";
      const { inner, nextIdx } = readBraceBlock(lines, i, raw);
      const map = new Map();
      for (const stmt of inner.split(";")) {
        const cm = stmt.trim().match(/^(\w+)\s*=\s*(.+)$/);
        if (!cm) continue;
        const termId = cm[1];
        const parts = cm[2].split("|").map((p) => p.trim()).filter(Boolean);
        const wires = [];
        for (const p of parts) {
          if (storage === "Int") {
            const n = Number(p);
            if (Number.isSafeInteger(n)) wires.push(n);
          } else {
            const sm = p.match(/^"(.*)"$/);
            wires.push(sm ? sm[1] : p);
          }
        }
        if (wires.length > 0) map.set(termId, wires);
      }
      if (domains.has(name)) {
        domains.get(name).codec = { storage, map };
      }
      i = nextIdx;
      continue;
    }

    // dataset SYM from "TABLE" { ... }
    match = raw.match(/^dataset\s+(\w+)\s+from\s+"([^"]+)"\s*\{/);
    if (match) {
      const sym = match[1];
      const table = match[2];
      const { inner, nextIdx } = readBraceBlock(lines, i, raw);
      const fields = [];
      const grain = [];
      const privates = new Set();
      const policies = new Map();
      const unitMap = new Map();
      for (const stmtRaw of inner.split(";")) {
        const stmt = stmtRaw.trim();
        if (!stmt) continue;
        let fm = stmt.match(/^grain\s*\(([^)]*)\)$/);
        if (fm) {
          for (const g of fm[1].split(",")) {
            const gn = g.trim();
            if (gn) grain.push(gn);
          }
          continue;
        }
        fm = stmt.match(/^private\s+(\w+)$/);
        if (fm) { privates.add(fm[1]); continue; }
        fm = stmt.match(/^policy\s+(\w+)\s*\(([^)]*)\)$/);
        if (fm) {
          policies.set(fm[1], fm[2].split(",").map((x) => x.trim()).filter(Boolean));
          continue;
        }
        fm = stmt.match(/^(\w+)\s*:\s*([A-Za-z_]\w*(?:\([^)]*\))?)(\?)?\s+from\s+"([^"]+)"(.*)$/);
        if (fm) {
          const fname = fm[1];
          let rawType = fm[2];
          let nullable = !!fm[3];
          const optM = rawType.match(/^Option\(([^)]+)\)$/);
          if (optM) { rawType = optM[1].trim(); nullable = true; }
          const col = fm[4];
          const rest = fm[5] || "";
          const usingM = rest.match(/using\s+(\w+)/);
          const unitM = rest.match(/unit\s+(\w+)/);
          if (unitM) unitMap.set(fname, unitM[1]);
          fields.push({
            name: fname,
            type: rawType,
            nullable,
            column: col,
            using: usingM ? usingM[1] : null,
            unit: unitM ? unitM[1] : null,
          });
          continue;
        }
        fm = stmt.match(/^(\w+)\s*:\s*([A-Za-z_]\w*(?:\([^)]*\))?)(\?)?\s+=\s+(.+)$/);
        if (fm) {
          const fname = fm[1];
          let rawType = fm[2];
          let nullable = !!fm[3];
          const optM = rawType.match(/^Option\(([^)]+)\)$/);
          if (optM) { rawType = optM[1].trim(); nullable = true; }
          fields.push({ name: fname, type: rawType, nullable, column: fname, using: null, unit: null, derived: true });
          continue;
        }
      }
      datasets.set(sym, { sym, id: sym.toLowerCase(), table, fields, grain, privates, policies, unitMap });
      i = nextIdx;
      continue;
    }

    // trait Name { ... }
    match = raw.match(/^trait\s+(\w+)\s*\{/);
    if (match) {
      const name = match[1];
      const { inner, nextIdx } = readBraceBlock(lines, i, raw);
      const fields = [];
      for (const stmtRaw of inner.split(";")) {
        const stmt = stmtRaw.trim();
        const fm = stmt.match(/^(\w+)\s*:\s*([A-Za-z_]\w*(?:\([^)]*\))?)(\?)?$/);
        if (!fm) continue;
        let rawType = fm[2];
        let nullable = !!fm[3];
        const optM = rawType.match(/^Option\(([^)]+)\)$/);
        if (optM) { rawType = optM[1].trim(); nullable = true; }
        fields.push({ name: fm[1], type: rawType, nullable });
      }
      traits.set(name, { name, fields });
      i = nextIdx;
      continue;
    }

    // impl Trait for Target { ... }
    match = raw.match(/^impl\s+(\w+)\s+for\s+(\w+)\s*\{/);
    if (match) {
      const trait = match[1];
      const targetSym = match[2];
      const { inner, nextIdx } = readBraceBlock(lines, i, raw);
      const mappings = new Map();
      for (const stmtRaw of inner.split(";")) {
        const mm = stmtRaw.trim().match(/^(\w+)\s*=\s*(.+)$/);
        if (mm) mappings.set(mm[1], mm[2].trim());
      }
      impls.push({ trait, targetSym, targetId: targetSym.toLowerCase(), mappings });
      i = nextIdx;
      continue;
    }

    // unionset SYM [of Trait] { ... }
    match = raw.match(/^unionset\s+(\w+)(?:\s+of\s+(\w+))?\s*\{/);
    if (match) {
      const sym = match[1];
      const rowType = match[2] || null;
      const { inner, nextIdx } = readBraceBlock(lines, i, raw);
      const members = [];
      for (const mm of inner.matchAll(/member\s+(\w+)(?:\s+via\s+\w+)?/g)) {
        members.push(mm[1]);
      }
      unionsets.push({ sym, id: sym.toLowerCase(), rowType, members });
      i = nextIdx;
      continue;
    }

    // subset SYM of PARENT where ...;
    match = raw.match(/^subset\s+(\w+)\s+of\s+(\w+)\s+where\s+(.+)$/);
    if (match) {
      let full = raw;
      while (!full.includes(";") && i + 1 < lines.length) {
        i++;
        full += " " + stripComment(lines[i]).trim();
      }
      const sm = full.match(/^subset\s+(\w+)\s+of\s+(\w+)\s+where\s+([^;{]+)/);
      if (sm) {
        const sym = sm[1];
        const parentSym = sm[2];
        const cond = sm[3].trim();
        const implM = cond.match(/^implements\((\w+)\)$/);
        const eqM = cond.match(/^(\w+)\s*==\s*(\w+)$/);
        if (implM) {
          subsets.push({ sym, id: sym.toLowerCase(), parentSym, parentId: parentSym.toLowerCase(), isTrait: true, trait: implM[1] });
        } else if (eqM) {
          subsets.push({ sym, id: sym.toLowerCase(), parentSym, parentId: parentSym.toLowerCase(), isTrait: false, member: eqM[1], value: eqM[2] });
        }
      }
      i++;
      continue;
    }

    // relation SYM: ... roles(a, b);
    match = raw.match(/^relation\s+(\w+)\s*:\s*(.*)$/);
    if (match) {
      let full = raw;
      while (!full.includes(";") && i + 1 < lines.length) {
        i++;
        full += " " + stripComment(lines[i]).trim();
      }
      full = full.slice(0, full.indexOf(";")).trim();
      const rm = full.match(/^relation\s+(\w+)\s*:\s*(.+)$/);
      if (rm) {
        const sym = rm[1];
        const body = rm[2].trim();
        const rolesM = body.match(/roles\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*$/);
        const fromRole = rolesM && rolesM[1] !== "none" ? rolesM[1] : null;
        const toRole = rolesM && rolesM[2] !== "none" ? rolesM[2] : null;
        const optional = /\boptional\b/.test(body);
        const viaM = body.match(/^via\s+(\w+)\s*->\s*(\w+)\s*\((.+)\)\s*(?:roles|$)/);
        if (viaM) {
          const branches = [];
          const bodyPaths = body.slice(body.indexOf("->") + 2, rolesM ? rolesM.index : body.length).trim();
          const withoutTarget = bodyPaths.replace(/^\w+\s*/, "").trim();
          for (const bm of withoutTarget.matchAll(/\(([^()]+)\)/g)) {
            const hops = bm[1].split(",").map((h) => h.trim()).filter(Boolean);
            branches.push(hops);
          }
          relations.push({ sym, id: sym.toLowerCase(), kind: "via", fromSym: viaM[1], toSym: viaM[2], fromRole, toRole, optional, branches });
        } else {
          const firstArm = body.split("|")[0];
          const dm = firstArm.match(/^(\w+)\.(?:\([^)]*\)|\w+)\s*->\s*(\w+)\.(?:\([^)]*\)|\w+)/);
          if (dm) {
            relations.push({ sym, id: sym.toLowerCase(), kind: body.includes("|") ? "disj" : "direct", fromSym: dm[1], toSym: dm[2], fromRole, toRole, optional, branches: [] });
          }
        }
      }
      i++;
      continue;
    }

    i++;
  }

  return { domains, datasets, subsets, traits, impls, unionsets, relations };
}

const ic = parseIcOnto(strippedOntoSrc);
console.log(
  `[compile_model] Parsed ${SOURCE_NAME}: domains=${ic.domains.size}, datasets=${ic.datasets.size}, subsets=${ic.subsets.length}, traits=${ic.traits.size}, impls=${ic.impls.length}, unionsets=${ic.unionsets.length}, relations=${ic.relations.length}`
);

// --- 4. Build quantity_units (matching shared-types.ts & legacy ontology/src/quantity.telora) ---
const ratioLikeOps = ["Compare", "Mean", "Min", "Max", "Round", "Difference", "Ratio", "GrowthRate"];
const linearOps = [...ratioLikeOps, "Sum", "Add", "Subtract"];
const levelOps = ["Compare", "Mean", "Min", "Max", "Round", "Difference"];
const quantityUnits = [
  { name: "Percent", base: "Float", quantity: "ratio", scale: 0.01, suffix: "%", multiplier: 1, operations: ratioLikeOps },
  { name: "Ratio", base: "Float", quantity: "ratio", scale: 1, suffix: "%", multiplier: 100, operations: ratioLikeOps },
  { name: "Count", base: "Int", quantity: "count", scale: 1, suffix: null, multiplier: null, operations: linearOps },
  { name: "Bytes", base: "Float", quantity: "data_size", scale: 1, suffix: "byte", multiplier: 1, operations: linearOps },
  { name: "KB", base: "Float", quantity: "data_size", scale: 1e3, suffix: "KB", multiplier: 1, operations: linearOps },
  { name: "MB", base: "Float", quantity: "data_size", scale: 1e6, suffix: "MB", multiplier: 1, operations: linearOps },
  { name: "GB", base: "Float", quantity: "data_size", scale: 1e9, suffix: "GB", multiplier: 1, operations: linearOps },
  { name: "TB", base: "Float", quantity: "data_size", scale: 1e12, suffix: "TB", multiplier: 1, operations: linearOps },
  { name: "KiB", base: "Float", quantity: "data_size", scale: 1024, suffix: "KiB", multiplier: 1, operations: linearOps },
  { name: "MiB", base: "Float", quantity: "data_size", scale: 1048576, suffix: "MiB", multiplier: 1, operations: linearOps },
  { name: "GiB", base: "Float", quantity: "data_size", scale: 1073741824, suffix: "GiB", multiplier: 1, operations: linearOps },
  { name: "TiB", base: "Float", quantity: "data_size", scale: 1099511627776, suffix: "TiB", multiplier: 1, operations: linearOps },
  { name: "BitsPerSecond", base: "Float", quantity: "data_rate", scale: 1, suffix: "bit/s", multiplier: 1, operations: linearOps },
  { name: "KilobitsPerSecond", base: "Float", quantity: "data_rate", scale: 1e3, suffix: "kbit/s", multiplier: 1, operations: linearOps },
  { name: "MegabitsPerSecond", base: "Float", quantity: "data_rate", scale: 1e6, suffix: "Mbit/s", multiplier: 1, operations: linearOps },
  { name: "GigabitsPerSecond", base: "Float", quantity: "data_rate", scale: 1e9, suffix: "Gbit/s", multiplier: 1, operations: linearOps },
  { name: "BytesPerSecond", base: "Float", quantity: "data_rate", scale: 8, suffix: "byte/s", multiplier: 1, operations: linearOps },
  { name: "KilobytesPerSecond", base: "Float", quantity: "data_rate", scale: 8e3, suffix: "KB/s", multiplier: 1, operations: linearOps },
  { name: "MegabytesPerSecond", base: "Float", quantity: "data_rate", scale: 8e6, suffix: "MB/s", multiplier: 1, operations: linearOps },
  { name: "GigabytesPerSecond", base: "Float", quantity: "data_rate", scale: 8e9, suffix: "GB/s", multiplier: 1, operations: linearOps },
  { name: "PacketsPerSecond", base: "Float", quantity: "packet_rate", scale: 1, suffix: "packets/s", multiplier: 1, operations: ratioLikeOps },
  { name: "Milliseconds", base: "Float", quantity: "time", scale: 0.001, suffix: "ms", multiplier: 1, operations: linearOps },
  { name: "Seconds", base: "Float", quantity: "time", scale: 1, suffix: "s", multiplier: 1, operations: linearOps },
  { name: "Minutes", base: "Float", quantity: "time", scale: 60, suffix: "min", multiplier: 1, operations: linearOps },
  { name: "Hours", base: "Float", quantity: "time", scale: 3600, suffix: "h", multiplier: 1, operations: linearOps },
  { name: "Days", base: "Float", quantity: "time", scale: 86400, suffix: "day", multiplier: 1, operations: linearOps },
  { name: "Dbm", base: "Float", quantity: "power_level", scale: 1, suffix: "dBm", multiplier: 1, operations: levelOps },
  { name: "DegreesCelsius", base: "Float", quantity: "temperature", scale: 1, suffix: "°C", multiplier: 1, operations: levelOps },
  { name: "Watts", base: "Float", quantity: "power", scale: 1, suffix: "W", multiplier: 1, operations: linearOps },
];
const sharedQuantNames = new Set(quantityUnits.map((q) => q.name));
const primaryTypeSet = new Set(["String", "Int", "Float", "Bool"]);
const instantTypeSet = new Set(["EpochMillis", "DateTimeUtc", "DateTimeTz", "Instant"]);

function mapOntoType(rawType, using) {
  if (rawType === "Text" || rawType === "String") return { logical: "String", storage: "String" };
  if (rawType === "Integer" || rawType === "Int") return { logical: "Int", storage: "Int" };
  if (rawType === "Float" || rawType === "Double" || rawType === "Number") return { logical: "Float", storage: "Float" };
  if (rawType === "Bool" || rawType === "Boolean") return { logical: "Bool", storage: "Bool" };
  if (rawType === "Instant" || rawType === "DateTimeUtc" || rawType === "EpochMillis" || rawType === "DateTimeTz") {
    const storage = using === "EpochMillis" ? "EpochMillis" : "DateTimeUtc";
    return { logical: storage, storage };
  }
  if (rawType === "LocalDate") return { logical: "LocalDate", storage: "LocalDate" };
  if (rawType === "TimeZone") return { logical: "TimeZone", storage: "TimeZone" };
  if (ic.domains.has(rawType)) {
    const dom = ic.domains.get(rawType);
    const storage = dom.codec ? dom.codec.storage : "String";
    return { logical: rawType, storage };
  }
  if (sharedQuantNames.has(rawType)) {
    return { logical: rawType, storage: rawType === "Count" ? "Int" : "Float" };
  }
  return { logical: "String", storage: "String" };
}

function mapUnitName(rawUnit) {
  if (!rawUnit) return null;
  const lower = rawUnit.toLowerCase();
  const table = {
    percent: "Percent",
    ratio: "Ratio",
    count: "Count",
    bytes: "Bytes",
    byte: "Bytes",
    kb: "KB",
    mb: "MB",
    gb: "GB",
    tb: "TB",
    kib: "KiB",
    mib: "MiB",
    gib: "GiB",
    tib: "TiB",
    bps: "BitsPerSecond",
    kbps: "KilobitsPerSecond",
    mbps: "MegabitsPerSecond",
    gbps: "GigabitsPerSecond",
    ms: "Milliseconds",
    milliseconds: "Milliseconds",
    s: "Seconds",
    sec: "Seconds",
    seconds: "Seconds",
    min: "Minutes",
    minutes: "Minutes",
    h: "Hours",
    hours: "Hours",
    days: "Days",
    dbm: "Dbm",
    c: "DegreesCelsius",
    celsius: "DegreesCelsius",
    watts: "Watts",
    w: "Watts",
  };
  return table[lower] || (sharedQuantNames.has(rawUnit) ? rawUnit : null);
}

// --- 5. Build codec_descriptors, contract datasets, types ---
const codecList = [];
const codecTypeEntries = [];
const registeredCodecKeys = new Set();
const publishedTypes = [];
const publishedTypeKeys = new Set();

function shortVariantName(domainName, termId) {
  if (
    termId.startsWith(domainName) &&
    termId.length > domainName.length &&
    /^[A-Z]/.test(termId.slice(domainName.length))
  ) {
    return termId.slice(domainName.length);
  }
  return termId;
}

function ensureCodec(logical, storage) {
  const key = `${logical}@${storage}`;
  if (primaryTypeSet.has(logical) || instantTypeSet.has(logical) || sharedQuantNames.has(logical) || logical === "LocalDate" || logical === "TimeZone") {
    return;
  }
  if (registeredCodecKeys.has(key)) return;
  registeredCodecKeys.add(key);

  if (ic.domains.has(logical)) {
    const dom = ic.domains.get(logical);
    const cases = [];
    const variantLabels = [];
    const tags = [];
    const order = [];
    const usedWires = new Set();
    let idx = 0;
    for (const term of dom.terms) {
      const wires = dom.codec && dom.codec.map.has(term.id)
        ? dom.codec.map.get(term.id)
        : [storage === "Int" ? idx : term.id];
      const wire = wires[0];
      const wireKey = `${typeof wire}:${wire}`;
      if (usedWires.has(wireKey)) {
        // Keep case list bijective per codec-descriptors.ts makeCodec
        continue;
      }
      usedWires.add(wireKey);
      const shortId = shortVariantName(dom.name, term.id);
      cases.push({ name: shortId, wire });
      variantLabels.push([shortId, [term.label]]);
      tags.push([shortId, idx]);
      order.push(shortId);
      idx++;
    }
    if (cases.length === 0) {
      codecList.push({ kind: "scalar", primary: storage === "Int" ? "Int" : "String", ranges: [], operations: null });
    } else {
      codecList.push({ kind: "enum", storage: storage === "Int" ? "Int" : "String", cases, variant_labels: variantLabels, tags, order });
    }
  } else {
    codecList.push({ kind: "scalar", primary: storage === "Int" ? "Int" : "String", ranges: [], operations: null });
  }
  const codecIdx = codecList.length - 1;
  codecTypeEntries.push({ key, codec: codecIdx, presentation: 0, semantic: 0 });
}

function registerPublishedType(logical, storage) {
  const name = `${NS_PREFIX}${logical}`;
  if (publishedTypeKeys.has(name)) return;
  publishedTypeKeys.add(name);
  ensureCodec(logical, storage);
  publishedTypes.push({ name, logical, storage, preferred: true });
}

function toPascalCase(id) {
  return String(id)
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");
}

// Register all domains up front
for (const dom of ic.domains.values()) {
  const storage = dom.codec ? dom.codec.storage : "String";
  registerPublishedType(dom.name, storage);
}

// Register nominal entity identity types (*ById) for single-grain concrete datasets
const nominalIdTypes = [];
for (const ds of ic.datasets.values()) {
  if (ds.grain.length !== 1) continue;
  const gname = ds.grain[0];
  const gf = ds.fields.find((f) => f.name === gname);
  const storage = gf && (gf.type === "Integer" || gf.type === "Int") ? "Int" : "String";
  const logical = `${toPascalCase(ds.id)}ById`;
  registerPublishedType(logical, storage);
  nominalIdTypes.push({ logical, storage });
}
// Also register trait *_id primary identity types (e.g., AbstractDevice.device_id -> DeviceById)
for (const tr of ic.traits.values()) {
  for (const tf of tr.fields) {
    if (!tf.name.endsWith("_id") || tf.nullable) continue;
    const base = tf.name.slice(0, -3);
    if (!base) continue;
    const storage = tf.type === "Integer" || tf.type === "Int" ? "Int" : "String";
    const logical = `${toPascalCase(base)}ById`;
    if (!publishedTypeKeys.has(`${NS_PREFIX}${logical}`)) {
      registerPublishedType(logical, storage);
      nominalIdTypes.push({ logical, storage });
    }
  }
}

const contractDatasets = [];
const concreteDatasetIds = new Set();
const knowledgeDatasets = [];
const preparedEntities = [];

function buildDatasetMembers(ds) {
  const members = [];
  const kFields = [];
  const kDims = [];
  const kMeasures = [];
  const catTable = catalogByTable.get(ds.table);
  const catColMap = new Map();
  if (catTable && Array.isArray(catTable.fields)) {
    for (const f of catTable.fields) {
      if (f.name) catColMap.set(f.name, f);
    }
  }
  const fieldNotes = [];
  for (const f of ds.fields) {
    if (ds.privates.has(f.name)) continue;
    const { logical, storage } = mapOntoType(f.type, f.using);
    if (!primaryTypeSet.has(logical) && !instantTypeSet.has(logical) && !sharedQuantNames.has(logical) && logical !== "LocalDate" && logical !== "TimeZone") {
      ensureCodec(logical, storage);
    }
    const unitName = mapUnitName(f.unit);
    const isMeasure = !!unitName || (storage === "Float" && /usage|rate|ratio|speed|power|temp|percent|count|bytes|latency|util/i.test(f.name));
    const measure = unitName ? { metric: f.name, quant: unitName, calculations: null } : null;
    const caps = ds.policies.get(f.name) || [];
    const filterable = caps.length === 0 || caps.some((c) => c.startsWith("filter"));
    const groupable = caps.length === 0 || caps.includes("group");
    const orderable = caps.length === 0 || caps.includes("sort");

    const filters = [];
    if (filterable) {
      filters.push("Eq", "Ne");
      if (storage === "String" && logical === "String") filters.push("Contains", "StartsWith", "EndsWith");
      if (storage === "Int" || storage === "Float" || instantTypeSet.has(logical)) filters.push("Lt", "Lte", "Gt", "Gte");
      if (f.nullable) filters.push("IsNull", "NotNull");
    }

    members.push({
      id: f.name,
      symbol: f.name,
      kind: isMeasure ? "measure" : "dimension",
      logical,
      storage,
      nullable: f.nullable,
      projectable: true,
      groupable,
      orderable,
      filters,
      ...(measure ? { measure } : {}),
    });

    const catCol = catColMap.get(f.column);
    const cnLabel = catCol?.businessName_cn || catCol?.businessName || "";
    const cnDoc = catCol?.description_cn || catCol?.description || "";
    const mappedMeasure = termMappings?.measures?.[`${ds.table}.${f.column}`];
    const finalLabel = mappedMeasure?.published_cn || cnLabel || "";
    const aliases = [];
    const descriptions = [];
    if (finalLabel) {
      aliases.push({ id: f.name, kind: isMeasure ? "Measure" : "Dimension", label: finalLabel });
      if (cnDoc) descriptions.push({ id: f.name, kind: isMeasure ? "Measure" : "Dimension", label: finalLabel, summary: cnDoc });
    }
    if (aliases.length > 0 || descriptions.length > 0) {
      fieldNotes.push({ name: f.name, aliases, localized_texts: [], descriptions });
    }

    const timeRole = instantTypeSet.has(logical)
      ? { encoding: storage === "EpochMillis" ? "EpochMillis" : "DateTimeUtc", semantics: "EventTime" }
      : null;

    const kDeclaredType = ic.domains.has(logical) ? `${NS_PREFIX}${logical}` : logical;
    kFields.push({
      name: f.name,
      column: f.column,
      nullable: f.nullable,
      declared_type: kDeclaredType,
      ...(timeRole ? { time: timeRole } : {}),
    });

    kDims.push({
      id: f.name,
      field_name: f.name,
      computed: !!f.derived,
      nullable: f.nullable,
      projectable: true,
      filterable,
      groupable,
      ops: filters,
      canonical_order: [],
      ty: kDeclaredType,
    });

    if (isMeasure) {
      kMeasures.push({
        id: f.name,
        field_name: f.name,
        aggregate: "Avg",
        distinct: false,
      });
    }
  }
  return { members, kFields, kDims, kMeasures, fieldNotes, catTable };
}

const knowledgeEntities = [];
for (const ds of ic.datasets.values()) {
  concreteDatasetIds.add(ds.id);
  const { members, kFields, kDims, kMeasures, fieldNotes, catTable } = buildDatasetMembers(ds);
  const grainKeys = ds.grain.length > 0 ? ds.grain : (members[0] ? [members[0].id] : []);
  const subjectField = grainKeys.find((g) => kFields.some((f) => f.name === g)) || kFields[0]?.name || null;
  const entityId = ds.sym;
  if (subjectField) {
    knowledgeEntities.push({ entity: entityId, name: `${entityId}Id`, representation: "String" });
  }
  contractDatasets.push({
    id: ds.id,
    symbol: `${NS_PREFIX}${ds.sym}`,
    row_type: null,
    identity_keys: grainKeys,
    grain_keys: grainKeys,
    identity_attributes: [],
    identity_targets: [],
    identity_lifts: [],
    dimensions: [],
    members,
  });
  preparedEntities.push({
    id: ds.id,
    table: ds.table,
    grain: grainKeys,
    fields: kFields,
    dimensions: kDims,
    measures: kMeasures,
  });
  const label = catTable?.label_zh || catTable?.label || ds.sym;
  const summary = catTable?.description_zh || catTable?.description || "";
  knowledgeDatasets.push({
    id: ds.id,
    description: { label, summary },
    subjects: subjectField ? [{ entity: entityId, field: subjectField }] : [],
    fields: fieldNotes,
    relation_sources: [],
  });
}

// Concrete single-field equality virtual subdatasets
const virtualSubdatasets = [];
const subsetIdSet = new Set();
for (const sub of ic.subsets) {
  if (sub.isTrait) continue;
  if (!concreteDatasetIds.has(sub.parentId)) continue;
  const parentDs = ic.datasets.get(sub.parentSym);
  const memberField = parentDs?.fields.find((f) => f.name === sub.member);
  if (!memberField) continue;
  let equalsStr = null;
  if (sub.value === "true" || sub.value === "false") {
    equalsStr = sub.value;
  } else if (ic.domains.has(memberField.type)) {
    equalsStr = `${NS_PREFIX}${memberField.type}::${sub.value}`;
  } else {
    // Skip non-enum equality predicates that fail readSubsets regex
    continue;
  }
  virtualSubdatasets.push({
    dataset: sub.id,
    parent: sub.parentId,
    predicate: { member: sub.member, equals: equalsStr },
  });
  subsetIdSet.add(sub.id);
  concreteDatasetIds.add(sub.id);

  // Publish subset as a contract dataset inheriting parent members
  const parentContract = contractDatasets.find((d) => d.id === sub.parentId);
  const parentPrepared = preparedEntities.find((p) => p.id === sub.parentId);
  const parentKnowledge = knowledgeDatasets.find((k) => k.id === sub.parentId);
  if (parentContract && parentPrepared && parentKnowledge) {
    contractDatasets.push({
      ...parentContract,
      id: sub.id,
      symbol: `${NS_PREFIX}${sub.sym}`,
    });
    preparedEntities.push({
      ...parentPrepared,
      id: sub.id,
    });
    knowledgeDatasets.push({
      ...parentKnowledge,
      id: sub.id,
      description: { label: sub.sym, summary: `Subset of ${parentDs.sym} where ${sub.member} == ${sub.value}` },
    });
  }
}

// --- 6. Build relations, nav_edges, relation_paths ---
const contractRelations = [];
const preparedRelations = [];
const navEdges = [];
const relationBySym = new Map();

for (const rel of ic.relations) {
  if (rel.kind === "via") continue;
  const fromId = rel.fromSym.toLowerCase();
  const toId = rel.toSym.toLowerCase();
  if (!concreteDatasetIds.has(fromId) || !concreteDatasetIds.has(toId)) continue;
  const fullSym = `${NS_PREFIX}relations::${rel.sym}`;
  const toCard = rel.optional ? "Optional" : "One";
  const fromCard = "Many0";
  const entry = {
    id: fullSym,
    symbol: fullSym,
    from: fromId,
    to: toId,
    fromCardinality: fromCard,
    toCardinality: toCard,
    ...(rel.fromRole ? { from_role: rel.fromRole } : {}),
    ...(rel.toRole ? { to_role: rel.toRole } : {}),
  };
  contractRelations.push(entry);
  relationBySym.set(rel.sym, entry);
  preparedRelations.push({
    id: fullSym,
    symbol: fullSym,
    label: rel.sym,
    summary: `${rel.fromSym} -> ${rel.toSym}`,
    from_dataset: fromId,
    to_dataset: toId,
    from_cardinality: fromCard,
    to_cardinality: toCard,
    ...(rel.fromRole ? { nav_from_role: rel.fromRole } : {}),
    ...(rel.toRole ? { nav_to_role: rel.toRole } : {}),
  });
  if (rel.fromRole) {
    navEdges.push({ anchor: fromId, peer: toId, role: rel.fromRole, symbol: fullSym, forward: true });
  }
  if (rel.toRole) {
    navEdges.push({ anchor: toId, peer: fromId, role: rel.toRole, symbol: fullSym, forward: false });
  }
}

// Relation paths: only 2-hop forward chains with valid concrete endpoints
const relationPaths = [];
for (const rel of ic.relations) {
  if (rel.kind !== "via") continue;
  const fromId = rel.fromSym.toLowerCase();
  const toId = rel.toSym.toLowerCase();
  if (!concreteDatasetIds.has(fromId) || !concreteDatasetIds.has(toId)) continue;
  const validPaths = [];
  for (const hops of rel.branches) {
    if (hops.length !== 2) continue;
    if (hops[0].startsWith("reverse ") || hops[1].startsWith("reverse ")) continue;
    const h0 = hops[0].split(/\s+/)[0];
    const h1 = hops[1].split(/\s+/)[0];
    const r0 = relationBySym.get(h0);
    const r1 = relationBySym.get(h1);
    if (!r0 || !r1) continue;
    if (r0.from !== fromId || r1.to !== toId || r0.to !== r1.from) continue;
    validPaths.push([r0.symbol, r1.symbol]);
  }
  if (validPaths.length === 0) continue;
  const fullSym = `${NS_PREFIX}relations::${rel.sym}`;
  relationPaths.push({
    symbol: fullSym,
    from: fromId,
    to: toId,
    ...(rel.fromRole ? { from_role: rel.fromRole } : {}),
    ...(rel.toRole ? { to_role: rel.toRole } : {}),
    description: `${rel.fromSym} -> ${rel.toSym}`,
    paths: validPaths,
  });
  if (rel.fromRole) {
    navEdges.push({ anchor: fromId, peer: toId, role: rel.fromRole, symbol: fullSym, forward: true });
  }
  if (rel.toRole) {
    navEdges.push({ anchor: toId, peer: fromId, role: rel.toRole, symbol: fullSym, forward: false });
  }
}

// --- 7. Build abstract_dataset_unions (with traitCoverage) & cast_targets ---
const abstractDatasetUnions = [];
const castTargets = [];
const implsByTraitAndTarget = new Map();
for (const impl of ic.impls) {
  implsByTraitAndTarget.set(`${impl.trait}:${impl.targetSym}`, impl);
}

for (const u of ic.unionsets) {
  const memberIds = u.members.map((sym) => sym.toLowerCase()).filter((id) => concreteDatasetIds.has(id));
  if (memberIds.length === 0) continue;
  const trait = u.rowType ? ic.traits.get(u.rowType) : null;
  const rowType = u.rowType ? `${NS_PREFIX}${u.rowType}` : undefined;
  const members = memberIds.map((id) => {
    const dsSym = id.toUpperCase();
    const impl = u.rowType ? implsByTraitAndTarget.get(`${u.rowType}:${dsSym}`) : null;
    const fields = [];
    if (trait && impl) {
      for (const tf of trait.fields) {
        const rhs = impl.mappings.get(tf.name);
        if (!rhs || rhs === "none") {
          fields.push([tf.name, ""]);
        } else {
          const fname = rhs.split(/\s+/)[0];
          const dsObj = ic.datasets.get(dsSym);
          const hasField = dsObj && dsObj.fields.some((f) => f.name === fname);
          fields.push([tf.name, hasField ? fname : ""]);
        }
      }
    }
    return { dataset: id, fields };
  });

  // Compute traitCoverage from concrete members implementing secondary traits
  const traitCoverage = [];
  if (u.rowType) {
    for (const [tName] of ic.traits) {
      if (tName === u.rowType) continue;
      const providers = memberIds.filter((id) => implsByTraitAndTarget.has(`${tName}:${id.toUpperCase()}`));
      if (providers.length > 0) {
        traitCoverage.push({
          symbol: `${NS_PREFIX}${tName}`,
          member: tName.toLowerCase(),
          datasets: providers,
        });
      }
    }
  }

  abstractDatasetUnions.push({
    id: u.id,
    all: `${NS_PREFIX}${u.sym}`,
    ...(rowType ? { rowType } : {}),
    names: [u.sym],
    datasets: memberIds,
    ...(rowType ? { members } : {}),
    ...(traitCoverage.length > 0 ? { traitCoverage } : {}),
  });

  if (trait && rowType) {
    for (const id of memberIds) {
      const dsSym = id.toUpperCase();
      castTargets.push({
        target: rowType,
        source: `${NS_PREFIX}${dsSym}`,
        dimensions: trait.fields.map((tf) => ({
          name: tf.name,
          type_name: tf.nullable ? `Option(${tf.type === "Text" ? "String" : tf.type})` : (tf.type === "Text" ? "String" : tf.type),
        })),
        measures: [],
      });
    }
  }
}

// --- 8. Optional domain-supplied polymorphic references (via --extra-meta) ---
const polymorphicReferences = Array.isArray(extraMeta.polymorphic_references)
  ? extraMeta.polymorphic_references
  : [];

// --- 9. Assemble contract & knowledge payloads ---
const contractBody = {
  abi_version: "dari-model/v5",
  supports_literal_false: true,
  resolves_navigation: true,
  query_program_version: 1,
  default_max_rows: 400,
  quantity_units: quantityUnits,
  datasets: contractDatasets,
  relations: contractRelations,
  types: publishedTypes,
  codec_descriptors: {
    meanResults: [],
    codecs: codecList,
    presentations: [null],
    semantics: [{}],
    types: codecTypeEntries,
    mappingDefinitions: [],
    mappings: [],
  },
  virtual_subdatasets: virtualSubdatasets,
  abstract_dataset_unions: abstractDatasetUnions.map(({ traitCoverage: _, ...rest }) => rest),
  relation_paths: relationPaths,
};
const contractId = createHash("sha256").update(JSON.stringify(contractBody)).digest("hex");
const contractPayload = {
  contract_id: contractId,
  cast_targets: castTargets,
  ...contractBody,
};

const knowledgeEnums = [];
for (const dom of ic.domains.values()) {
  const storage = dom.codec ? dom.codec.storage : "String";
  const members = [];
  let idx = 0;
  for (const term of dom.terms) {
    const wires = dom.codec && dom.codec.map.has(term.id)
      ? dom.codec.map.get(term.id)
      : [storage === "Int" ? idx : term.id];
    const wire = wires[0];
    const shortId = shortVariantName(dom.name, term.id);
    members.push({
      id: shortId,
      label: term.label,
      doc: term.label !== term.id ? term.label : "",
      ...(storage === "Int" ? { itag: Number(wire), wire: String(wire) } : { wire: String(wire) }),
      has_payload: false,
    });
    idx++;
  }
  knowledgeEnums.push({ name: `${NS_PREFIX}${dom.name}`, order_by_itag: false, members });
}

const knowledgeEnvelope = {
  knowledge: {
    knowledge_contract: "ontology-knowledge-data-v1",
    data: {
      revision: `onto-${NS || "model"}-${contractId.slice(0, 12)}`,
      entities: knowledgeEntities,
      enums: knowledgeEnums,
      quantities: quantityUnits.map((q) => ({ name: q.name, kind: "Newtype", unit: q.quantity, calculations: q.operations })),
      datasets: knowledgeDatasets,
      catalog: contractDatasets,
      prepared_entities: preparedEntities,
      prepared_relations: preparedRelations,
      subsets: virtualSubdatasets,
    },
  },
  polymorphic_references: polymorphicReferences,
  abstract_dataset_unions: abstractDatasetUnions,
  virtual_subdatasets: virtualSubdatasets,
  relation_paths: relationPaths,
};

console.log(
  `[compile_model] Contract id=${contractId.slice(0, 12)} datasets=${contractDatasets.length} relations=${contractRelations.length} types=${publishedTypes.length} codecs=${codecList.length} unions=${abstractDatasetUnions.length} subsets=${virtualSubdatasets.length} rel_paths=${relationPaths.length} nav_edges=${navEdges.length}`
);

// --- 10. Build type_symbols & scalar_types for DARI frontend typechecker ---
const publishedTypeSymbolsTuples = [];
const seenTypeSymNames = new Set();
const addTypeSym = (name, preferred, logical, storage) => {
  if (seenTypeSymNames.has(name)) return;
  seenTypeSymNames.add(name);
  const st = ["String", "Int", "Float", "Bool", "DateTimeUtc", "EpochMillis", "DateTime"].includes(storage)
    ? storage
    : "String";
  publishedTypeSymbolsTuples.push([name, Boolean(preferred), logical, st]);
};

// All published domain types (ns::Domain preferred, bare Domain fallback)
for (const pt of publishedTypes) {
  addTypeSym(pt.name, pt.preferred, pt.logical, pt.storage);
  if (NS_PREFIX && pt.name.startsWith(NS_PREFIX)) {
    addTypeSym(pt.name.slice(NS_PREFIX.length), false, pt.logical, pt.storage);
  }
}
// Builtin scalars
for (const [nm, lg, st] of [
  ["Int", "Int", "Int"],
  ["Float", "Float", "Float"],
  ["String", "String", "String"],
  ["Bool", "Bool", "Bool"],
  ["DateTimeUtc", "DateTimeUtc", "DateTimeUtc"],
  ["EpochMillis", "EpochMillis", "EpochMillis"],
  ["DateTime", "DateTime", "DateTime"],
  ["Duration", "Duration", "Int"],
  ["TimeZone", "TimeZone", "String"],
  ["IpV4", "IpV4", "String"],
  ["Ratio", "Ratio", "Float"],
  ["Percent", "Percent", "Float"],
]) {
  addTypeSym(nm, true, lg, st);
}
for (const q of quantityUnits) {
  addTypeSym(q.name, true, q.name, q.base);
}

const scalarTypeTuples = [];
const seenScalarKeys = new Set();
const addScalarType = (logical, storage, ordered, equalityInjective, isIpv4, variants) => {
  const st = ["String", "Int", "Float", "Bool", "DateTimeUtc", "EpochMillis", "DateTime"].includes(storage)
    ? storage
    : "String";
  const key = `${logical}@${st}`;
  if (seenScalarKeys.has(key)) return;
  seenScalarKeys.add(key);
  scalarTypeTuples.push([logical, st, Boolean(ordered), Boolean(equalityInjective), Boolean(isIpv4), variants]);
};

for (const dom of ic.domains.values()) {
  const storage = dom.codec ? dom.codec.storage : "String";
  const variants = [];
  let idx = 0;
  for (const term of dom.terms) {
    const wires = dom.codec && dom.codec.map.has(term.id)
      ? dom.codec.map.get(term.id)
      : [storage === "Int" ? idx : term.id];
    const wire = wires[0];
    variants.push([shortVariantName(dom.name, term.id), String(wire)]);
    idx++;
  }
  addScalarType(dom.name, storage, false, true, false, variants);
}
for (const [lg, st, ord, eqi, ipv4] of [
  ["Int", "Int", true, true, false],
  ["Float", "Float", true, true, false],
  ["String", "String", true, true, false],
  ["Bool", "Bool", true, true, false],
  ["DateTimeUtc", "DateTimeUtc", true, true, false],
  ["EpochMillis", "EpochMillis", true, true, false],
  ["DateTime", "DateTime", true, true, false],
  ["Duration", "Int", true, true, false],
  ["TimeZone", "String", false, true, false],
  ["IpV4", "String", true, true, true],
  ["Ratio", "Float", true, true, false],
  ["Percent", "Float", true, true, false],
]) {
  addScalarType(lg, st, ord, eqi, ipv4, []);
}
for (const nid of nominalIdTypes) {
  addScalarType(nid.logical, nid.storage, true, true, false, []);
}
for (const q of quantityUnits) {
  addScalarType(q.name, q.base, true, true, false, []);
}

const typeSymbolsJson = JSON.stringify(publishedTypeSymbolsTuples);
const scalarTypesJson = JSON.stringify(scalarTypeTuples);

// --- 11. Serialize generated Telora module ---
const modelJson = JSON.stringify({
  strings: m.strings ?? [],
  datasets: m.datasets ?? [],
  ds_pred_cb: m.ds_pred_cb ?? [],
  dataset_keys: m.dataset_keys ?? [],
  fields: m.fields ?? [],
  traits: m.traits ?? [],
  trait_field_names: m.trait_field_names ?? [],
  trait_impls: m.trait_impls ?? [],
  trait_field_map: m.trait_field_map ?? [],
  unionset_arms: m.unionset_arms ?? [],
  relations: m.relations ?? [],
  rel_join_pairs: m.rel_join_pairs ?? [],
  fds: m.fds ?? [],
  fd_fields: m.fd_fields ?? [],
  enum_maps: m.enum_maps ?? [],
  enum_entries: m.enum_entries ?? [],
  field_caps: m.field_caps ?? [],
  field_stats: m.field_stats ?? [],
  field_enum_map: m.field_enum_map ?? [],
  field_injective: m.field_injective ?? [],
  field_unit: m.field_unit ?? [],
  field_additive_axis: m.field_additive_axis ?? [],
  ds_obs_unique: m.ds_obs_unique ?? [],
  field_cmp: m.field_cmp ?? [],
  field_sem_id: m.field_sem_id ?? [],
  field_origin_review: m.field_origin_review ?? [],
  enum_orders: m.enum_orders ?? [],
  enum_order_levels: m.enum_order_levels ?? [],
  enum_order_terms: m.enum_order_terms ?? [],
  field_private: m.field_private ?? [],
  field_ref_only: m.field_ref_only ?? [],
  ds_ref_only_key: m.ds_ref_only_key ?? [],
  field_time_enc: m.field_time_enc ?? [],
  rel_pred_cb: m.rel_pred_cb ?? [],
  rel_priority_specs: m.rel_priority_specs ?? [],
  rel_disj_specs: m.rel_disj_specs ?? [],
  rel_disj_branches: m.rel_disj_branches ?? [],
  rel_roles: m.rel_roles ?? [],
  enum_map_domains: m.enum_map_domains ?? [],
  rel_priority_scopes: m.rel_priority_scopes ?? [],
  enum_map_closed: m.enum_map_closed ?? [],
  field_domain_card: m.field_domain_card ?? [],
  ds_req_trait: m.ds_req_trait ?? [],
  rel_via_specs: m.rel_via_specs ?? [],
  rel_via_branches: m.rel_via_branches ?? [],
  rel_via_hops: m.rel_via_hops ?? [],
  unionset_arm_sql: m.unionset_arm_sql ?? [],
  ds_view_sql: m.ds_view_sql ?? [],
  domain_deps: m.domain_deps ?? [],
  field_nominal_type: m.field_nominal_type ?? [],
  enum_map_otherwise: m.enum_map_otherwise ?? [],
  enum_map_wire_type: m.enum_map_wire_type ?? [],
});
const predIdsJson = JSON.stringify(preds.map((p) => p[1]));
const predSqlsJson = JSON.stringify(preds.map((p) => p[2]));
const contractJson = JSON.stringify(contractPayload);
const knowledgeJson = JSON.stringify(knowledgeEnvelope);
const navEdgesJson = JSON.stringify(navEdges);
const unionFieldsJson = JSON.stringify({});

const generatedCode = `// Generated from ${SOURCE_NAME} by onto/scripts/compile_model.mjs — do not edit by hand.
use std::array as array;
use std::json as json;
use std::string as string;
use std::value::{ Value };
use onto::table as table;
use onto::callback as callback;
use onto::publication as publication;
use onto::typed_query as typed;

pub trait CompiledOntology {
    decl model: Fn(Self) -> table::StaticModel;
    decl callbacks: Fn(Self) -> callback::CallbackTable;
};

pub type GeneratedModel = struct {
    _tag: Int,
};

static MODEL_STATIC: table::StaticModel = match json::decode@[table::StaticModel](${JSON.stringify(modelJson)}) {
    Ok(v) => v,
    Err(_) => table::empty_model(),
};

static MODEL_PRED_IDS: Array(Int) = match json::decode@[Array(Int)](${JSON.stringify(predIdsJson)}) {
    Ok(v) => v,
    Err(_) => [].ty!(Array(Int)),
};

static MODEL_PRED_SQLS: Array(String) = match json::decode@[Array(String)](${JSON.stringify(predSqlsJson)}) {
    Ok(v) => v,
    Err(_) => [].ty!(Array(String)),
};

pub def MODEL_NAMESPACE: String = ${JSON.stringify(NS)};
pub def MODEL_CONTRACT_ID: String = ${JSON.stringify(contractId)};
pub static MODEL_CONTRACT: Value = publication::decode_json_val("contract", ${JSON.stringify(contractJson)});
pub def MODEL_KNOWLEDGE_JSON: String = ${JSON.stringify(knowledgeJson)};
pub def MODEL_UNION_FIELDS_JSON: String = ${JSON.stringify(unionFieldsJson)};
pub static MODEL_TYPE_SYMBOLS: Array(typed::PublishedType) = publication::decode_type_symbols(${JSON.stringify(typeSymbolsJson)});
pub static MODEL_SCALAR_TYPES: Array(typed::TypeRef) = publication::decode_scalar_types(${JSON.stringify(scalarTypesJson)});
pub static MODEL_NAV_EDGES: Array(publication::Navigation) = match json::decode@[Array(publication::Navigation)](${JSON.stringify(navEdgesJson)}) {
    Ok(v) => v,
    Err(_) => [].ty!(Array(publication::Navigation)),
};

def lookup_pred_sql: Fn(Int, Int, Int) -> Option(String) = fn(idx, n, cb_id) {
    if idx >= n {
        None
    } else if table::int_at(MODEL_PRED_IDS, idx, -1) == cb_id {
        array::get(MODEL_PRED_SQLS, idx)
    } else {
        lookup_pred_sql(idx + 1, n, cb_id)
    }
};

def lookup_codec_entry: Fn(Int, Int, String, String) -> Result(String, String) = fn(idx, end_idx, dom_name, logical) {
    if idx >= end_idx {
        Err("unknown enum value")
    } else {
        let k = table::str_at(MODEL_STATIC, table::int_at(MODEL_STATIC.enum_entries, idx * 2, -1));
        if k == logical || k == \`\\{dom_name}\\{logical}\` {
            Ok(table::str_at(MODEL_STATIC, table::int_at(MODEL_STATIC.enum_entries, idx * 2 + 1, -1)))
        } else {
            lookup_codec_entry(idx + 1, end_idx, dom_name, logical)
        }
    }
};

def lookup_codec_map: Fn(Int, Int, Int, String) -> Result(String, String) = fn(mi, em_count, cb_id, logical) {
    if mi >= em_count {
        Err("unknown codec callback id")
    } else {
        let base = mi * table::ENUM_MAP_STRIDE;
        if table::int_at(MODEL_STATIC.enum_maps, base + 3, -1) == cb_id {
            let dom_name = table::str_at(MODEL_STATIC, table::int_at(MODEL_STATIC.enum_maps, base, -1));
            let e_start = table::int_at(MODEL_STATIC.enum_maps, base + 1, 0);
            let e_len = table::int_at(MODEL_STATIC.enum_maps, base + 2, 0);
            lookup_codec_entry(e_start, e_start + e_len, dom_name, logical)
        } else {
            lookup_codec_map(mi + 1, em_count, cb_id, logical)
        }
    }
};

impl CompiledOntology for GeneratedModel {
    def model = fn(_self) { MODEL_STATIC };
    def callbacks = fn(_self) {
        {
            predicate_sql: fn(cb_id, args) {
                let left_a = match array::get(args, 0) {
                    Some(a) => a,
                    None => "t0",
                };
                let right_a = match array::get(args, 1) {
                    Some(b) => b,
                    None => left_a,
                };
                match lookup_pred_sql(0, array::length(MODEL_PRED_IDS), cb_id) {
                    Some(tmpl) => {
                        let s1 = string::replace(tmpl, "$alias", left_a);
                        let s2 = string::replace(s1, "$left", left_a);
                        Ok(string::replace(s2, "$right", right_a))
                    },
                    None => Err("unknown predicate callback id"),
                }
            },
            codec_encode: fn(cb_id, logical) {
                lookup_codec_map(0, table::enum_map_count(MODEL_STATIC), cb_id, logical)
            },
            custom_guard: fn(_cb_id, _args) { Ok(True) },
        }
    };
};
`;

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, generatedCode);
console.log(
  `[compile_model] Wrote ${OUT_FILE} (${fs.statSync(OUT_FILE).size} B; contract=${contractJson.length} B, knowledge=${knowledgeJson.length} B, nav=${navEdgesJson.length} B)`
);
