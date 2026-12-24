// アプリ全体の状態。ドキュメントの変更は必ず commit() を通し、Undo/Redo と再構築を一元管理する。
import type { BuildResult, CadDocument, Feature, SketchFeature } from "./types";
import { syncActive } from "./configs";
import { applyEquations, variableLookup } from "./equations";
import { regenEqCurves } from "../sketch/eqcurve";
import { linkSketchPlanes, syncSketchPlanes } from "../kernel/refplane";

type Listener = (reason: string) => void;

/** 開いているパーツの状態をまるごと（タブを切り替えるときに預かる） */
export interface StoreSnapshot {
  doc: CadDocument;
  rollback: string | null;
  undo: string[];
  redo: string[];
  dirty: boolean;
}

export function newDocument(name = "無題のパーツ"): CadDocument {
  return { version: 1, name, features: [] };
}

const clone = <T>(v: T): T => structuredClone(v);

export class Store {
  doc: CadDocument = newDocument();
  /** フィーチャーツリーのロールバックバー位置（このフィーチャーまで計算） */
  rollback: string | null = null;
  build: BuildResult | null = null;
  building = false;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private listeners = new Set<Listener>();
  dirty = false;

  on(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(reason: string) {
    this.listeners.forEach((l) => l(reason));
  }

  /** 変更を確定（Undo 履歴に積む） */
  commit(label: string, mutate: (doc: CadDocument) => void) {
    this.undoStack.push(JSON.stringify({ doc: this.doc, rollback: this.rollback, label }));
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    const next = clone(this.doc);
    mutate(next);
    // 式で決まる寸法を計算し直す（変数を変えたら、つながった寸法が全部変わる）
    applyEquations(next);
    // 参照平面の上に作ったスケッチ・参照平面をつなぎ、参照平面の新しい位置に合わせる
    linkSketchPlanes(next);
    syncSketchPlanes(next);
    // 数式曲線：変数を変えたら、曲線の点も計算し直す
    regenEqCurves(next, variableLookup(next));
    // コンフィギュレーションがあれば、アクティブなものにいまの値を記録しておく
    syncActive(next);
    this.doc = next;
    this.dirty = true;
    this.emit("doc");
  }

  /** 直前の変更を、履歴ごと取り消す（やり直し＝Redo にも残さない）。何も描かなかったスケッチを消すときに使う */
  dropLast() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    const p = JSON.parse(prev);
    this.doc = p.doc;
    this.rollback = p.rollback;
    this.dirty = this.undoStack.length > 0 || this.dirty;
    this.emit("doc");
  }

  canUndo() {
    return this.undoStack.length > 0;
  }
  canRedo() {
    return this.redoStack.length > 0;
  }
  undoLabel() {
    const top = this.undoStack[this.undoStack.length - 1];
    return top ? (JSON.parse(top).label as string) : "";
  }
  undo() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    const p = JSON.parse(prev);
    this.redoStack.push(JSON.stringify({ doc: this.doc, rollback: this.rollback, label: p.label }));
    this.doc = p.doc;
    this.rollback = p.rollback;
    this.dirty = true;
    this.emit("doc");
  }
  redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    const n = JSON.parse(next);
    this.undoStack.push(JSON.stringify({ doc: this.doc, rollback: this.rollback, label: n.label }));
    this.doc = n.doc;
    this.rollback = n.rollback;
    this.dirty = true;
    this.emit("doc");
  }

  /** いまの状態をまるごと取り出す（タブを切り替えるとき） */
  snapshot(): StoreSnapshot {
    return { doc: this.doc, rollback: this.rollback, undo: [...this.undoStack], redo: [...this.redoStack], dirty: this.dirty };
  }
  /** 取り出しておいた状態に戻す（元に戻す・やり直しの履歴も） */
  restore(s: StoreSnapshot) {
    this.doc = s.doc;
    this.rollback = s.rollback;
    this.undoStack = [...s.undo];
    this.redoStack = [...s.redo];
    this.dirty = s.dirty;
    this.emit("doc");
  }

  load(doc: CadDocument) {
    // 前の版のファイル：参照平面の上のスケッチを、その参照平面につなぐ
    linkSketchPlanes(doc);
    this.doc = doc;
    this.rollback = null;
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.emit("doc");
  }

  feature<T extends Feature = Feature>(id: string): T | undefined {
    return this.doc.features.find((f) => f.id === id) as T | undefined;
  }
  sketches(): SketchFeature[] {
    return this.doc.features.filter((f): f is SketchFeature => f.type === "sketch");
  }
  /** 種類ごとの次の連番名（例: スケッチ3） */
  nextName(base: string): string {
    let n = 1;
    const names = new Set(this.doc.features.map((f) => f.name));
    while (names.has(`${base}${n}`)) n++;
    return `${base}${n}`;
  }
  /** フィーチャーを追加する位置（ロールバック中ならその直後） */
  insertIndex(): number {
    if (!this.rollback) return this.doc.features.length;
    return this.doc.features.findIndex((f) => f.id === this.rollback) + 1;
  }
}

export const store = new Store();
