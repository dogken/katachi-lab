// アセンブリ全体の重さと重心（ロボットの重量制限・倒れにくさの確認）
import type { CadDocument, Vec3 } from "./types";
import { type AsmDocument, qrot } from "./assembly";
import { DEFAULT_MATERIAL, massOf } from "./materials";

export interface PartMassProps {
  /** 体積 mm³ */
  volume: number;
  /** 重心（部品の中の座標） */
  center: Vec3;
}

export interface AsmMassRow {
  id: string;
  name: string;
  material: string;
  /** 質量 g */
  mass: number;
  /** 直接入力した質量か */
  override: boolean;
  /** 重心（アセンブリの座標） */
  center: Vec3 | null;
}

/**
 * 部品ごとの質量と、全体の重心を求める。
 * 重心 ＝ Σ（質量 × 部品の重心の位置）÷ Σ 質量（重い部品ほど重心を引き寄せる「重み付き平均」）
 * 部品の重心は部品の中の座標なので、部品の向き（クォータニオン）で回してから位置を足す。
 */
export function assemblyMass(asm: AsmDocument, propsOf: (part: CadDocument) => PartMassProps | null): { total: number; cog: Vec3 | null; rows: AsmMassRow[] } {
  const rows: AsmMassRow[] = [];
  let total = 0;
  const sum: Vec3 = [0, 0, 0];
  for (const c of asm.components) {
    const mp = propsOf(c.part);
    const material = c.material ?? c.part.material ?? DEFAULT_MATERIAL;
    const override = typeof c.massOverride === "number";
    const mass = override ? c.massOverride! : mp ? massOf(mp.volume, material) : 0;
    const center = mp ? (qrot(c.rot, mp.center).map((v, i) => v + c.pos[i]) as Vec3) : null;
    rows.push({ id: c.id, name: c.name, material, mass, override, center });
    total += mass;
    if (center) for (let i = 0; i < 3; i++) sum[i] += mass * center[i];
  }
  const weighted = rows.filter((r) => r.center && r.mass > 0).reduce((s, r) => s + r.mass, 0);
  return { total, cog: weighted > 0 ? (sum.map((v) => v / weighted) as Vec3) : null, rows };
}
