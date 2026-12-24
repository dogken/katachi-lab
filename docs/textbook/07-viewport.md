# 第 7 章 3D 表示とマウス操作

カーネルが計算したメッシュ（三角形の集まり）を画面に描き、マウスでくるくる回したり、面をクリックで選んだりできるようにしているのが
`src/viewer/viewport.ts` の `Viewport` クラスです。3D 表示には **Three.js** というライブラリを使っています。

## 7-1 Three.js の 4 点セット

Three.js で 3D を表示するには、次の 4 つを用意します。映画の撮影にたとえるとわかりやすいです。

| Three.js | 撮影でいうと | カタチラボでは |
|---|---|---|
| `Scene`（シーン） | 撮影セット。物を置く場所 | モデル・基準面・スケッチ・軸などを置く |
| `Camera`（カメラ） | どこから、どの向きで見るか | 平行投影カメラ（CAD 向き）と透視投影カメラ |
| `Renderer`（レンダラー） | 撮影して画面（canvas）に映す係 | `WebGLRenderer`（GPU で高速に描く） |
| `Mesh` など（物体） | 役者・小道具 | 面ごとのメッシュ、エッジの線 |

```ts
// src/viewer/viewport.ts（constructor の一部）
this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
el.appendChild(this.renderer.domElement);           // 描画用の <canvas> をページに入れる

this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000);   // 平行投影
this.persp = new THREE.PerspectiveCamera(35, 1, 0.1, 100000);               // 透視投影
this.camera = this.ortho;

this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8090a0, 1.6));        // 空と地面からの柔らかい光
const dl = new THREE.DirectionalLight(0xffffff, 1.4);                       // 一方向からの光
dl.position.set(0.5, 1, 0.8);
this.camera.add(dl);                                // 光をカメラに付ける → どこから見ても明るい
```

### 平行投影と透視投影

- **透視投影**：遠くの物ほど小さく見える。写真や目と同じ見え方。
- **平行投影**：遠くても近くても同じ大きさ。平行な線はずっと平行のまま。**図面や CAD ではこちらが基本**です。

カタチラボは平行投影を標準にしていて、リボンの「平行投影」ボタンで切り替えられます。

### 光をカメラに付ける工夫

光をシーンに固定すると、モデルを回したときに裏側が真っ暗になります。
カタチラボでは光を **カメラに付けている**（`this.camera.add(dl)`）ので、懐中電灯を持って見ているように、どこから見ても見やすくなっています。

## 7-2 メッシュを作る：ジオメトリとマテリアル

Three.js の物体（`Mesh`）は、**形（ジオメトリ）** と **材質（マテリアル）** の組み合わせです。

```ts
// src/viewer/viewport.ts（addMeshObjects の一部）
const geo = new THREE.BufferGeometry();
geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));   // 頂点の座標（3 つずつ）
geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));     // 頂点の向き（光の当たり方用）
geo.setIndex(out);                                                         // どの 3 頂点で三角形を作るか
const mesh = new THREE.Mesh(geo, this.mats.face);
mesh.userData = { face: faceById.get(g.faceId), comp };                    // この三角形たちは「どの面か」をメモ
parent.add(mesh);
```

- `position` … `[x0, y0, z0, x1, y1, z1, …]` という 1 列の数の並び。`3` は「3 つで 1 点」という意味です。
- `setIndex` … 三角形を「頂点の番号」で指定します。同じ頂点を複数の三角形で使い回せるので、データが小さくなります。
- `userData` … Three.js の物体に、**自分の好きなメモを貼れる場所**です。ここに「この Mesh はどの面か（FaceInfo）」を貼っておくことで、
  クリックしたときに面の情報（平面か、向きは、中心は）がすぐわかります。

カタチラボは、カーネルから来たメッシュを **面ごとに別々の Mesh** に分けています。
こうすると、面 1 枚だけ色を変える（選択・ハイライト）のが、マテリアルを差し替えるだけで済みます。

### マテリアル

```ts
// src/viewer/viewport.ts
private mats = {
  face: new THREE.MeshStandardMaterial({ color: 0xb0b8c8, metalness: 0.15, roughness: 0.55, … }),   // ふつうの面
  faceHover: new THREE.MeshStandardMaterial({ color: 0xffa040, … }),   // マウスが乗った面（オレンジ）
  faceSel: new THREE.MeshStandardMaterial({ color: 0x3080ff, … }),     // 選択した面
  faceFeat: new THREE.MeshStandardMaterial({ color: 0x40c0a0, … }),    // ツリーで選んだフィーチャーの面（v0.2.0）
  …
};
```

`MeshStandardMaterial` は、金属っぽさ（metalness）やざらつき（roughness）を指定できる、現実に近い見え方の材質です。
`0xb0b8c8` は色の 16 進数表記で、CSS の `#b0b8c8` と同じです。

## 7-3 描く：必要なときだけ描く

```ts
// src/viewer/viewport.ts
const loop = () => {
  requestAnimationFrame(loop);              // 次の画面更新のときに、もう一度 loop を呼んで
  if (this.controls.enabled) this.controls.update();
  if (this.needsRender) {                   // 描き直しが必要なときだけ
    this.needsRender = false;
    this.render();
  }
};
loop();

requestRender() {
  this.needsRender = true;                  // 「描き直して」の印を付けるだけ
}
```

- `requestAnimationFrame(関数)` は、「次に画面を更新するタイミング（1 秒に約 60 回）で、この関数を呼んで」というブラウザの機能です。
  自分の中でもう一度 `requestAnimationFrame(loop)` を呼ぶことで、ずっと繰り返します。
- 毎回描くとパソコン（特にノート PC のバッテリー）に負担がかかるので、**何か変わったときだけ** `needsRender` の印を付けて描いています。
  ハイライトが変わった、カメラが動いた、などのときに `requestRender()` が呼ばれます。

## 7-4 マウスで回す：OrbitControls と、ノート PC への工夫

カメラの回転・移動・ズームには、Three.js に付いている `OrbitControls` を使い、マウスのボタンの割り当てを SOLIDWORKS 風に変えています。

```ts
// src/viewer/viewport.ts
// SolidWorks 風：中ボタンドラッグで回転、右ドラッグ（または Shift+中）で移動、ホイールでズーム
c.mouseButtons = { LEFT: null as any, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };
c.zoomToCursor = true;      // マウスのある場所に向かってズーム
```

左ボタンは「選択」に使うので、回転には割り当てていません。

### タッチパッドの 2 本指スクロールを見分ける

タッチパッドには中ボタンがないので、カタチラボでは「2 本指スクロールで回転」できるようにしています。
ところが、ブラウザから見ると、マウスのホイールもタッチパッドの 2 本指も、同じ `wheel` イベントで届きます。そこで見分ける関数を作っています。

```ts
// src/viewer/viewport.ts
static isTrackpadWheel(ev: { deltaMode: number; deltaX: number; deltaY: number }): boolean {
  if (ev.deltaMode !== 0) return false; // 行・ページ単位はマウスホイール
  // マウスホイールは縦方向だけ・1ノッチで大きく動く（Windows では 100 前後）。
  // トラックパッドは横成分があるか、細かい量で届く。
  return ev.deltaX !== 0 || Math.abs(ev.deltaY) < 50;
}
```

完璧な見分け方はないので、「**横方向の動きがある**」か「**動きが細かい**」ならタッチパッド、と判断しています。
`static` は「クラスの実物を作らなくても `Viewport.isTrackpadWheel(…)` と呼べる関数」という意味で、テストから直接呼びやすくしています。

さらに、2 本指スクロールはブラウザが縦か横の一方向に固定してしまうことがあるため、
**スペースキーを押しながらカーソルを動かすと回転**、という操作も用意しています（`spaceNav`）。
「ユーザーの使っている道具（タッチパッドのノート PC）に合わせて操作を考える」のも、プログラムの大事な仕事です。

## 7-5 クリックした物を見つける：レイキャスト

画面をクリックしたとき、「どの面をクリックしたか」はどうやってわかるのでしょう？
カメラから、クリックした位置に向かって **光線（レイ）を飛ばし、最初に当たった物** を調べます。これを **レイキャスト** と言います。

```ts
// src/viewer/viewport.ts（pick の一部）
pick(ev: { clientX: number; clientY: number }): Pick | null {
  this.raycaster.setFromCamera(this.ndc(ev), this.camera);          // カメラからクリック位置へ光線
  this.raycaster.params.Line.threshold = this.worldPerPixel() * 6;  // 線は 6 ピクセル以内なら当たり
  const cands = [];
  // エッジ（線）
  const hits = this.raycaster.intersectObjects(this.edgeLines, false);
  if (hits[0]) cands.push({ d: hits[0].distance - this.worldPerPixel() * 4, p: { kind: "edge", edge: hits[0].object.userData.edge, … } });
  // 面
  const fh = this.raycaster.intersectObjects(this.faceMeshes, false)[0];
  if (fh) cands.push({ d: fh.distance, p: { kind: "face", face: fh.object.userData.face, … } });
  // 面に隠れたエッジは選ばない
  …
  cands.sort((a, b) => a.d - b.d);       // カメラに近い順に並べて
  return cands[0]?.p ?? null;            // いちばん近いものを返す
}
```

読みどころ：

- `ndc(ev)` … マウスの位置（ピクセル）を、−1〜+1 の座標（**正規化デバイス座標**）に変換しています。Three.js がこの形で受け取るからです。
- 線は太さが 0 なので、ぴったり当てるのは無理です。そこで「6 ピクセル以内なら当たり」としています。
  `worldPerPixel()` は「1 ピクセルが 3D 空間で何 mm か」で、ズームしても同じ感覚で選べるようにしています。
- エッジは面のふちにあるので、面とほぼ同じ距離で当たります。エッジの距離から少し引いて（`- worldPerPixel() * 4`）**エッジを少し優先**しています。
  面の上のエッジを選びたいのに面が選ばれてしまう、を防ぐための調整です。
- `userData` に貼っておいたメモ（7-2 節）から、当たった面の情報を取り出しています。

## 7-6 選択とハイライト

```ts
// src/viewer/viewport.ts（refreshHighlight の一部）
for (const m of this.faceMeshes) {
  const p: Pick = { kind: "face", face: m.userData.face, point: [0, 0, 0], comp: m.userData.comp };
  m.material = this.isSelected(p)
    ? this.mats.faceSel                                    // 選択中 → 選択の色
    : this.hovered && samePick(this.hovered, p)
      ? this.mats.faceHover                                // マウスが乗っている → オレンジ
      : !m.userData.comp && m.userData.face && this.featureFaces.has(m.userData.face.id)
        ? this.mats.faceFeat                               // ツリーで選んだフィーチャーの面 → 淡い主色
        : this.mats.face;                                  // それ以外 → ふつう
}
```

三項演算子（`? :`）を重ねて、**優先順位**（選択 ＞ マウスオーバー ＞ フィーチャーの強調 ＞ ふつう）を表しています。
面ごとにマテリアルを差し替えるだけなので、とても速く切り替わります。

### 細い線を太く見せる

WebGL の仕様で、ふつうの線（`LineBasicMaterial`）は太さを変えられず、いつも 1 ピクセルです。
選択したエッジが見えにくいので、Three.js の追加部品 `LineSegments2` と `LineMaterial` を使って、**太い線を重ねて描いて**います。
スケッチの線（エディタ・スケッチ表示）も同じ部品で描いています。

```ts
const fat = new LineSegments2(g, sel ? this.fatMats.sel : this.fatMats.hover);
fat.renderOrder = 40;      // ほかの物より後で（手前に）描く
```

`LineMaterial` は「画面の大きさ（解像度）」を知らないと太さを計算できないので、ウィンドウの大きさが変わるたびに `resolution` を設定し直しています（`resize()`）。

## 7-7 スケッチを平面に置く：座標変換

スケッチは 2D（x, y）のデータですが、3D 空間の「正面」「右側面」や、モデルの斜めの面の上にあります。
2D の線を 3D の平面の上に置くには、**座標変換**をします。

```ts
// src/viewer/viewport.ts
export function orientToPlane(obj: THREE.Object3D, p: PlaneDef) {
  const x = tv(p.xDir).normalize();          // 平面の X 方向
  const z = tv(p.normal).normalize();        // 平面の向き（法線）
  const y = z.clone().cross(x);              // Y 方向 ＝ 法線 × X方向（外積）
  const m = new THREE.Matrix4().makeBasis(x, y, z).setPosition(tv(p.origin));
  m.decompose(obj.position, obj.quaternion, obj.scale);
}
```

- 平面の定義（`PlaneDef`）は「原点」「X 方向」「法線」でした（第 2 章）。
- **外積**（`cross`）は、2 つの方向の両方に垂直な方向を求める計算です。X 方向と法線から、平面の Y 方向が決まります。
- この 3 つの方向と原点から **変換行列**（`Matrix4`）を作り、物体の位置と向きにします。
  すると、その物体の中に置いた 2D の線（z = 0）が、自動的に 3D の平面の上に乗ります。

v0.2.0 の「スケッチ終了後もスケッチを表示する」機能（`setSketches`）も、スケッチごとに Group を作って `orientToPlane` で平面に置き、
その中に 2D の線分を入れているだけです。

## 7-8 右クリック：ドラッグとクリックを見分ける

v0.2.0 で、ビューの右クリックメニューを追加しました。ところが右ボタンは「ドラッグで画面の移動」にも使っています。
そこで、**押した位置と離した位置を比べて**見分けています。

```ts
// src/viewer/viewport.ts（bindPointer の一部）
dom.addEventListener("pointerdown", (ev) => {
  if (ev.button === 2) this.rightDownAt = { x: ev.clientX, y: ev.clientY };   // 右ボタン（2）を押した位置
  …
});
dom.addEventListener("pointerup", (ev) => {
  if (ev.button === 2 && this.rightDownAt) {
    // 右ボタン：ドラッグなら画面の移動（OrbitControls）、動かさずに離したら右クリックメニュー
    const moved = Math.hypot(ev.clientX - this.rightDownAt.x, ev.clientY - this.rightDownAt.y) > 4;
    this.rightDownAt = null;
    if (!moved && !this.pointerHandler) this.onContext(this.pick(ev), ev);
    return;
  }
  …
});
```

- `ev.button` … 0 が左、1 が中、2 が右ボタン。
- 4 ピクセルより動いていたら「ドラッグ」、そうでなければ「クリック」。左クリックの選択も同じ方法で、回転のドラッグと区別しています。
- `onContext` は Viewport が「右クリックされたよ」と知らせるための **差し込み口**（コールバック）です。
  Viewport 自身は「メニューに何を出すか」を知らず、`App` が `vp.onContext = (p, ev) => …` と中身を入れています（第 3 章のイベントと同じ考え方）。

## 7-9 アニメーション：カメラをなめらかに動かす

標準ビュー（正面・等角など）に切り替えると、カメラがすーっと動きます。

```ts
// src/viewer/viewport.ts（setView の一部）
const dur = 350;                                     // 0.35 秒で動かす
const step = () => {
  const t = Math.min(1, (performance.now() - t0) / dur);         // 0 → 1 に進む時間の割合
  const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;   // 「ゆっくり始まり、ゆっくり止まる」カーブ
  …（e を使って、始めの位置と終わりの位置の間を計算）…
  this.requestRender();
  if (t < 1) requestAnimationFrame(step);           // まだ途中なら、次の画面更新でもう一度
};
step();
```

- `performance.now()` はミリ秒単位の正確な時刻です。
- `e` の式は **イージング**（動きの緩急）と呼ばれ、急に動き出して急に止まるのではなく、自然な動きに見せます。
- カメラの向きは **クォータニオン**の `slerp`（球面補間）で回しています。クォータニオンは第 8 章で説明します。

## まとめ

- Three.js は「シーン・カメラ・レンダラー・物体」の 4 点セット。物体は「形（ジオメトリ）＋材質（マテリアル）」。
- 面ごとに別の Mesh にして、`userData` に面の情報を貼る。マテリアルの差し替えでハイライト。
- クリックした物は **レイキャスト** で探す。線は「何ピクセル以内」で当たりにする。
- 2D のスケッチは、平面の向きから作った **変換行列** で 3D に置く。
- ドラッグとクリックは「押した位置と離した位置の距離」で見分ける。

## やってみよう

1. `src/viewer/viewport.ts` の `faceHover`（マウスが乗った面）の色 `0xffa040` を `0xff4080`（ピンク）に変えてみましょう。
2. `pick` の `this.worldPerPixel() * 6` を `* 20` にすると、エッジがとても選びやすく（選ばれすぎるように）なります。どちらが使いやすいか比べてみましょう。
3. `setView` の `const dur = 350;` を `2000` にすると、標準ビューの切り替えが 2 秒かけてゆっくり動きます。イージングの動きがよく見えます。

---
[← 前：第 6 章](06-kernel.md) ｜ [目次へ](README.md) ｜ [次：第 8 章 アセンブリと歯車 →](08-assembly.md)
