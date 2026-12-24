# What'sNo E2E テスト

バックエンドなしで What'sNo のUIを Playwright 検証するスクリプト集。
Playwright は `../_aa_e2e/node_modules/playwright-core` を共用（Chrome channel 必須）。

## 実行方法

```powershell
# 1. 静的サーバーを my-programming ルートで起動（相対パス ../../solid/... の解決に必要）
cd c:\dev\my-programming
python -m http.server 8765 --bind 127.0.0.1

# 2. 別ターミナルでテスト実行
cd c:\dev\my-programming\_wn_e2e
node compare-e2e.js        # 比較機能フル（選択導線・4モード・ズーム・失敗時エラー表示）
node compare-multipage.js  # 複数ページA4 PDF・モード巡回・フィット/スクロール/ズーム往復
node compare-prod.js       # 本番(space-apps.pages.dev)のデプロイ済みページを直接検証（サーバー不要）
node email-e2e.js          # メール送信導線（iPhone/PC両方でmailto生成・URL長・起動失敗時のフォールバック）
node skill-speed-e2e.js    # スキルバー（検索欄→メーラー自動起動）の待ち時間（AI非依存の即時経路・先読み・AI経路の重ね合わせ）
node unknown-contact-e2e.js # 連絡先に未登録の宛先ポップアップ（報告・その場で登録・登録せず送信・再確認しない）
node manual-annotate-e2e.js # マニュアル編集のサムネ→注釈編集の導線（back/manual_id受け渡し・ステップ差し替え）
node large-upload-e2e.js   # 大容量アップロード（R2直送マルチパート）の分割・リトライ・abort・フォールバック
node manual-thumb-e2e.js   # マニュアルのサムネイル（PDF等をクライアント生成→サーバー保存、生成不可は崩れない）
node align-e2e.js          # 並べる機能（justified layout・ライトボックス・PDF/DXFのサムネ生成）
node responsive-e2e.js     # レスポンシブ（幅を13段振って、文字の潰れ・ボタンの切れ・横スクロールを実測。SHOT=1でshots/resp-*.png）
node mobile-input-zoom-e2e.js # スマホ入力欄の自動ズーム対策（全ページの文字入力欄がタッチ端末で16px以上・PCは元サイズ・横スクロール無し）
node space-pw-email-e2e.js  # Space: 全ロール共通のパスワード変更モーダル（apps.html）と管理画面ユーザー編集でメールがPATCHに載ること
node password-change-sidebar-e2e.js  # SOLID/What'sNo共通: auth.jsがサイドバーに挿入するパスワード変更（standaloneログイン等apps.htmlを経由しない利用者向け）
node tiff-html-preview-e2e.js  # TIFF(Deflate/LZW/G4/複数ページ)とHTML(Shift_JIS/UTF-8・sandboxでスクリプト無効)のプレビュー、ダッシュボード/並べるのTIFFサムネ（fixtures/ を使用）
node handoff-e2e.js         # 手渡し（人に渡す・受け取り箱・渡したもの・通知から受け取り箱・スマホ下部ナビ・ファイル詳細のメニュー）
# ↓ これだけは実API（ローカル solid-api を 8010 で起動）が必要。手順はファイル冒頭
WN_TOKEN='1|xxxx' node folders-pins-e2e.js  # 一覧A案: フォルダー作成・ドラッグ移動・フォルダーごとアップロード・パンくず/戻る・ピン留め・種類チップ・スマホの長押しシートと下部ナビ
node excel-print-unit.js     # ファイル詳細の「印刷」でExcelを印刷用HTMLにする処理（印刷範囲・非表示シート・結合セル・用紙幅に収まるか。SHOT=1でshots/excel-print.*）
node convert-sel-e2e.js      # 一覧の「形式を変換」（JPG/PNG/TIF/PDF/WebP・保存とZIP・同名回避・中止。OUT_DIR=…で変換結果を書き出し、別ソフトで開いて確かめられる）
node model3d-dims-e2e.js   # 3Dモデル(STL/STEP)の寸法（2点を押して寸法・角への吸い付き・直線/X/Y/Z・メモ・保存・図面PDFを横に並べる・スマホ。サーバーはスクリプトが立てる。SHOT=1でshots/model3d-dims-*.png）
node pdf-page-reorder-e2e.js  # PDF全ページ一覧の長押しドラッグ並べ替え（マウス/タッチ・4ページ大表示/7ページ一覧・元に戻す・この順で保存。SHOT=1でshots/reorder-*.png）
node office-password-e2e.js  # パスワード付きOffice（PowerPoint/Excel/Word）のプレビュー（入力欄・誤り・表示・印刷・保存領域に残さない・スマホ。サーバーはスクリプトが立てる。SHOT=1でshots/file-lock-*.png）
```

## 重要な教訓（レスポンシブ 2026-08-27）

- **`justify-content:flex-end` の1行に押し込むと、はみ出しは画面の「左」へ流れる**。
  scrollWidth には出ず、スクロールでも追えない。実際にダッシュボードの下部バーは
  1280px 幅でキャンセルボタンが切れ、`0件選択中` が幅1文字まで潰れて縦書きになっていた。
  受け皿は `flex-wrap: wrap`（行を増やす）＋ 件数側に `flex:0 0 auto; white-space:nowrap`
- **日本語の短いラベルは flex-shrink で1文字幅まで潰れる**。`.btn` のように
  `white-space:nowrap` があるものは min-content が効いて潰れないが、素の span は潰れる。
  「1.2 MB」が「1.2 / MB」に割れるのも同じ原因（ファイルカードの日付/サイズ行）
- **`overflow:hidden` の中のボタンは、はみ出すと押せないまま消える**。
  ファイルカードのダウンロード、ファイル詳細ツールバーの印刷・削除が実際にそうなっていた。
  折り返す（カード）か、帯の中で横スクロールさせる（ツールバー）
- **境目は実測で決める**。`responsive-e2e.js` は1行に収まっている余裕をpxで出す。
  ダッシュボードの下部バーはラベル全文だと1400pxでも余裕27pxしか無く、フォントが違えば
  折り返す ⇒ 短縮ラベルの境目を1499pxにした
- **`position:fixed` の要素は `offsetParent` が null**。「表示されているか」の判定に使うと
  ボトムナビの重なりチェックが永久にPASSする（実際に取りこぼしていた）。
  `getComputedStyle(el).display` で見る
- Knowl のスマホ高さが `100svh - 56px - 60px` とヘッダー実寸(72px)でズレており、
  入力欄と「新しい会話」が16pxボトムナビの下に潜っていた。高さの決め打ちは `var(--header-h)` へ

## 重要な教訓（マニュアルのサムネイル 2026-08-24）

- **サーバーサムネは画像とOfficeだけ**: `/wn/files/{id}/thumb` は PDF/HEIC/動画/DXF に 404 を返す。
  `<img src="${wnThumbUrl(...)}">` を貼るだけの画面ではこれらが永久にアイコンのままになる。
  クライアント生成（`assets/js/wn-thumb.js`）を通してから表示し、生成物は POST で保存し直す
- **IntersectionObserver は display:none の要素で発火しない**: 「サムネが出たときだけ見せる枠」を
  作ると、隠しているせいで永久に解決されないデッドロックになる。非表示の受け皿は監視せず即解決する
- **成功したときだけ差し替える**: `<img>` の onload まではアイコンを残す。差し替えを先にやると
  生成に失敗した種別（xlsx等）で空枠が残る
- 同じ穴が「並べる」(align.html) にもあった。`wnThumbUrl` を直に貼っている画面は全部同じ症状になるので、
  新しい画面を足すときは `wn-thumb.js`（`wnThumbResolve` / `wnThumbSlotHtml`）を通す

## 重要な教訓（並べる機能のjustified layout 2026-08-04）

- **CSS Gridで列幅を固定する限り隙間は消せない**: 縦長と横長が同じ行に並ぶと行の高さが
  最も高いカードに合わせて確保され、低いカードの下に空白が残る。行の構成自体をJSで決める
  justified layout（行内の高さを揃え、幅を縦横比に比例配分してコンテナ幅ちょうどに合わせる）に切り替えた
- **行の高さ上限(clamp)は最終行だけに掛ける**: 途中の行に掛けると幅が足りなくなり右側に空白が残る。
  さらに目標高さの二分探索が「clampで縮んだ偽の総高さ」を見て誤った値に収束していた
- **検証はgridTemplateColumnsではなく実測で**: 「行の右端がコンテナ右端と一致」「行内のカード下端が揃う」
  「サムネ枠の縦横比が元画像と一致」の3点を測れば、レイアウト方式が変わっても意図を検証し続けられる
- **スマホ幅では1行の下限幅を緩める**: PC用の下限(190px)のままだと1行1枚に落ちて延々と縦に伸びる

## 重要な教訓（大容量アップロード 2026-08-03）

- **並列ワーカーの「まとめ取り」は必ず1本に束ねる**: 署名URLをバッチ取得する処理を
  ワーカー3本が同時に叩き、同じ範囲を3回要求していた。in-flight の Promise を共有して抑える
- **後始末は投げっぱなしにしない**: 失敗時の abort を `.catch()` の fire-and-forget で呼ぶと、
  直後に画面遷移されると送信されない。未完了マルチパートは課金対象なので必ず await する
- **ETag が読めないケースを必ずテストする**: R2 の CORS に `ExposeHeaders: ETag` が無いと
  complete できない。モック側で ETag を返さない経路を用意すると本番の設定漏れを事前に検出できる

## 重要な教訓（比較機能 2026-07-18）

- **canvas.cloneNode() は描画内容をコピーしない** → 白紙表示になる。原本を配置するか drawImage でコピーする
- **CSS Grid の 1fr 列には min-width:0 が必要** → ないと大きな canvas の固有幅で列が膨張し max-width:100% が効かない
- **ズーム処理で style.maxWidth を '' にリセットしない** → インラインの max-width:100%（フィット表示）が消えて巨大表示になる
- **E2Eは本番相当のサイズで**: 小さいテスト画像(400px)ではフィット系のバグは検出できない。パネル幅超（3000px級）とA4複数ページを必ず含める
- **失敗時に沈黙させない**: CDN障害・破損ファイルで「スピナー放置」にならないことをテストで保証する（compare-e2e.js テスト6）

## 重要な教訓（メール導線 2026-07-27）

- **PCコンテキストで page.click が一切効かない**: `syncDesktopToken()` が localhost:39876 に失敗すると `whatsno://` へフォールバックし、Chromeの外部プロトコルダイアログが実クリックを飲み込む。`page.route('http://localhost:39876/sync', ...)` を成功で返してから操作する
- **mailto: は実ブラウザで検証できない**（外部ハンドラ任せ）→ `document.createElement` をフックして `<a>.click()` の href を捕捉する。ハンドラ未登録＝実機の「起動しない」状態がそのまま再現できる
- **日本語は %エンコードで1文字9文字**: mailto の長さテストは必ず日本語本文（500字）＋署名で行う。ASCIIだけでは上限に届かない

## 重要な教訓（スキルバーの待ち時間 2026-08-25）

- **待ち時間の犯人はほぼLLMの往復**。Gemini(2.5-flash-lite) は1往復1.6秒前後かかるので、
  「連絡先で宛先が決まる定型の指示ならAIを呼ばない」経路を作るのが唯一の効く手だった（49ms）。
  リンク発行の並列化やキャッシュは効くが、AI待ちが残る限り体感は変わらない
- **速度のE2Eは遅延つきモックで測る**: `wnRunSkill` / `wnCreateSharesBulk` に固定の遅延を入れ、
  「合計 < AI + リンク発行」で重なりを、`aiCalls === 0` でAI未使用を判定する。実時間は環境で揺れるので
  絶対値ではなく**足し算になっていないこと**を条件にする
- **先読みを測るテストは待ち時間の設計に注意**: 入力デバウンス(500ms)＋発行(モック600ms)が終わる前に
  Enterを押すと残りを待たされ、実装は正しいのにFAILする。実際の入力は数秒かかるので、
  テストでも `デバウンス + 発行 + α` 待ってからEnterする
- **未登録宛先のポップアップが送信を止める**: 連絡先に無いアドレスを使うケースでは
  `localStorage['wn_unknown_contact_popup_off']='1'` を入れておかないと mailto が来ずタイムアウトする
  （ポップアップ自体の検証は unknown-contact-e2e.js の担当）

## 共通パターン（メモリ whatsno_ui_testing より）

- `serviceWorkers: 'block'` でコンテキスト作成（SWがpage.routeを無効化するため）
- トークンは `mock-token` プレフィックス（wn-api.jsが401でもログインへ飛ばさない）
- sessionStorage に `space_token` / `space_user` をセット（addInitScript）
- API は `page.route('**/api/wn/**', ...)` でモック。具体的なパスは汎用の**後**に登録（LIFO優先）
