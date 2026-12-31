// Generate model_ic/src/ic_model.telora from model_ic/ic.onto via ontoc CLI (lower_json).
// Usage: node scripts/generate_ic_model.mjs
// Override compiler path with TELORA_BIN.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DEFAULT_TELORA = path.resolve(ROOT, "../../telora/target/release/telora");
const TELORA_BIN = process.env.TELORA_BIN || DEFAULT_TELORA;
const ONTO_FILE = path.join(ROOT, "model_ic", "ic.onto");
const OUT_FILE = path.join(ROOT, "model_ic", "src", "ic_model.telora");

const ontoSrc = fs.readFileSync(ONTO_FILE, "utf8");
const tLower = performance.now();
console.log(`[generate_ic_model] Lowering model_ic/ic.onto (${ontoSrc.length} chars) via ${TELORA_BIN}...`);

const reqPayload = JSON.stringify({
  method: "compile",
  input: {
    source_name: "ic.onto",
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
const parsed = JSON.parse(cliLines[cliLines.length - 1]);
const reply = parsed.result ?? parsed.output ?? parsed;
if (!reply || reply.ok !== true || !reply.lowered) {
  console.error("[generate_ic_model] ontoc CLI failed:", JSON.stringify(parsed).slice(0, 1000));
  process.exit(1);
}

const lowerMs = (performance.now() - tLower).toFixed(1);
const m = reply.lowered.model;
const preds = reply.lowered.predicates;
console.log(
  `[generate_ic_model] Lowered in ${lowerMs}ms: datasets=${m.datasets.length / 8}, fields=${m.fields.length / 6}, relations=${m.relations.length / 7}, enum_maps=${m.enum_maps.length / 4}, predicates=${preds.length}`
);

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
});
const predIdsJson = JSON.stringify(preds.map((p) => p[1]));
const predSqlsJson = JSON.stringify(preds.map((p) => p[2]));

const icModelCode = `// Generated from model_ic/ic.onto by scripts/generate_ic_model.mjs — do not edit by hand.
use std::array as array;
use std::json as json;
use std::string as string;
use onto::table as table;
use onto::callback as callback;

pub trait CompiledOntology {
    decl model: Fn(Self) -> table::StaticModel;
    decl callbacks: Fn(Self) -> callback::CallbackTable;
};

pub type IcModel = struct {
    _tag: Int,
};

def REAL_IC_MODEL: table::StaticModel = match json::decode@[table::StaticModel](${JSON.stringify(modelJson)}) {
    Ok(v) => v,
    Err(_) => table::empty_model(),
};

def REAL_IC_PRED_IDS: Array(Int) = match json::decode@[Array(Int)](${JSON.stringify(predIdsJson)}) {
    Ok(v) => v,
    Err(_) => [].ty!(Array(Int)),
};

def REAL_IC_PRED_SQLS: Array(String) = match json::decode@[Array(String)](${JSON.stringify(predSqlsJson)}) {
    Ok(v) => v,
    Err(_) => [].ty!(Array(String)),
};

def lookup_pred_sql: Fn(Int, Int, Int) -> Option(String) = fn(idx, n, cb_id) {
    if idx >= n {
        None
    } else if table::int_at(REAL_IC_PRED_IDS, idx, -1) == cb_id {
        array::get(REAL_IC_PRED_SQLS, idx)
    } else {
        lookup_pred_sql(idx + 1, n, cb_id)
    }
};

def lookup_codec_entry: Fn(Int, Int, String) -> Result(String, String) = fn(idx, end_idx, logical) {
    if idx >= end_idx {
        Err("unknown enum value")
    } else {
        let k = table::str_at(REAL_IC_MODEL, table::int_at(REAL_IC_MODEL.enum_entries, idx * 2, -1));
        if k == logical {
            Ok(table::str_at(REAL_IC_MODEL, table::int_at(REAL_IC_MODEL.enum_entries, idx * 2 + 1, -1)))
        } else {
            lookup_codec_entry(idx + 1, end_idx, logical)
        }
    }
};

def lookup_codec_map: Fn(Int, Int, Int, String) -> Result(String, String) = fn(mi, em_count, cb_id, logical) {
    if mi >= em_count {
        Err("unknown codec callback id")
    } else {
        let base = mi * table::ENUM_MAP_STRIDE;
        if table::int_at(REAL_IC_MODEL.enum_maps, base + 3, -1) == cb_id {
            let e_start = table::int_at(REAL_IC_MODEL.enum_maps, base + 1, 0);
            let e_len = table::int_at(REAL_IC_MODEL.enum_maps, base + 2, 0);
            lookup_codec_entry(e_start, e_start + e_len, logical)
        } else {
            lookup_codec_map(mi + 1, em_count, cb_id, logical)
        }
    }
};

impl CompiledOntology for IcModel {
    def model = fn(_self) { REAL_IC_MODEL };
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
                match lookup_pred_sql(0, array::length(REAL_IC_PRED_IDS), cb_id) {
                    Some(tmpl) => {
                        let s1 = string::replace(tmpl, "$alias", left_a);
                        let s2 = string::replace(s1, "$left", left_a);
                        Ok(string::replace(s2, "$right", right_a))
                    },
                    None => Err("unknown predicate callback id"),
                }
            },
            codec_encode: fn(cb_id, logical) {
                lookup_codec_map(0, table::enum_map_count(REAL_IC_MODEL), cb_id, logical)
            },
            custom_guard: fn(_cb_id, _args) { Ok(True) },
        }
    };
};
`;

fs.writeFileSync(OUT_FILE, icModelCode);
const sizeBytes = fs.statSync(OUT_FILE).size;
console.log(`[generate_ic_model] Wrote ${OUT_FILE} (${sizeBytes} B)`);
