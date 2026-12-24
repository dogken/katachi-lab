// コンフィギュレーション：1つのパーツに「寸法違い・フィーチャーの有無違い」のバリエーションを持たせる。
// 各コンフィギュレーションは、パラメーター（寸法など）の値と、抑制するフィーチャーの一覧を持つ。
// ドキュメント本体の値は常に「アクティブなコンフィギュレーション」のもの。切り替えるときに値を入れ替える。
import type { CadDocument, Configuration, Feature, SketchFeature } from "./types";
import { solveSketch } from "../sketch/solver";

export interface Param {
  /** "フィーチャーid/拘束id"（スケッチ寸法）または "フィーチャーid.項目名" */
  key: string;
  /** 表示名（SOLIDWORKS 風に「D1@スケッチ1」「距離@押し出し1」） */
  label: string;
  featureId: string;
  unit: string;
  /** 整数（個数）か */
  int?: boolean;
}

/** フィーチャーごとの、コンフィギュレーションで変えられる数値の項目 */
const FIELDS: Partial<Record<Feature["type"], { field: string; label: string; unit: string; int?: boolean }[]>> = {
  extrude: [{ field: "distance", label: "距離", unit: "mm" }],
  revolve: [{ field: "angle", label: "角度", unit: "°" }],
  fillet: [{ field: "radius", label: "半径", unit: "mm" }],
  chamfer: [{ field: "distance", label: "距離", unit: "mm" }],
  shell: [{ field: "thickness", label: "厚み", unit: "mm" }],
  linpattern: [
    { field: "spacing", label: "間隔", unit: "mm" },
    { field: "count", label: "個数", unit: "個", int: true },
    { field: "spacing2", label: "間隔2", unit: "mm" },
    { field: "count2", label: "個数2", unit: "個", int: true },
  ],
  circpattern: [
    { field: "count", label: "個数", unit: "個", int: true },
    { field: "angle", label: "角度", unit: "°" },
  ],
  hole: [
    { field: "diameter", label: "穴径", unit: "mm" },
    { field: "depth", label: "深さ", unit: "mm" },
  ],
  refplane: [{ field: "offset", label: "距離", unit: "mm" }],
  draft: [{ field: "angle", label: "角度", unit: "°" }],
  rib: [{ field: "thickness", label: "厚み", unit: "mm" }],
  flange: [
    { field: "length", label: "長さ", unit: "mm" },
    { field: "angle", label: "角度", unit: "°" },
    { field: "radius", label: "曲げ半径", unit: "mm" },
  ],
  gear: [
    { field: "module", label: "モジュール", unit: "" },
    { field: "teeth", label: "歯数", unit: "枚", int: true },
    { field: "width", label: "歯幅", unit: "mm" },
    { field: "helix", label: "ねじれ角", unit: "°" },
    { field: "bore", label: "軸穴径", unit: "mm" },
  ],
};

const DIMS = new Set(["distance", "hdistance", "vdistance", "radius", "diameter", "angle"]);

/** ドキュメントの中の、コンフィギュレーションで変えられるパラメーター一覧 */
export function listParams(doc: CadDocument): Param[] {
  const out: Param[] = [];
  for (const f of doc.features) {
    if (f.type === "sketch") {
      if (typeof f.planeOffset === "number") out.push({ key: `${f.id}.planeOffset`, label: `オフセット@${f.name}`, featureId: f.id, unit: "mm" });
      let n = 0;
      for (const c of f.sketch.constraints) {
        if (!DIMS.has(c.type) || c.value === undefined) continue;
        n++;
        out.push({ key: `${f.id}/${c.id}`, label: `D${n}@${f.name}`, featureId: f.id, unit: c.type === "angle" ? "°" : "mm" });
      }
      continue;
    }
    for (const fd of FIELDS[f.type] ?? []) {
      if (typeof (f as any)[fd.field] !== "number") continue;
      out.push({ key: `${f.id}.${fd.field}`, label: `${fd.label}@${f.name}`, featureId: f.id, unit: fd.unit, int: fd.int });
    }
  }
  return out;
}

export function getParam(doc: CadDocument, key: string): number | undefined {
  const slash = key.indexOf("/");
  if (slash > 0) {
    const f = doc.features.find((x) => x.id === key.slice(0, slash)) as SketchFeature | undefined;
    return f?.sketch?.constraints.find((c) => c.id === key.slice(slash + 1))?.value;
  }
  const dot = key.indexOf(".");
  const f = doc.features.find((x) => x.id === key.slice(0, dot));
  const v = f ? (f as any)[key.slice(dot + 1)] : undefined;
  return typeof v === "number" ? v : undefined;
}

/** 値を書き込む。スケッチ寸法なら、そのスケッチの id を返す（あとで解き直す） */
export function setParam(doc: CadDocument, key: string, v: number): string | null {
  const slash = key.indexOf("/");
  if (slash > 0) {
    const f = doc.features.find((x) => x.id === key.slice(0, slash)) as SketchFeature | undefined;
    const c = f?.sketch?.constraints.find((k) => k.id === key.slice(slash + 1));
    if (!c || c.value === v) return null;
    c.value = v;
    return f!.id;
  }
  const dot = key.indexOf(".");
  const f = doc.features.find((x) => x.id === key.slice(0, dot));
  // スケッチ平面のオフセット：平面を法線の向きに動かす
  if (f?.type === "sketch" && key.slice(dot + 1) === "planeOffset" && typeof f.planeOffset === "number") {
    const d = v - f.planeOffset;
    const n = f.plane.normal;
    f.plane = { ...f.plane, origin: [f.plane.origin[0] + n[0] * d, f.plane.origin[1] + n[1] * d, f.plane.origin[2] + n[2] * d], label: f.plane.label.replace(/から -?[\d.]+mm$/, `から ${v}mm`) };
    f.planeOffset = v;
    return null;
  }
  if (f && typeof (f as any)[key.slice(dot + 1)] === "number") (f as any)[key.slice(dot + 1)] = v;
  return null;
}

/** いまのドキュメントの値を、コンフィギュレーションに記録する */
export function capture(doc: CadDocument, cfg: Configuration) {
  cfg.values = {};
  for (const p of listParams(doc)) {
    const v = getParam(doc, p.key);
    if (v !== undefined) cfg.values[p.key] = v;
  }
  cfg.suppressed = doc.features.filter((f) => f.suppressed).map((f) => f.id);
}

/** コンフィギュレーションの値をドキュメントに書き込む（変わったスケッチは解き直す） */
export function apply(doc: CadDocument, cfg: Configuration) {
  const touched = new Set<string>();
  for (const [k, v] of Object.entries(cfg.values)) {
    const sid = setParam(doc, k, v);
    if (sid) touched.add(sid);
  }
  const sup = new Set(cfg.suppressed);
  for (const f of doc.features) {
    if (sup.has(f.id)) f.suppressed = true;
    else delete f.suppressed;
  }
  for (const id of touched) {
    const f = doc.features.find((x) => x.id === id) as SketchFeature;
    solveSketch(f.sketch);
  }
}

/** アクティブなコンフィギュレーションに、いまの値を反映（変更を確定するたびに呼ぶ） */
export function syncActive(doc: CadDocument) {
  const cfg = doc.configs?.find((c) => c.id === doc.activeConfig);
  if (cfg) capture(doc, cfg);
}

let seq = 0;
const newId = () => `cf${Date.now().toString(36).slice(-4)}${(++seq).toString(36)}`;

/** コンフィギュレーションを追加（いまの値をコピー）して、それをアクティブにする。最初の1回は「既定」も作る */
export function addConfig(doc: CadDocument, name: string): Configuration {
  if (!doc.configs?.length) {
    const def: Configuration = { id: newId(), name: "既定", values: {}, suppressed: [] };
    capture(doc, def);
    doc.configs = [def];
    doc.activeConfig = def.id;
  }
  syncActive(doc);
  const cfg: Configuration = { id: newId(), name, values: {}, suppressed: [] };
  capture(doc, cfg);
  doc.configs!.push(cfg);
  doc.activeConfig = cfg.id;
  return cfg;
}

export function activate(doc: CadDocument, id: string) {
  const cfg = doc.configs?.find((c) => c.id === id);
  if (!cfg || doc.activeConfig === id) return;
  syncActive(doc);
  apply(doc, cfg);
  doc.activeConfig = id;
}

export function removeConfig(doc: CadDocument, id: string) {
  if (!doc.configs || doc.configs.length <= 1) return;
  const i = doc.configs.findIndex((c) => c.id === id);
  if (i < 0) return;
  const wasActive = doc.activeConfig === id;
  doc.configs.splice(i, 1);
  if (wasActive) {
    doc.activeConfig = undefined;
    activate(doc, doc.configs[0].id);
  }
}

/** 表から値を変える：アクティブならドキュメントにも反映 */
export function setConfigValue(doc: CadDocument, cfgId: string, key: string, v: number) {
  const cfg = doc.configs?.find((c) => c.id === cfgId);
  if (!cfg) return;
  cfg.values[key] = v;
  if (doc.activeConfig === cfgId) {
    const sid = setParam(doc, key, v);
    if (sid) solveSketch((doc.features.find((x) => x.id === sid) as SketchFeature).sketch);
  }
}

export function setConfigSuppressed(doc: CadDocument, cfgId: string, featureId: string, sup: boolean) {
  const cfg = doc.configs?.find((c) => c.id === cfgId);
  if (!cfg) return;
  cfg.suppressed = cfg.suppressed.filter((x) => x !== featureId);
  if (sup) cfg.suppressed.push(featureId);
  if (doc.activeConfig === cfgId) {
    const f = doc.features.find((x) => x.id === featureId);
    if (f) {
      if (sup) f.suppressed = true;
      else delete f.suppressed;
    }
  }
}

/** 値（未記録ならいまの値） */
export function configValue(doc: CadDocument, cfg: Configuration, key: string): number | undefined {
  if (doc.activeConfig === cfg.id) return getParam(doc, key);
  return cfg.values[key] ?? getParam(doc, key);
}
