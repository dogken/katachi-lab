// コマンド検索の言葉の比べ方（画面に関係しないので、Node.js のテストでも使える）

export interface Searchable {
  label: string;
  sub: string;
  keywords?: string;
}

/** 全角英数を半角に、カタカナをひらがなに、大文字を小文字にして比べる（「ﾌｨﾚｯﾄ」「フィレット」「ふぃれっと」をそろえる） */
export function normalizeQuery(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/\s+/g, "");
}

/**
 * どれくらい合っているかの点数（大きいほど上に出す。合わなければ 0）。
 * 名前の先頭で合う ＞ 名前の途中で合う ＞ 説明・別名で合う。スペースで区切った言葉は、全部合うものだけ
 */
export function score(item: Searchable, query: string): number {
  const words = query.split(/\s+/).map(normalizeQuery).filter(Boolean);
  if (!words.length) return 1;
  const name = normalizeQuery(item.label), rest = normalizeQuery(`${item.sub} ${item.keywords ?? ""}`);
  let total = 0;
  for (const w of words) {
    const i = name.indexOf(w);
    if (i === 0) total += 100;
    else if (i > 0) total += 60 - Math.min(i, 30);
    else if (rest.includes(w)) total += 20;
    else return 0;
  }
  return total;
}
