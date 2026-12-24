// 絵コンテ（ストーリーボード）画像を生成するスクリプト
// 実行: （プロジェクトのフォルダで）node branding-proposals\promo\render-storyboard.mjs
// 既存のスクリーンショット(screenshots/)にテロップ帯を合成して 1280x720 のPNGを作ります。
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(process.cwd().replace(/\\/g, '/') + '/package.json')('@playwright/test');

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '..', '..');
const shots = path.join(root, 'screenshots');
const logoSvg = path.join(dir, '..', 'icon-katachi.svg');
const data = (f) => 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
const dataSvg = (f) => 'data:image/svg+xml;base64,' + fs.readFileSync(f).toString('base64');

// カタチラボの配色（branding.md 案B：ティール＋コーラル）。amber は強調色（コーラル）
const C = { dark: '#005046', primary: '#00A88F', light: '#B6FFEE', mid: '#4FD1B6', line: '#00382F', amber: '#FF7A59', amberText: '#E0603F' };
const FONT = "'Noto Sans JP','Yu Gothic UI','Yu Gothic','Meiryo',sans-serif";

const frames = [
  { n: 1, tc: '0:00–0:08', shot: '01-welcome.png', scene: 'つかみ', telop: '3D CAD、何から始めればいい？', narr: '3D CADをやってみたい。でも、何から始めればいいか分からない。', hero: true },
  { n: 2, tc: '0:08–0:20', shot: '12-dims.png', scene: 'スケッチと寸法', telop: '描いて、寸法を入れる。黒になれば「完全定義」', narr: '四角を描いて、寸法を入れる。線が黒くなったら、形が決まった合図です。' },
  { n: 3, tc: '0:20–0:30', shot: '13-extrude-preview.png', scene: '押し出し＋解説パネル', telop: 'スケッチから、<b>カタチ</b>が生まれる', narr: '押し出せば、カタチが生まれる。いま何をしているのか、右のパネルがその場で教えてくれます。' },
  { n: 4, tc: '0:30–0:45', shot: '75-helical-pair.png', shot2: '78-interference.png', pos: 'center', scene: '歯車・アセンブリ・干渉', telop: '歯車も、組み立ても、本物と同じ考え方で', narr: '歯車を作って、組み立てて、ぶつかっていないか調べる。本物のCADと同じ流れで。' },
  { n: 5, tc: '0:45–1:00', shot: '85-exercise-fail.png', shot2: '86-exercise-pass.png', pos: 'right', scene: '演習と採点', telop: '図面を見て作って、「採点」', narr: '図面どおりに作れたか、ボタンひとつで採点。間違っていたら、どこが違うかヒントが出ます。' },
  { n: 6, tc: '1:00–1:15', shot: '87-term-map.png', scene: '用語対応表 → ロゴ', telop: 'SOLIDWORKSでは？ Fusionでは？ 言葉もいっしょに', narr: 'SOLIDWORKSやFusionで何と呼ぶかも、いっしょに覚えられる。無料で、今日から。', logo: true },
];

const html = (f) => `
<style>
  body{margin:0;width:1280px;height:720px;overflow:hidden;background:#EEF8F5;font-family:${FONT};}
  .wrap{position:relative;width:1280px;height:720px;background:linear-gradient(135deg,#E3F5F0 0%,#F5FBF9 100%);}
  .img{position:absolute;top:24px;left:40px;width:1200px;height:520px;border-radius:18px;overflow:hidden;box-shadow:0 10px 30px rgba(0,56,47,.18);background:#fff;}
  .img img{width:100%;height:100%;object-fit:cover;object-position:top ${f.pos ?? 'left'};display:block;}
  .img.two{width:590px}
  .img.two.r{left:650px}
  .arrow{position:absolute;top:256px;left:612px;width:56px;height:56px;border-radius:28px;background:${C.amber};color:${C.line};font-weight:800;font-size:28px;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 12px rgba(0,0,0,.2);z-index:2}
  .bar{position:absolute;left:0;right:0;bottom:0;height:112px;background:${C.dark};color:#fff;display:flex;align-items:center;padding:0 40px;gap:24px;box-sizing:border-box}
  .num{width:56px;height:56px;border-radius:28px;background:${C.amber};color:${C.line};font-weight:800;font-size:26px;display:flex;align-items:center;justify-content:center;flex:none}
  .tc{font-size:15px;letter-spacing:2px;color:${C.light};font-weight:700}
  .scene{font-size:14px;color:${C.light};margin-top:2px}
  .telop{font-size:30px;font-weight:800;line-height:1.25;flex:1}
  .telop b{color:${C.amber}}
  .narr{position:absolute;left:40px;right:40px;top:560px;height:40px;display:flex;align-items:center;font-size:16px;color:#2C4A44}
  .hero{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;background:rgba(0,80,70,.55);color:#fff;text-align:center}
  .hero h1{font-size:60px;margin:0;font-weight:900;text-shadow:0 4px 20px rgba(0,0,0,.4)}
  .logo{position:absolute;right:70px;top:60px;width:360px;padding:26px 30px;background:rgba(255,255,255,.96);border-radius:22px;box-shadow:0 12px 36px rgba(0,56,47,.25);display:flex;align-items:center;gap:18px;z-index:3}
  .logo img{width:84px;height:84px}
  .logo .t{font-size:40px;font-weight:900;color:${C.dark};line-height:1}
  .logo .t span{color:#00A88F}
  .logo .s{font-size:14px;color:#4A6B64;margin-top:8px}
</style>
<div class="wrap">
  ${f.shot2
    ? `<div class="img two"><img src="${data(path.join(shots, f.shot))}"></div>
       <div class="arrow">→</div>
       <div class="img two r"><img src="${data(path.join(shots, f.shot2))}"></div>`
    : `<div class="img"><img src="${data(path.join(shots, f.shot))}">${f.hero ? `<div class="hero"><h1>${f.telop}</h1></div>` : ''}</div>`}
  ${f.logo ? `<div class="logo"><img src="${dataSvg(logoSvg)}"><div><div class="t"><span>カタチ</span>ラボ</div><div class="s">スケッチから、カタチが生まれる。</div></div></div>` : ''}
  <div class="narr">ナレーション：${f.narr}</div>
  <div class="bar">
    <div class="num">${f.n}</div>
    <div><div class="tc">${f.tc}</div><div class="scene">${f.scene}</div></div>
    <div class="telop">${f.telop}</div>
  </div>
</div>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
for (const f of frames) {
  await page.setContent(`<!doctype html><meta charset="utf-8">${html(f)}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(100);
  const file = path.join(dir, `storyboard-${String(f.n).padStart(2, '0')}.png`);
  await page.screenshot({ path: file });
  console.log('wrote', file);
}
// 一覧（3x2）
const tiles = frames.map((f) => `<div class="tile"><img src="${data(path.join(dir, `storyboard-${String(f.n).padStart(2, '0')}.png`))}"></div>`).join('');
await page.setViewportSize({ width: 1980, height: 1160 });
await page.setContent(`<!doctype html><meta charset="utf-8"><style>
  body{margin:0;background:#EEF8F5;font-family:${FONT};padding:30px;width:1920px;box-sizing:border-box}
  h1{font-size:30px;color:${C.dark};margin:0 0 20px}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:20px}
  .tile img{width:100%;display:block;border-radius:12px;box-shadow:0 6px 20px rgba(0,56,47,.18)}
</style><h1>カタチラボ 紹介動画 絵コンテ（メイン版 約75秒）</h1><div class="grid">${tiles}</div>`);
await page.waitForTimeout(100);
await page.screenshot({ path: path.join(dir, 'storyboard-overview.png'), fullPage: true });
console.log('wrote storyboard-overview.png');
await browser.close();
