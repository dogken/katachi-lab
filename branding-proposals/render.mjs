// ロゴSVG生成 + PNGプレビュー描画スクリプト
// 実行: （プロジェクトのフォルダで）node <このファイル>
import { createRequire } from 'node:module';
import fs from 'node:fs';
// ESM はスクリプトの場所から解決するため、プロジェクト(カレント)の node_modules から読み込む
const { chromium } = createRequire(path_join_cwd())('@playwright/test');
function path_join_cwd() { return process.cwd().replace(/\\/g, '/') + '/package.json'; }
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(dir, 'png');
fs.mkdirSync(out, { recursive: true });

const FONT = "'Noto Sans JP','Yu Gothic UI','Yu Gothic','Meiryo',sans-serif";

const concepts = [
  { key: 'iroha', ja: 'いろはCAD', en: 'IROHA CAD', tag: 'はじめての3D設計を、いろはから。',
    main: '#1C2470', accent: '#E0A100', sub: '#5A6190', jaParts: [['いろは', '#2F3DAA'], ['CAD', '#1C2470']] },
  { key: 'katachi', ja: 'カタチラボ', en: 'KATACHI LAB', tag: 'スケッチから、カタチが生まれる。',
    main: '#00483F', accent: '#FF7A59', sub: '#3F6D66', jaParts: [['カタチ', '#00806F'], ['ラボ', '#00483F']] },
  { key: 'manabi', ja: 'まなびCAD', en: 'MANABI CAD', tag: '作りながら、3D CADを学ぶ。',
    main: '#0D2A5E', accent: '#E8A800', sub: '#4A5F85', jaParts: [['まなび', '#1F55B8'], ['CAD', '#0D2A5E']] },
];

// --- ロゴSVGを生成（シンボル＝アイコンを入れ子にし、横にワードマーク）---
for (const c of concepts) {
  const icon = fs.readFileSync(path.join(dir, `icon-${c.key}.svg`), 'utf8')
    .replace(/<svg [^>]*>/, '<svg x="20" y="20" width="160" height="160" viewBox="0 0 256 256">');
  const tspans = c.jaParts.map(([t, col]) => `<tspan fill="${col}">${t}</tspan>`).join('');
  const logo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 200" width="760" height="200">
  <!-- ${c.ja} 横組みロゴ（シンボル + ワードマーク） -->
  ${icon}
  <text x="206" y="98" font-family="${FONT}" font-size="76" font-weight="700" letter-spacing="2">${tspans}</text>
  <rect x="210" y="132" width="44" height="6" rx="3" fill="${c.accent}"/>
  <text x="268" y="140" font-family="${FONT}" font-size="20" font-weight="700" letter-spacing="5" fill="${c.sub}">${c.en}</text>
  <text x="210" y="180" font-family="${FONT}" font-size="22" font-weight="500" fill="${c.sub}">${c.tag}</text>
</svg>
`;
  fs.writeFileSync(path.join(dir, `logo-${c.key}.svg`), logo);
}

const dataUrl = (f) => 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(dir, f)).toString('base64');

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function shot(html, w, h, file, bg = 'transparent') {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<!doctype html><meta charset="utf-8"><body style="margin:0;background:${bg}">${html}</body>`);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(out, file), omitBackground: bg === 'transparent', clip: { x: 0, y: 0, width: w, height: h } });
}

for (const c of concepts) {
  for (const s of [256, 32]) {
    await shot(`<img src="${dataUrl(`icon-${c.key}.svg`)}" width="${s}" height="${s}" style="display:block">`, s, s, `icon-${c.key}-${s}.png`);
  }
  // ロゴはフォントを効かせるためインラインSVGで描画
  const svg = fs.readFileSync(path.join(dir, `logo-${c.key}.svg`), 'utf8').replace('width="760" height="200"', 'width="1200" height="316"');
  await shot(svg, 1200, 316, `logo-${c.key}.png`, '#FFFFFF');
}

// --- 一覧画像 overview.png ---
const cards = concepts.map((c, i) => `
  <div class="card">
    <div class="rank">案 ${['A（おすすめ）', 'B', 'C'][i]}</div>
    <div class="name">${c.ja} <span>${c.en}</span></div>
    <div class="icons">
      <img src="${dataUrl(`icon-${c.key}.svg`)}" width="256" height="256">
      <div class="small">
        <div><img src="${dataUrl(`icon-${c.key}.svg`)}" width="64" height="64"><small>64px</small></div>
        <div><img src="${dataUrl(`icon-${c.key}.svg`)}" width="32" height="32"><small>32px</small></div>
        <div class="dark"><img src="${dataUrl(`icon-${c.key}.svg`)}" width="32" height="32"><small style="color:#ccc">32px(暗)</small></div>
        <div><img src="${dataUrl(`icon-${c.key}.svg`)}" width="16" height="16"><small>16px</small></div>
      </div>
    </div>
    <div class="logo">${fs.readFileSync(path.join(dir, `logo-${c.key}.svg`), 'utf8').replace('width="760" height="200"', 'width="100%"')}</div>
  </div>`).join('');

await shot(`<style>
  body{font-family:${FONT};color:#1B1B21}
  .wrap{padding:32px;display:flex;gap:24px}
  .card{flex:1;background:#fff;border-radius:24px;padding:24px;box-shadow:0 1px 3px #0002}
  .rank{font-size:16px;color:#5A6190;font-weight:700}
  .name{font-size:34px;font-weight:700;margin:4px 0 16px}
  .name span{font-size:16px;color:#777;letter-spacing:3px}
  .icons{display:flex;gap:20px;align-items:center}
  .small{display:flex;flex-direction:column;gap:10px}
  .small div{display:flex;align-items:center;gap:8px;padding:4px 8px;border-radius:8px}
  .small .dark{background:#202124}
  small{font-size:12px;color:#666}
  .logo{margin-top:20px;border-top:1px solid #eee;padding-top:12px}
  h1{margin:28px 32px 0;font-size:26px}
</style><h1>アプリ名・アイコン案 一覧</h1><div class="wrap">${cards}</div>`, 1680, 720, 'overview.png', '#F3F4FA');

await browser.close();
console.log('done');
