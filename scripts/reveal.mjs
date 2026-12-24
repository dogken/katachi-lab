// テスト用：リボンのボタンがタブで隠れていたら、押す前にそのタブを開く。
// （タブの操作そのものは e2e-v03.mjs で、人と同じようにタブをクリックして確かめている）
export function autoReveal(page) {
  const reveal = async (sel) => {
    // 左の列で、タブの裏に隠れたパネル（ツリー／押し出しなど）の中なら、そのタブを開く
    if (typeof sel === "string")
      await page
        .evaluate((s) => {
          try {
            const p = document.querySelector(s)?.closest(".left-col > .pane.left-off");
            if (p) window.__app?.showLeftPane?.(p);
          } catch {}
        }, sel)
        .catch(() => {});
    const m = /data-(?:cmd|tool)="([^"]+)"/.exec(typeof sel === "string" ? sel : "");
    if (!m) return;
    // 起動直後はリボンがまだ無いことがあるので、ボタンができるまで待ってから
    await page.waitForSelector(sel, { state: "attached", timeout: 30000 }).catch(() => {});
    await page.evaluate((id) => window.__app?.revealCmd?.(id), m[1]).catch(() => {});
  };
  const click = page.click.bind(page);
  page.click = async (sel, opts) => (await reveal(sel), click(sel, opts));
  const locator = page.locator.bind(page);
  page.locator = (sel, opts) => {
    const loc = locator(sel, opts);
    const lclick = loc.click.bind(loc);
    loc.click = async (o) => (await reveal(sel), lclick(o));
    return loc;
  };
}
