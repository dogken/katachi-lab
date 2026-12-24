// 三角形の集まり（メッシュ）を、ほかのソフトで読めるファイルにする：OBJ・3MF・glTF（.glb）
// どれも「頂点の座標の一覧」と「どの 3 つの頂点で三角形を作るか」を、それぞれの決まりで書いているだけ。

export interface MeshData {
  /** 頂点の座標（x, y, z を順に並べたもの。mm） */
  vertices: ArrayLike<number>;
  /** 三角形（頂点の番号を 3 つずつ） */
  triangles: ArrayLike<number>;
  /** 頂点の法線（なくてもよい） */
  normals?: ArrayLike<number>;
  /** 三角形ごとの色（なくてもよい）。palette は "#rrggbb"、tri は三角形ごとの palette の番号 */
  colors?: { palette: string[]; tri: ArrayLike<number> };
}

const n6 = (v: number) => (Math.round(v * 1e6) / 1e6).toString();

// ---------------- OBJ（テキスト） ----------------
/** OBJ：「v x y z」で頂点、「f a b c」で三角形（番号は 1 から数える） */
export function toObj(m: MeshData, name: string): string {
  const out: string[] = [`# カタチラボ（単位 mm）`, `o ${name.replace(/\s+/g, "_")}`];
  for (let i = 0; i < m.vertices.length; i += 3) out.push(`v ${n6(m.vertices[i])} ${n6(m.vertices[i + 1])} ${n6(m.vertices[i + 2])}`);
  if (m.normals) for (let i = 0; i < m.normals.length; i += 3) out.push(`vn ${n6(m.normals[i])} ${n6(m.normals[i + 1])} ${n6(m.normals[i + 2])}`);
  for (let i = 0; i < m.triangles.length; i += 3) {
    const [a, b, c] = [m.triangles[i] + 1, m.triangles[i + 1] + 1, m.triangles[i + 2] + 1];
    out.push(m.normals ? `f ${a}//${a} ${b}//${b} ${c}//${c}` : `f ${a} ${b} ${c}`);
  }
  return out.join("\n") + "\n";
}

// ---------------- 3MF（ZIP の中に XML） ----------------
/** CRC32（ZIP の中身が壊れていないかを確かめる数） */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** いちばん簡単な ZIP（圧縮しない「格納」だけ）。3MF は中身が XML の ZIP ファイル */
export function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); // ローカルファイルヘッダーの印
    local.setUint16(4, 20, true);
    local.setUint16(8, 0, true); // 0 = 圧縮しない
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, f.data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); // 中央ディレクトリの印
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, f.data.length, true);
    cen.setUint32(24, f.data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const cenSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); // 終わりの印
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cenSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let p = 0;
  for (const a of all) {
    out.set(a, p);
    p += a.length;
  }
  return out;
}

/** 3MF：3D プリンター用の形式。単位（mm）が書いてあるので、大きさを間違えにくい */
export function to3mf(m: MeshData, name: string): Uint8Array {
  const enc = new TextEncoder();
  const vs: string[] = [];
  for (let i = 0; i < m.vertices.length; i += 3) vs.push(`<vertex x="${n6(m.vertices[i])}" y="${n6(m.vertices[i + 1])}" z="${n6(m.vertices[i + 2])}"/>`);
  const ts: string[] = [];
  // 色：3MF の「基本の材料（basematerials）」に色を並べ、三角形ごとに番号（p1）で指す
  const col = m.colors && m.colors.palette.length ? m.colors : null;
  for (let i = 0; i < m.triangles.length; i += 3)
    ts.push(`<triangle v1="${m.triangles[i]}" v2="${m.triangles[i + 1]}" v3="${m.triangles[i + 2]}"${col ? ` p1="${col.tri[i / 3] ?? 0}"` : ""}/>`);
  const xmlName = name.replace(/[<>&"]/g, "");
  const mats = col ? `<basematerials id="2">${col.palette.map((c, i) => `<base name="色${i + 1}" displaycolor="${c.toUpperCase()}FF"/>`).join("")}</basematerials>` : "";
  const objAttr = col ? ` pid="2" pindex="0"` : "";
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="ja-JP" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Title">${xmlName}</metadata>
<metadata name="Application">カタチラボ</metadata>
<resources>${mats}<object id="1" type="model" name="${xmlName}"${objAttr}><mesh><vertices>${vs.join("")}</vertices><triangles>${ts.join("")}</triangles></mesh></object></resources>
<build><item objectid="1"/></build>
</model>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  return zipStore([
    { name: "[Content_Types].xml", data: enc.encode(types) },
    { name: "_rels/.rels", data: enc.encode(rels) },
    { name: "3D/3dmodel.model", data: enc.encode(model) },
  ]);
}

// ---------------- glTF（.glb：バイナリ 1 ファイル） ----------------
/**
 * glTF：Web や 3D ビューアーで広く使われる形式。.glb は「JSON の説明」と「数の並び（バイナリ）」を 1 つにしたもの。
 * glTF の単位はメートルで、上は Y。カタチラボ（mm、上は Y）からは 1/1000 にするだけでよい。
 */
export function toGlb(m: MeshData, name: string): Uint8Array {
  const nv = m.vertices.length / 3;
  const pos = new Float32Array(nv * 3);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nv * 3; i++) {
    pos[i] = m.vertices[i] / 1000;
    min[i % 3] = Math.min(min[i % 3], pos[i]);
    max[i % 3] = Math.max(max[i % 3], pos[i]);
  }
  const nor = m.normals ? Float32Array.from(m.normals) : null;
  const idx = Uint32Array.from(m.triangles);
  const pad4 = (n: number) => (n + 3) & ~3;
  const posBytes = pos.byteLength, norBytes = nor ? nor.byteLength : 0, idxBytes = idx.byteLength;
  const bin = new Uint8Array(pad4(posBytes + norBytes + idxBytes));
  bin.set(new Uint8Array(pos.buffer), 0);
  if (nor) bin.set(new Uint8Array(nor.buffer), posBytes);
  bin.set(new Uint8Array(idx.buffer), posBytes + norBytes);
  const views = [{ buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 }];
  const accessors: Record<string, unknown>[] = [{ bufferView: 0, componentType: 5126, count: nv, type: "VEC3", min, max }];
  const attributes: Record<string, number> = { POSITION: 0 };
  if (nor) {
    views.push({ buffer: 0, byteOffset: posBytes, byteLength: norBytes, target: 34962 });
    accessors.push({ bufferView: 1, componentType: 5126, count: nv, type: "VEC3" });
    attributes.NORMAL = 1;
  }
  views.push({ buffer: 0, byteOffset: posBytes + norBytes, byteLength: idxBytes, target: 34963 });
  accessors.push({ bufferView: views.length - 1, componentType: 5125, count: idx.length, type: "SCALAR" });
  const json = {
    asset: { version: "2.0", generator: "カタチラボ" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name }],
    meshes: [{ name, primitives: [{ attributes, indices: accessors.length - 1, material: 0 }] }],
    materials: [{ name: "金属", pbrMetallicRoughness: { baseColorFactor: [0.72, 0.75, 0.8, 1], metallicFactor: 0.3, roughnessFactor: 0.55 } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: views,
    accessors,
  };
  let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  // JSON の長さも 4 の倍数にそろえる（空白で埋める）
  const jl = pad4(jsonBytes.length);
  if (jl !== jsonBytes.length) {
    const t = new Uint8Array(jl).fill(0x20);
    t.set(jsonBytes);
    jsonBytes = t;
  }
  const total = 12 + 8 + jsonBytes.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // "glTF"
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(jsonBytes, 20);
  const b0 = 20 + jsonBytes.length;
  dv.setUint32(b0, bin.length, true);
  dv.setUint32(b0 + 4, 0x004e4942, true); // "BIN"
  out.set(bin, b0 + 8);
  return out;
}
