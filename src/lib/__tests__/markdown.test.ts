import { describe, it, expect } from "vitest";
import {
  parseMarkdownDocument,
  serializeFrontmatter,
} from "@/lib/frontmatter";
import {
  buildBackCoverHtml,
  buildCoverHtml,
  compileMarkdownToHtml,
  preCompositeCoverImages,
  resolveAssetSrc,
  sanitizeImageUrl,
} from "@/lib/markdown";

describe("compileMarkdownToHtml", () => {
  it("sanitizes dangerous HTML tags, event handlers, and protocols", async () => {
    const md = `---
title: "XSS Test"
cover: false
toc: false
back_cover: false
---

<script>alert("xss")</script>
<img src="https://example.com/a.png" onerror="alert(1)" />
<svg onload="alert(1)"><script>alert(2)</script></svg>
<iframe src="javascript:alert(1)"></iframe>
<object data="javascript:alert(1)"></object>
<style>body { display: none; }</style>
<form><button formaction="javascript:alert(1)">click</button></form>

[bad-js](javascript:alert(1))
[bad-data](data:text/html,<script>alert(1)</script>)
<a href="vbscript:msgbox(1)">vb</a>
`;
    const compiled = await compileMarkdownToHtml(md);
    expect(compiled.html).not.toContain("<script");
    expect(compiled.html).not.toContain("onerror");
    expect(compiled.html).not.toContain("onload");
    expect(compiled.html).not.toContain("<iframe");
    expect(compiled.html).not.toContain("<object");
    expect(compiled.html).not.toContain("<style");
    expect(compiled.html).not.toContain("<form");
    expect(compiled.html).not.toContain("formaction");
    expect(compiled.html).not.toContain("javascript:");
    expect(compiled.html).not.toContain("vbscript:");
    expect(compiled.html).not.toContain("data:text/html");
  });

  it("strips arbitrary style and class attributes to prevent UI spoofing while preserving allowed features", async () => {
    const md = `---
title: "Whitelist Test"
cover: false
toc: false
back_cover: false
footnote_placement: endnote
---

<div class="fixed inset-0 z-50 bg-black">spoof</div>
<table><tr><td style="position:fixed;inset:0;background:url(https://evil.example/a)" align="center">cell</td></tr></table>
<a id="page-1" name="body" href="https://example.com">link</a>

<!-- pagebreak -->

| 左 | 中央 |
| :--- | :---: |
| A | B |

数式 $x^2 + y^2 = z^2$ と footnote[^1]

[^1]: 脚注テキスト
`;
    const compiled = await compileMarkdownToHtml(md);

    // 任意 class / style は除去
    expect(compiled.html).not.toContain("fixed inset-0");
    expect(compiled.html).not.toContain("position:fixed");
    expect(compiled.html).not.toContain("evil.example");

    // DOM Clobbering 防御: ユーザー HTML の id/name には user-content- が付与される
    expect(compiled.html).toContain('id="user-content-page-1"');
    expect(compiled.html).toContain('name="user-content-body"');
    expect(compiled.html).not.toContain('id="page-1"');

    // 正当な機能は維持される
    expect(compiled.html).toContain('<div class="page-break"></div>');
    expect(compiled.html).toContain('<th align="center">中央</th>');
    expect(compiled.html).toContain('class="katex"');
    expect(compiled.html).toContain('href="#user-content-fn-1"');
    expect(compiled.html).toContain('id="user-content-fn-1"');
    expect(compiled.html).not.toContain("user-content-user-content-");
  });

  it("validates image data URIs and rejects malicious data:text/html, SVG scripts, and frontmatter javascript URLs", async () => {
    const maliciousSvgBase64 = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>'
    ).toString("base64");
    const safeSvgBase64 = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#0284c7"/></svg>'
    ).toString("base64");
    const safePng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    const md = `---
title: "Image Security"
cover: true
toc: false
back_cover: true
logo: "javascript:alert(1)"
cover_image: "data:text/html,<script>alert(1)</script>"
back_cover_image: "data:image/svg+xml;base64,${maliciousSvgBase64}"
---

<img src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==" alt="bad-html" />
<img src="data:image/svg+xml;base64,${maliciousSvgBase64}" alt="bad-svg" />
<img src="data:image/svg+xml;base64,${safeSvgBase64}" alt="ok-svg" />
<img src="${safePng}" alt="ok-png" />
<img src="asset:img_1" alt="ok-asset" />
`;

    const compiled = await compileMarkdownToHtml(md, {
      "asset:img_1": safePng,
    });

    expect(compiled.html).not.toContain("javascript:");
    expect(compiled.html).not.toContain("data:text/html");
    expect(compiled.html).not.toContain(maliciousSvgBase64);
    expect(compiled.html).not.toContain("cover-logo");
    expect(compiled.html).not.toContain("cover-bg-img");
    expect(compiled.html).not.toContain("backcover-bg-img");

    // 安全な画像 Data URI と解決済みアセットは維持される
    expect(compiled.html).toContain(`src="data:image/svg+xml;base64,${safeSvgBase64}"`);
    expect(compiled.html).toContain(`src="${safePng}"`);

    // ヘルパー直接検証
    expect(sanitizeImageUrl("javascript:alert(1)")).toBe("");
    expect(sanitizeImageUrl("data:image/svg+xml,<svg><animate attributeName='href' to='javascript:alert(1)'/></svg>")).toBe("");
    expect(resolveAssetSrc("javascript:alert(1)", {})).toBe("");
  });

  it("renders inline badges outside code blocks and links heading highlights + TOC badges", async () => {
    const md = `---
title: "診断レポート"
cover: false
toc: true
back_cover: false
heading_highlight: "tinted"
---

## :Critical: 認証バイパス

本文中の \`:Critical:\` は変換しない。通常テキストの :High: は変換する。

## 手動ハイライト <!-- hl: info -->
`;
    const compiled = await compileMarkdownToHtml(md);

    expect(compiled.html).toContain('class="doc-hl-custom doc-hl-critical"');
    expect(compiled.html).toContain('class="doc-hl-custom doc-hl-info"');
    expect(compiled.html).not.toContain("<!-- hl:");
    expect(compiled.html).toContain("<code>:Critical:</code>");
    expect(compiled.html).toContain(
      '<span class="doc-badge doc-badge-high">High</span>'
    );
    expect(compiled.html).toContain(
      '<span class="toc-text"><span class="doc-badge doc-badge-critical">Critical</span> 認証バイパス</span>'
    );
  });

  it("excludes chapter cover h1 from heading highlight and supports manual line breaks in cover title", async () => {
    const md = `---
title: "第1四半期\\nセキュリティレポート"
cover: true
toc: false
back_cover: false
---

<!-- chapter -->
# 第1章 概要
<!-- /chapter -->
`;
    const compiled = await compileMarkdownToHtml(md);
    expect(compiled.html).toContain("第1四半期<br />セキュリティレポート");
    expect(compiled.html).toContain('<section class="doc-chapter-cover">');
    expect(compiled.html).not.toContain("doc-hl-custom");
  });

  it("renders colorbar directives as accessible Flexbox figures while ignoring code blocks and sanitizing malicious input", async () => {
    const md = `---
title: "サマリーレポート"
cover: false
toc: false
back_cover: false
---

<!-- colorbar: Critical=10, High=20, Medium=30, Low=40 -->

インラインコード \`<!-- colorbar: A=1, B=2 -->\` は変換しない。

\`\`\`md
<!-- colorbar: CodeBlock=100 -->
\`\`\`

<!-- colorbar: <script>alert(1)</script>=10(red;expression(1)), Safe=10 -->
<!-- colorbar: " onmouseover="alert(1)=5, Clean=5 -->
<div data-colorbar="Injected=5, Other=5" onclick="alert(1)" style="position:fixed"></div>
<!-- colorbar: ZeroA=0, ZeroB=0 -->
<!-- colorbar: invalid-only -->
`;
    const compiled = await compileMarkdownToHtml(md);

    // 通常のカラーバー描画
    expect(compiled.html).toContain('<figure class="doc-colorbar"');
    expect(compiled.html).toContain('class="doc-colorbar-track"');
    expect(compiled.html).toContain("width: 10%; background-color: #9f1239;");
    expect(compiled.html).toContain("width: 20%; background-color: #ea580c;");
    expect(compiled.html).toContain("width: 30%; background-color: #d97706;");
    expect(compiled.html).toContain("width: 40%; background-color: #16a34a;");
    expect(compiled.html).toContain("計 100");
    expect(compiled.html).toContain("Critical");
    expect(compiled.html).toContain("10 (10%)");

    // コードブロック・インラインコード内は非変換
    expect(compiled.html).toContain(
      "<code>&#x3C;!-- colorbar: A=1, B=2 --></code>"
    );
    expect(compiled.html).toContain("CodeBlock=100");
    expect(compiled.html).not.toContain('aria-label="CodeBlock');

    // XSS・属性インジェクションの抑止（凡例テキストはエスケープされ、属性脱出・イベントハンドラは不可）
    expect(compiled.html).toContain(
      '<span class="doc-colorbar-legend-label">&#x3C;script>alert(1)&#x3C;/script></span>'
    );
    expect(compiled.html).toContain("&#x22; onmouseover=&#x22;alert(1)");
    expect(compiled.html).not.toContain(' onmouseover="alert(1)"');
    expect(compiled.html).not.toContain("expression(1)");
    expect(compiled.html).not.toContain("onclick");
    expect(compiled.html).not.toContain("position:fixed");

    // 全項目 0 件と不正記法の安全な処理
    expect(compiled.html).toContain('class="doc-colorbar-empty"');
    expect(compiled.html).not.toContain("NaN%");
    expect(compiled.html).not.toContain("data-colorbar");
  });

  it("renders all 7 callout types (including CAUTION, SUMMARY/ABSTRACT, SUCCESS) with default English labels and custom titles", async () => {
    const md = `---
title: "コールアウト検証"
cover: false
toc: false
back_cover: false
---

> [!NOTE]
> デフォルトノート

> [!WARNING]
> デフォルト警告

> [!TIP]
> デフォルトヒント

> [!IMPORTANT]
> デフォルト重要

> [!CAUTION]
> 危険な操作です

> [!SUMMARY]
> 要約テキスト

> [!abstract]
> ABSTRACT エイリアス

> [!SUCCESS]
> すべての基準に適合

> [!CAUTION] コーション
> カタカナタイトル本文

> [!NOTE] **重要**な \`config.yml\` 補足
> インライン記法入りタイトルの本文

> [!SUCCESS] サクセス

> [!SUMMARY] サマリー
>
> 空行区切りの本文

> [!NOTE] <script>alert(1)</script> 安全タイトル
> XSS 検証本文

> 通常の引用文

> [!NOTE]nospace
> マーカー直後に空白なし

> [!UNKNOWN] 未対応
> 未対応タイプ
`;
    const compiled = await compileMarkdownToHtml(md);

    // 全 7 種のクラスとデフォルト英語ラベル（タイトル省略時）
    expect(compiled.html).toContain(
      '<div class="callout callout-note"><div class="callout-title">NOTE</div>'
    );
    expect(compiled.html).toContain(
      '<div class="callout callout-warning"><div class="callout-title">WARNING</div>'
    );
    expect(compiled.html).toContain(
      '<div class="callout callout-tip"><div class="callout-title">TIP</div>'
    );
    expect(compiled.html).toContain(
      '<div class="callout callout-important"><div class="callout-title">IMPORTANT</div>'
    );
    expect(compiled.html).toContain(
      '<div class="callout callout-caution"><div class="callout-title">CAUTION</div>'
    );
    expect(compiled.html).toContain(
      '<div class="callout callout-summary"><div class="callout-title">SUMMARY</div>'
    );
    expect(compiled.html).toContain("ABSTRACT エイリアス");
    expect(compiled.html).toContain(
      '<div class="callout callout-success"><div class="callout-title">SUCCESS</div>'
    );

    // カタカナカスタムタイトル
    expect(compiled.html).toContain(
      '<div class="callout callout-caution"><div class="callout-title">コーション</div><div class="callout-body">\n<p>カタカナタイトル本文</p>\n</div></div>'
    );

    // インライン記法を含むカスタムタイトルが本文に漏れないこと
    expect(compiled.html).toContain(
      '<div class="callout-title"><strong>重要</strong>な <code>config.yml</code> 補足</div><div class="callout-body">\n<p>インライン記法入りタイトルの本文</p>\n</div>'
    );

    // タイトルのみコールアウトは空の callout-body を出力しないこと
    expect(compiled.html).toContain(
      '<div class="callout callout-success"><div class="callout-title">サクセス</div></div>'
    );

    // 空行区切りの本文
    expect(compiled.html).toContain(
      '<div class="callout callout-summary"><div class="callout-title">サマリー</div><div class="callout-body">\n\n<p>空行区切りの本文</p>\n</div></div>'
    );

    // カスタムタイトル内の XSS サニタイズ
    expect(compiled.html).not.toContain("<script");
    expect(compiled.html).toContain(
      '<div class="callout-title">安全タイトル</div>'
    );

    // 通常引用・不正マーカーは blockquote のまま維持されること
    expect(compiled.html).toContain("<blockquote>\n<p>通常の引用文</p>\n</blockquote>");
    expect(compiled.html).toContain("<blockquote>\n<p>[!NOTE]nospace");
    expect(compiled.html).toContain("<blockquote>\n<p>[!UNKNOWN] 未対応");
  });

  it("renders card blocks with 2-4 column CSS Grid, explicit column override, code block protection, and XSS sanitization", async () => {
    const md = `---
title: "KPIレポート"
cover: false
toc: false
back_cover: false
---

<!-- cards -->
- 検出総数 | 42件 | 前回比 -8件
- Critical | 3件 | 要即時対応 | critical
- 適合率 | 92.5% | 目標 90%以上 | success
- カスタム | A | 総合評価 | #0284c7
<!-- /cards -->

<!-- cards: 2 -->
- 項目A | 10
- 項目B | 20
- 項目C | 30
<!-- /cards -->

インライン \`<!-- cards -->\` は変換しない。

\`\`\`md
<!-- cards -->
- CodeBlock | 999
<!-- /cards -->
\`\`\`

<!-- cards -->
- <script>alert(1)</script> | 10 | 説明 | red;expression(1)
<!-- /cards -->

<!-- cards -->
<!-- /cards -->
`;
    const compiled = await compileMarkdownToHtml(md);

    // 4枚自動レイアウト（4列）とセマンティック／カスタム色
    expect(compiled.html).toContain('<div class="doc-cards doc-cards-cols-4">');
    expect(compiled.html).toContain('<div class="doc-card-label">検出総数</div>');
    expect(compiled.html).toContain('<div class="doc-card-value">42件</div>');
    expect(compiled.html).toContain('<div class="doc-card-note">前回比 -8件</div>');
    expect(compiled.html).toContain('class="doc-card doc-card-accent-critical"');
    expect(compiled.html).toContain('class="doc-card doc-card-accent-success"');
    expect(compiled.html).toContain('style="--card-accent: #0284c7;"');

    // 明示列指定（2列）
    expect(compiled.html).toContain('<div class="doc-cards doc-cards-cols-2">');

    // コードブロック・インラインコード非変換
    expect(compiled.html).toContain("<code>&#x3C;!-- cards --></code>");
    expect(compiled.html).toContain("CodeBlock | 999");

    // XSS サニタイズと不正色拒否、孤立・空マーカーの除去
    expect(compiled.html).not.toContain("<script");
    expect(compiled.html).not.toContain("expression(1)");
    expect(compiled.html).not.toContain("data-cards-marker");
  });

  it("renders pure SVG pie and donut charts with title, legend, code-block protection, and XSS sanitization", async () => {
    const md = `---
title: "SVGグラフ検証"
cover: false
toc: false
back_cover: false
---

<!-- donut(深刻度別件数): Critical=10, High=20, Medium=30, Low=40 -->

<!-- pie: 完了=100 -->

<!-- donut: ZeroA=0, ZeroB=0 -->

インライン \`<!-- pie: A=1, B=2 -->\` は変換しない。

\`\`\`md
<!-- donut: CodeBlock=100 -->
\`\`\`

<!-- pie: <script>alert(1)</script>=10(red;expression(1)), Safe=10 -->
<div data-chart-kind="donut" data-chart-spec="Raw=5" onclick="alert(1)" style="position:fixed"></div>
<!-- pie: invalid-only -->
`;
    const compiled = await compileMarkdownToHtml(md);

    // ドーナツグラフ（タイトル・SVG viewBox・path・中央合計・凡例）
    expect(compiled.html).toContain('class="doc-chart doc-chart-donut"');
    expect(compiled.html).toContain('<div class="doc-chart-title">深刻度別件数</div>');
    expect(compiled.html).toContain('<svg class="doc-chart-svg" viewBox="0 0 200 200"');
    expect(compiled.html).toContain('fill="#9f1239"');
    expect(compiled.html).toContain('stroke-width="1.5"');
    expect(compiled.html).toContain('text-anchor="middle"');
    expect(compiled.html).toContain(">100</text>");
    expect(compiled.html).toContain(">合計</text>");
    expect(compiled.html).toContain("10 (10%)");

    // 単一 100% 円グラフは <circle> で描画される
    expect(compiled.html).toContain('class="doc-chart doc-chart-pie"');
    expect(compiled.html).toContain('<circle cx="100" cy="100" r="86" fill="#059669"></circle>');

    // 全件 0 件も NaN なしでニュートラルリング描画
    expect(compiled.html).toContain('stroke="#e2e8f0"');
    expect(compiled.html).not.toContain("NaN");

    // コードブロック・インラインコードは非変換
    expect(compiled.html).toContain("<code>&#x3C;!-- pie: A=1, B=2 --></code>");
    expect(compiled.html).toContain("CodeBlock=100");

    // XSS・属性インジェクション・不正色拒否・無効データ除去
    expect(compiled.html).toContain(
      '<span class="doc-chart-legend-label">&#x3C;script>alert(1)&#x3C;/script></span>'
    );
    expect(compiled.html).not.toContain("expression(1)");
    expect(compiled.html).not.toContain("onclick");
    expect(compiled.html).not.toContain("position:fixed");
    expect(compiled.html).not.toContain("data-chart-spec");
  });

  it("preserves pagebreak and newpage directives literally inside callouts, inline code, and code blocks (#41)", async () => {
    const md = `---
title: "ディレクティブ保護検証"
cover: false
toc: false
back_cover: false
---

> [!TIP]
> \`<!-- pagebreak -->\` または \`\\newpage\` を記述することで、任意の箇所で強制改ページを実行できます。

> [!NOTE]
> <!-- pagebreak -->
> コールアウト内の生コメントも改ページにしない。

\`\`\`md
<!-- pagebreak -->
\\newpage
<!-- chapter -->
<!-- hl: info -->
\`\`\`

通常本文の直後

\\newpage

次のページ
`;
    const compiled = await compileMarkdownToHtml(md);

    // コールアウト内のインラインコードはリテラル表示され、コールアウトが壊れないこと
    expect(compiled.html).toContain(
      '<div class="callout callout-tip"><div class="callout-title">TIP</div><div class="callout-body">\n<p><code>&#x3C;!-- pagebreak --></code> または <code>\\newpage</code> を記述することで、任意の箇所で強制改ページを実行できます。</p>\n</div></div>'
    );

    // コールアウト内の生 <!-- pagebreak --> も改ページに変換されずコールアウト構造を維持
    expect(compiled.html).toContain("コールアウト内の生コメントも改ページにしない。");

    // コードブロック内のディレクティブもリテラルとして保持
    expect(compiled.html).toContain("&#x3C;!-- pagebreak -->");
    expect(compiled.html).toContain("\\newpage");
    expect(compiled.html).toContain("&#x3C;!-- chapter -->");
    expect(compiled.html).toContain("&#x3C;!-- hl: info -->");

    // 通常の \newpage はちょうど 1 回だけ <div class="page-break"></div> になること
    const pageBreakMatches = compiled.html.match(/<div class="page-break"><\/div>/g) || [];
    expect(pageBreakMatches).toHaveLength(1);
  });

  it("renders unresolved asset: images as placeholders preserving dimensions while escaping text (#25)", async () => {
    const safePng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const md = `---
title: "プレースホルダ検証"
cover: false
toc: false
back_cover: false
---

![アーキテクチャ図](asset:arch.png)

<img src="asset:sized.png" alt="サイズ指定" width="320" height="180" />

<img src="asset:bad_dim.png" alt="不正寸法" width="100px;background:red" />

![解決済み](asset:ok.png)
`;
    const compiled = await compileMarkdownToHtml(md, {
      "asset:ok.png": safePng,
    });

    expect(compiled.html).toContain('class="doc-asset-placeholder"');
    expect(compiled.html).toContain('data-asset-key="asset:arch.png"');
    expect(compiled.html).toContain(
      '<span class="doc-asset-placeholder-name">arch.png</span>'
    );
    expect(compiled.html).toContain("画像をドロップして復元");
    expect(compiled.html).toContain("doc-asset-placeholder-icon");

    // width / height 属性を引き継ぐこと
    expect(compiled.html).toContain('data-asset-key="asset:sized.png"');
    expect(compiled.html).toContain('style="width: 320px; height: 180px;"');

    // 不正な寸法指定は style に混入しないこと
    expect(compiled.html).toContain('data-asset-key="asset:bad_dim.png"');
    expect(compiled.html).not.toContain("background:red");

    // 解決済みアセットは通常の <img> として描画されること
    expect(compiled.html).toContain(`<img src="${safePng}" alt="解決済み">`);
    expect(compiled.html).not.toContain('data-asset-key="asset:ok.png"');
  });

  it("extracts block-level unresolved asset placeholders out of <p> to avoid Paged.js inline-flex fragmentation loops while keeping small inline icons inline (#25)", async () => {
    const md = `---
title: "ブロック分離検証"
cover: false
toc: false
back_cover: false
---

手順1の説明です。
![図1](asset:step1.png)
手順2の説明です。
![図2](asset:step2.png)

小さなアイコン <img src="asset:icon.png" width="20" height="20" /> を文中に埋め込みます。

| 列A | 列B |
| --- | --- |
| 証跡 | ![表内](asset:cell.png) |
`;
    const compiled = await compileMarkdownToHtml(md);

    // 段落内の通常プレースホルダは <p> を分割してブロック <figure> として独立出力されること
    expect(compiled.html).toContain("<p>手順1の説明です。</p>");
    expect(compiled.html).toContain("<p>手順2の説明です。</p>");
    expect(compiled.html).toContain(
      '<figure class="doc-asset-placeholder" data-asset-key="asset:step1.png"'
    );
    expect(compiled.html).toContain(
      '<figure class="doc-asset-placeholder" data-asset-key="asset:step2.png"'
    );
    expect(compiled.html).not.toContain("<p><figure");
    expect(compiled.html).not.toContain("</figure></p>");

    // 明示的に小さいインライン寸法の画像は文中に inline <span> として維持されること
    expect(compiled.html).toContain(
      '<span class="doc-asset-placeholder doc-asset-placeholder-inline" data-asset-key="asset:icon.png"'
    );

    // テーブルセル内も妥当なインライン要素として出力されること
    expect(compiled.html).toContain(
      '<td><span class="doc-asset-placeholder doc-asset-placeholder-inline" data-asset-key="asset:cell.png"'
    );
  });

  it("omits stray whitespace text nodes before named-page sections such as doc-backcover", async () => {
    const md = `---
title: "裏表紙テスト"
cover: true
toc: false
back_cover: true
back_cover_text: |-
  株式会社サンプル
  東京都千代田区1-1
---

# 本文

テスト段落です。
`;
    const compiled = await compileMarkdownToHtml(md);

    expect(compiled.html).toContain('</main><section class="doc-backcover"');
    expect(compiled.html).not.toMatch(/<\/main>\s+<section class="doc-backcover"/);
    expect(compiled.html).toContain('<p class="backcover-text">');
  });

  it("applies validated column widths to tables via <!-- col-widths: ... --> with colgroup and th widths while ignoring code blocks and XSS payloads (#62)", async () => {
    const md = `---
title: "列幅テスト"
cover: false
toc: false
back_cover: false
---

<!-- col-widths: 15, 30, 55 -->
| ID | 項目名 | 説明 |
| :--- | :--- | ---: |
| 1 | 認証 | 詳細 |

<!-- col-widths: 1:3 -->
| キー | 値 |
| --- | --- |
| A | B |

| 通常1 | 通常2 |
| --- | --- |
| x | y |

<!-- col-widths: 20; background:url(javascript:alert(1)), 80 -->
| 攻撃1 | 攻撃2 |
| --- | --- |
| a | b |

\`\`\`markdown
<!-- col-widths: 10, 90 -->
| コード表1 | コード表2 |
| --- | --- |
| 1 | 2 |
\`\`\`
`;
    const compiled = await compileMarkdownToHtml(md);

    // 1. 3列表: doc-table-fixed-cols + colgroup + th width
    expect(compiled.html).toContain('<table class="doc-table-fixed-cols">');
    expect(compiled.html).toContain(
      '<colgroup><col style="width: 15%;"><col style="width: 30%;"><col style="width: 55%;"></colgroup>'
    );
    expect(compiled.html).toContain('<th align="left" style="width: 15%;">ID</th>');
    expect(compiled.html).toContain('<th align="left" style="width: 30%;">項目名</th>');
    expect(compiled.html).toContain('<th align="right" style="width: 55%;">説明</th>');

    // 2. 比率記法 (1:3 -> 25%, 75%)
    expect(compiled.html).toContain(
      '<colgroup><col style="width: 25%;"><col style="width: 75%;"></colgroup>'
    );

    // 3. 通常テーブルは自動幅のまま（fixed-cols なし）
    expect(compiled.html).toContain("<table>\n<thead>\n<tr>\n<th>通常1</th>");

    // 4. 不正・XSS混入のディレクティブは拒否され style に一切混入しない
    expect(compiled.html).not.toContain("javascript:");
    expect(compiled.html).not.toContain("data-col-widths");
    expect(compiled.html).toContain("<table>\n<thead>\n<tr>\n<th>攻撃1</th>");

    // 5. コードブロック内はリテラル維持
    expect(compiled.html).toContain("col-widths: 10, 90");
  });

  it("applies column width styles to all tbody rows so page-split tables keep fixed widths (#86)", async () => {
    const md = `---
title: "改ページテーブル列幅テスト"
cover: false
toc: false
back_cover: false
---

<!-- col-widths: 15, 30, 55 -->
| ID | 項目名 | 説明 |
| :--- | :--- | ---: |
| 1 | 認証 | 1行目の説明 |
| 2 | 認可 | 2行目の説明 |
| 3 | 監査 | 3行目の説明 |
`;
    const compiled = await compileMarkdownToHtml(md);

    expect(compiled.html).toContain(
      '<colgroup><col style="width: 15%;"><col style="width: 30%;"><col style="width: 55%;"></colgroup>'
    );
    expect(compiled.html).toContain('<th align="left" style="width: 15%;">ID</th>');
    expect(compiled.html).toContain('<td align="left" style="width: 15%;">1</td>');
    expect(compiled.html).toContain('<td align="left" style="width: 30%;">認証</td>');
    expect(compiled.html).toContain('<td align="right" style="width: 55%;">1行目の説明</td>');
    expect(compiled.html).toContain('<td align="left" style="width: 15%;">2</td>');
    expect(compiled.html).toContain('<td align="left" style="width: 30%;">認可</td>');
    expect(compiled.html).toContain('<td align="right" style="width: 55%;">2行目の説明</td>');
    expect(compiled.html).toContain('<td align="left" style="width: 15%;">3</td>');
    expect(compiled.html).toContain('<td align="left" style="width: 30%;">監査</td>');
    expect(compiled.html).toContain('<td align="right" style="width: 55%;">3行目の説明</td>');
  });

  it("keeps HTML unchanged without .doc-zone wrappers when no zone directives are present (#160)", async () => {
    const md = `---
title: "通常文書"
cover: false
toc: false
back_cover: false
---

# 第1章

本文です。
`;
    const compiled = await compileMarkdownToHtml(md);

    expect(compiled.html).not.toContain("doc-zone");
    expect(compiled.zones).toHaveLength(1);
    expect(compiled.zones?.[0].zone).toBe("main");
    expect(compiled.zones?.[0].directiveLine).toBeNull();
  });

  it("wraps front/main/back zones in named section containers, deduplicates heading IDs, and collects TOC in order (#160)", async () => {
    const md = `---
title: "ゾーン文書"
cover: false
toc: true
back_cover: false
---

# 概要

序文テキスト。

<!-- mainmatter -->
# 概要

本文テキスト。

<!-- backmatter -->
# 付録A

付録テキスト。
`;
    const compiled = await compileMarkdownToHtml(md);

    expect(compiled.zones?.map((z) => z.zone)).toEqual(["front", "main", "back"]);
    expect(compiled.html).toContain('<section class="doc-zone doc-zone-front" data-doc-zone="front">');
    expect(compiled.html).toContain('<section class="doc-zone doc-zone-main" data-doc-zone="main">');
    expect(compiled.html).toContain('<section class="doc-zone doc-zone-back" data-doc-zone="back">');
    expect(compiled.html).not.toContain("doc-frontmatter");
    expect(compiled.html).not.toContain("<!-- mainmatter -->");
    expect(compiled.tocEntries.map((e) => e.text)).toEqual(["概要", "概要", "付録A"]);
    expect(compiled.tocEntries[0].id).not.toBe(compiled.tocEntries[1].id);
  });

  it("marks TOC nav with data-doc-zone='front' only when explicit zone directives are present (#162)", async () => {
    const withZones = await compileMarkdownToHtml(`---
title: "ゾーンあり"
cover: false
toc: true
back_cover: false
---

# 序文

<!-- mainmatter -->
# 本文
`);
    expect(withZones.html).toContain('<nav class="doc-toc" data-doc-zone="front" aria-label="目次">');
    expect(withZones.html.indexOf('class="doc-toc"')).toBeLessThan(
      withZones.html.indexOf('<main class="doc-body">')
    );

    const withoutZones = await compileMarkdownToHtml(`---
title: "ゾーンなし"
cover: false
toc: true
back_cover: false
---

# 本文
`);
    expect(withoutZones.html).toContain('<nav class="doc-toc" aria-label="目次">');
    expect(withoutZones.html).not.toContain('data-doc-zone="front"');
  });

  it("wraps highlighted and plain code block lines in .code-line spans without affecting inline code (#187)", async () => {
    const extractCodeBlockLines = (html: string) => {
      const match = html.match(/<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/);
      expect(match).not.toBeNull();
      const codeInnerHtml = match![1];
      expect(codeInnerHtml).not.toContain("\n");
      expect(codeInnerHtml.startsWith('<span class="code-line">')).toBe(true);
      expect(codeInnerHtml.endsWith("</span>")).toBe(true);
      const chunks = codeInnerHtml.split('<span class="code-line">').slice(1);
      const lineHtmls = chunks.map((chunk) => {
        expect(chunk.endsWith("</span>")).toBe(true);
        return chunk.slice(0, -"</span>".length);
      });
      const lineTexts = lineHtmls.map((line) => line.replace(/<[^>]+>/g, ""));
      return { codeInnerHtml, lineHtmls, lineTexts };
    };

    // 1. インデント付き複数行コード + インラインコード混在
    const indentedMd = `---
title: "コード行分割テスト"
cover: false
toc: false
back_cover: false
---

本文中のインライン \`const inlineOnly = 1;\` は影響しない。

\`\`\`ts
function greet(name: string) {
  const message = \`Hello, \${name}!\`;
  if (name) {
    return message;
  }
}
\`\`\`
`;
    const indented = await compileMarkdownToHtml(indentedMd);
    const indentedLines = extractCodeBlockLines(indented.html);
    expect(indentedLines.lineTexts).toEqual([
      "function greet(name: string) {",
      "  const message = `Hello, ${name}!`;",
      "  if (name) {",
      "    return message;",
      "  }",
      "}",
    ]);
    expect(indentedLines.lineHtmls[0]).toContain("hljs-keyword");
    expect(indented.html).toContain(
      "<p>本文中のインライン <code>const inlineOnly = 1;</code> は影響しない。</p>"
    );

    // 2. 空行を含むコードブロック
    const blankLineMd = `---
title: "空行コードテスト"
cover: false
toc: false
back_cover: false
---

\`\`\`ts
const a = 1;

  const b = 2;
\`\`\`
`;
    const blankLine = await compileMarkdownToHtml(blankLineMd);
    const blankLines = extractCodeBlockLines(blankLine.html);
    expect(blankLines.lineTexts).toEqual([
      "const a = 1;",
      "",
      "  const b = 2;",
    ]);
    expect(blankLines.lineHtmls[1]).toBe("");

    // 3. 複数行ブロックコメントおよび複数行テンプレートリテラルを含むコード
    const multilineSpanMd = `---
title: "複数行span分割テスト"
cover: false
toc: false
back_cover: false
---

\`\`\`ts
/**
 * 1行目コメント
 * 2行目コメント
 */
const tpl = \`first
  \${value}
last\`;
\`\`\`
`;
    const multilineSpan = await compileMarkdownToHtml(multilineSpanMd);
    const multilineLines = extractCodeBlockLines(multilineSpan.html);
    expect(multilineLines.lineTexts).toEqual([
      "/**",
      " * 1行目コメント",
      " * 2行目コメント",
      " */",
      "const tpl = `first",
      "  ${value}",
      "last`;",
    ]);
    expect(multilineLines.lineHtmls[0]).toContain("hljs-comment");
    expect(multilineLines.lineHtmls[1]).toContain("hljs-comment");
    expect(multilineLines.lineHtmls[2]).toContain("hljs-comment");
    expect(multilineLines.lineHtmls[3]).toContain("hljs-comment");
    expect(multilineLines.lineHtmls[4]).toContain("hljs-string");
    expect(multilineLines.lineHtmls[5]).toContain("hljs-string");
    expect(multilineLines.lineHtmls[6]).toContain("hljs-string");

    // 4. 言語指定なしコードブロックもインデントを保持して行分割されること
    const plainMd = `---
title: "プレーンコードテスト"
cover: false
toc: false
back_cover: false
---

\`\`\`
line1
  indented
\`\`\`
`;
    const plain = await compileMarkdownToHtml(plainMd);
    const plainLines = extractCodeBlockLines(plain.html);
    expect(plainLines.lineTexts).toEqual(["line1", "  indented"]);
  });

  it("renders findings status badges (English/Japanese, case-insensitive) without breaking existing badges", async () => {
    const md = `---
title: "Findings Status Badges"
cover: false
toc: true
back_cover: false
---

## :Open: 未修正の指摘

EN: :Open: :In Progress: :Awaiting Retest: :Fixed: :Partially Fixed: :Risk Accepted: :Not Retested:

JA: :未対応: :対応中: :再テスト待ち: :修正済み: :部分的に修正: :リスク受容: :再テスト未実施:

CASE: :open: :OPEN: :in progress: :AWAITING RETEST: :fixed: :partially fixed: :RISK ACCEPTED: :not retested:

EXISTING: :Critical: :緊急: :High: :高: :Medium: :中: :Low: :低: :Info: :参考: :Scoping: :Active: :Draft: :Final: :Closed:

CODE: \`:Open:\` \`:未対応:\`
`;
    const compiled = await compileMarkdownToHtml(md);

    // 7種のfindingsステータス（英語）
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-open">Open</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-in-progress">In Progress</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-awaiting-retest">Awaiting Retest</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-fixed">Fixed</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-partially-fixed">Partially Fixed</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-risk-accepted">Risk Accepted</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-not-retested">Not Retested</span>');

    // 7種のfindingsステータス（日本語）
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-open">未対応</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-in-progress">対応中</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-awaiting-retest">再テスト待ち</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-fixed">修正済み</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-partially-fixed">部分的に修正</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-risk-accepted">リスク受容</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-not-retested">再テスト未実施</span>');

    // 大文字小文字を区別しない（CASE行にすべて正規化ラベルで出力）
    expect(compiled.html).toContain(
      'CASE: <span class="doc-badge doc-badge-open">Open</span> ' +
        '<span class="doc-badge doc-badge-open">Open</span> ' +
        '<span class="doc-badge doc-badge-in-progress">In Progress</span> ' +
        '<span class="doc-badge doc-badge-awaiting-retest">Awaiting Retest</span> ' +
        '<span class="doc-badge doc-badge-fixed">Fixed</span> ' +
        '<span class="doc-badge doc-badge-partially-fixed">Partially Fixed</span> ' +
        '<span class="doc-badge doc-badge-risk-accepted">Risk Accepted</span> ' +
        '<span class="doc-badge doc-badge-not-retested">Not Retested</span>'
    );

    // 既存バッヂの表示が変わらないこと
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-critical">Critical</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-critical">緊急</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-high">High</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-high">高</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-medium">Medium</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-medium">中</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-low">Low</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-low">低</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-info">Info</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-info">参考</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-scoping">Scoping</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-active">Active</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-draft">Draft</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-final">Final</span>');
    expect(compiled.html).toContain('<span class="doc-badge doc-badge-closed">Closed</span>');

    // 目次・インラインコードの挙動
    expect(compiled.html).toContain(
      '<span class="toc-text"><span class="doc-badge doc-badge-open">Open</span> 未修正の指摘</span>'
    );
    expect(compiled.html).toContain("<code>:Open:</code>");
    expect(compiled.html).toContain("<code>:未対応:</code>");
  });

  it("renders generic badges with HTML escaping and ignores empty generic badge syntax", async () => {
    const md = `---
title: "Generic Badges"
cover: false
toc: true
back_cover: false
---

## ::要エスカレーション:: 確認項目

## ::a < b & c > d:: 特殊見出し

通常: ::要エスカレーション:: と ::CWE:79::

特殊文字: ::a < b & c > d:: と ::&lt;script&gt;alert(1)&lt;/script&gt;::

空文字: :::: と空白のみ ::   :: と空の後の ::有効::

インラインコード: \`::要エスカレーション::\`
`;
    const compiled = await compileMarkdownToHtml(md);

    expect(compiled.html).toContain(
      '<span class="doc-badge doc-badge-generic">要エスカレーション</span>'
    );
    expect(compiled.html).toContain(
      '<span class="doc-badge doc-badge-generic">CWE:79</span>'
    );
    expect(compiled.html).toMatch(
      /<span class="doc-badge doc-badge-generic">a (&lt;|&#x3C;) b (&amp;|&#x26;) c (&gt;|>) d<\/span>/
    );
    expect(compiled.html).toMatch(
      /<span class="doc-badge doc-badge-generic">(&lt;|&#x3C;)script(&gt;|>)alert\(1\)(&lt;|&#x3C;)\/script(&gt;|>)<\/span>/
    );
    expect(compiled.html).not.toContain("<script>alert(1)</script>");
    expect(compiled.html).toContain(
      '空文字: :::: と空白のみ ::   :: と空の後の <span class="doc-badge doc-badge-generic">有効</span>'
    );
    expect(compiled.html).not.toContain('<span class="doc-badge doc-badge-generic"></span>');
    expect(compiled.html).toContain("<code>::要エスカレーション::</code>");
    expect(compiled.html).toContain(
      '<span class="toc-text"><span class="doc-badge doc-badge-generic">要エスカレーション</span> 確認項目</span>'
    );
    expect(compiled.html).toContain(
      '<span class="toc-text"><span class="doc-badge doc-badge-generic">a &lt; b &amp; c &gt; d</span> 特殊見出し</span>'
    );
  });

  it("hides cover and back-cover date when omitted in frontmatter and renders explicit date (#227)", async () => {
    const omittedMd = `---
title: "日付省略テスト"
author: "執筆者A"
cover: true
back_cover: true
toc: false
---

# 本文
`;
    const omitted = await compileMarkdownToHtml(omittedMd);
    expect(omitted.html).not.toContain("2026-11-14");
    expect(omitted.html).not.toContain('class="cover-date"');
    expect(omitted.html).toContain('<div class="cover-author">執筆者A</div>');
    expect(omitted.html).toContain('<div class="backcover-meta">');
    expect(omitted.html).not.toContain("<span></span>");

    const explicitMd = `---
title: "日付指定テスト"
author: "執筆者A"
date: "2026-12-20"
cover: true
back_cover: true
toc: false
---

# 本文
`;
    const explicit = await compileMarkdownToHtml(explicitMd);
    expect(explicit.html).toContain('<div class="cover-date">2026-12-20</div>');
    expect(explicit.html).toContain("<span>2026-12-20</span>");
  });

  it("resolves cross-zone footnote references from frontmatter and mainmatter to definitions in backmatter (#226)", async () => {
    const md = `---
title: "ゾーン跨ぎ脚注テスト"
cover: false
toc: true
back_cover: false
footnote_placement: endnote
---

# 序文

前付けの本文[^f1]

<!-- mainmatter -->
# 第1章

本論の本文[^m1]

<!-- backmatter -->
[^f1]: 前付けの脚注
[^m1]: 本文の脚注
`;
    const compiled = await compileMarkdownToHtml(md);

    // 生の脚注記法や内部ゾーンマーカーが残らないこと
    expect(compiled.html).not.toContain("[^f1]");
    expect(compiled.html).not.toContain("[^m1]");
    expect(compiled.html).not.toContain("data-doc-zone-marker");
    expect(compiled.html).not.toContain("user-content-user-content-");

    // ゾーンラッパー構造と TOC 収集が維持され、Footnotes 見出しが TOC に混入しないこと
    expect(compiled.html).toContain(
      '<section class="doc-zone doc-zone-front" data-doc-zone="front">'
    );
    expect(compiled.html).toContain(
      '<section class="doc-zone doc-zone-main" data-doc-zone="main">'
    );
    expect(compiled.html).toContain(
      '<section class="doc-zone doc-zone-back" data-doc-zone="back">'
    );
    expect(compiled.tocEntries.map((e) => e.text)).toEqual(["序文", "第1章"]);

    // 参照リンクと脚注本文が描画されていること
    expect(compiled.html).toContain('href="#user-content-fn-f1"');
    expect(compiled.html).toContain('id="user-content-fn-f1"');
    expect(compiled.html).toContain("前付けの脚注");
    expect(compiled.html).toContain('href="#user-content-fn-m1"');
    expect(compiled.html).toContain('id="user-content-fn-m1"');
    expect(compiled.html).toContain("本文の脚注");
    expect(compiled.html).toContain('id="user-content-footnote-label"');
    expect(compiled.html).toContain('aria-describedby="user-content-footnote-label"');

    // frontmatter 側に f1、mainmatter 側に m1 の参照が配置されていること
    const frontStart = compiled.html.indexOf('data-doc-zone="front"');
    const mainStart = compiled.html.indexOf('data-doc-zone="main"');
    const backStart = compiled.html.indexOf('data-doc-zone="back"');
    const f1RefIdx = compiled.html.indexOf('href="#user-content-fn-f1"');
    const m1RefIdx = compiled.html.indexOf('href="#user-content-fn-m1"');
    expect(f1RefIdx).toBeGreaterThan(frontStart);
    expect(f1RefIdx).toBeLessThan(mainStart);
    expect(m1RefIdx).toBeGreaterThan(mainStart);
    expect(m1RefIdx).toBeLessThan(backStart);

    // HTML 内の全 id に重複がなく、全ハッシュリンク先 id が存在すること
    const ids = Array.from(compiled.html.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const idSet = new Set(ids);
    const hashHrefs = Array.from(
      compiled.html.matchAll(/\shref="#([^"]+)"/g),
      (m) => m[1]
    );
    expect(hashHrefs.length).toBeGreaterThanOrEqual(4);
    for (const targetId of hashHrefs) {
      expect(idSet.has(targetId)).toBe(true);
    }
  });

  it("handles shared cross-zone footnotes, chapter covers in zones, and strips spoofed zone markers (#226)", async () => {
    const md = `---
title: "複合ゾーン脚注テスト"
cover: false
toc: true
back_cover: false
footnote_placement: endnote
---

# はじめに

共通注[^shared]と独自注[^a]を参照します。
<div data-doc-zone-marker="spoofed:back">偽マーカー</div>

<!-- mainmatter -->
<!-- chapter -->
# 第1章

章のリード文です。

本論でも共通注[^shared]と大文字注[^NoteB]を参照します。

<!-- backmatter -->
# 付録

付録テキスト。

[^shared]: 複数ゾーンで共有される脚注
[^a]: 前付けのみの脚注
[^NoteB]: 大文字小文字混在の脚注
`;
    const compiled = await compileMarkdownToHtml(md);

    expect(compiled.html).not.toContain("[^shared]");
    expect(compiled.html).not.toContain("[^a]");
    expect(compiled.html).not.toContain("[^NoteB]");
    expect(compiled.html).not.toContain("data-doc-zone-marker");

    // ゾーン内の章扉が維持されること
    expect(compiled.html).toContain('<section class="doc-chapter-cover">');
    expect(compiled.tocEntries.map((e) => e.text)).toEqual([
      "はじめに",
      "第1章",
      "付録",
    ]);

    // 複数回参照された脚注の id 重複・リンク切れがないこと
    expect(compiled.html).toContain("複数ゾーンで共有される脚注");
    expect(compiled.html).toContain("前付けのみの脚注");
    expect(compiled.html).toContain("大文字小文字混在の脚注");
    const ids = Array.from(compiled.html.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const idSet = new Set(ids);
    const hashHrefs = Array.from(
      compiled.html.matchAll(/\shref="#([^"]+)"/g),
      (m) => m[1]
    );
    for (const targetId of hashHrefs) {
      expect(idSet.has(targetId)).toBe(true);
    }

    // 偽マーカーで余分な doc-zone-back が増えないこと
    const backZoneMatches = compiled.html.match(/data-doc-zone="back"/g) ?? [];
    expect(backZoneMatches).toHaveLength(1);
  });

  it("omits non-final zones that contain only footnote definitions while still resolving references in later zones (#226)", async () => {
    const md = `---
title: "前付け定義のみテスト"
cover: false
toc: false
back_cover: false
footnote_placement: endnote
---

[^m1]: 前付けで定義された本文向け脚注

<!-- mainmatter -->
本文から参照[^m1]
`;
    const compiled = await compileMarkdownToHtml(md);

    expect(compiled.html).not.toContain("[^m1]");
    expect(compiled.html).not.toContain('data-doc-zone="front"');
    expect(compiled.html).toContain(
      '<section class="doc-zone doc-zone-main" data-doc-zone="main">'
    );
    expect(compiled.html).toContain('href="#user-content-fn-m1"');
    expect(compiled.html).toContain('id="user-content-fn-m1"');
    expect(compiled.html).toContain("前付けで定義された本文向け脚注");
  });

  it("removes redundant page-break elements immediately before chapter covers while preserving normal pagebreaks and standalone chapters (#242)", async () => {
    const md = `---
title: "改ページ直後の章扉テスト"
cover: false
toc: false
back_cover: false
---

導入本文です。

<!-- pagebreak -->

<!-- chapter -->
# 第1章 はじめに
第1章のリード文です。
<!-- /chapter -->

第1章の本文です。

<!-- pagebreak -->

## 通常の改ページ後のセクション

通常本文が続きます。

<!-- pagebreak -->
\\newpage

<!-- chapter -->
# 第2章 応用
<!-- /chapter -->

<!-- pagebreak -->

<!-- chapter -->
見出しh1がない不正な章マーカー直後の本文

<!-- chapter -->
# 第3章 単独の章扉
<!-- /chapter -->
`;
    const compiled = await compileMarkdownToHtml(md);

    // 章扉自体は3件すべて出力されること
    const chapterCovers =
      compiled.html.match(/<section class="doc-chapter-cover">/g) ?? [];
    expect(chapterCovers).toHaveLength(3);

    // 章扉の直前に .page-break が残らないこと
    expect(compiled.html).not.toMatch(
      /<div class="page-break"><\/div>\s*<section class="doc-chapter-cover">/
    );

    // 通常の <!-- pagebreak -->（h2直前）および不正な <!-- chapter --> 直前の <!-- pagebreak --> は維持されること
    const pageBreaks =
      compiled.html.match(/<div class="page-break"><\/div>/g) ?? [];
    expect(pageBreaks).toHaveLength(2);
    expect(compiled.html).toMatch(
      /<div class="page-break"><\/div>\s*<h2[^>]*>通常の改ページ後のセクション<\/h2>/
    );
    expect(compiled.html).toMatch(
      /<div class="page-break"><\/div>\s*<p>見出しh1がない不正な章マーカー直後の本文<\/p>/
    );
  });

  it("also strips redundant page-break immediately before chapter cover inside document zones (#242)", async () => {
    const md = `---
title: "ゾーン内章扉テスト"
cover: false
toc: false
back_cover: false
---

<!-- mainmatter -->

<!-- pagebreak -->

<!-- chapter -->
# 第1章 ゾーン内章扉
<!-- /chapter -->

本文。
`;
    const compiled = await compileMarkdownToHtml(md);

    expect(compiled.html).toContain('<section class="doc-chapter-cover">');
    expect(compiled.html).not.toContain('<div class="page-break"></div>');
  });

  it("localizes the footnote section heading based on resolved document language (#245)", async () => {
    const buildMd = (langLine?: string) => `---
title: "Footnote Heading Test"
${langLine ? `${langLine}\n` : ""}cover: false
toc: true
back_cover: false
footnote_placement: endnote
---

# Section

Body text[^1].

[^1]: Note body.
`;

    const jaExplicit = await compileMarkdownToHtml(
      buildMd('lang: "ja"'),
      {},
      { locale: "en" }
    );
    expect(jaExplicit.html).toMatch(
      /<h2[^>]*id="user-content-footnote-label"[^>]*>脚注<\/h2>/
    );
    expect(jaExplicit.html).not.toContain(">Footnotes<");
    expect(jaExplicit.tocEntries.map((e) => e.text)).toEqual(["Section"]);

    const enExplicit = await compileMarkdownToHtml(
      buildMd('lang: "en"'),
      {},
      { locale: "ja" }
    );
    expect(enExplicit.html).toMatch(
      /<h2[^>]*id="user-content-footnote-label"[^>]*>Footnotes<\/h2>/
    );
    expect(enExplicit.html).not.toContain(">脚注<");
    expect(enExplicit.tocEntries.map((e) => e.text)).toEqual(["Section"]);

    const fallbackJa = await compileMarkdownToHtml(buildMd());
    expect(fallbackJa.html).toMatch(
      /<h2[^>]*id="user-content-footnote-label"[^>]*>脚注<\/h2>/
    );

    const fallbackEn = await compileMarkdownToHtml(buildMd(), {}, { locale: "en" });
    expect(fallbackEn.html).toMatch(
      /<h2[^>]*id="user-content-footnote-label"[^>]*>Footnotes<\/h2>/
    );
  });

  it("renders confidential label in cover-top for standard/strict modes, omits it for none, falls back to CONFIDENTIAL, and escapes HTML without variable expansion (#270)", async () => {
    const safePng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    const standardCompiled = await compileMarkdownToHtml(`---
title: "機密レポート"
cover: true
toc: false
back_cover: false
confidential_mode: "standard"
confidential_label: "社外秘"
logo: "${safePng}"
logo_position: "cover-only"
---

# 本文
`);
    const standardTopMatch = standardCompiled.html.match(
      /<div class="cover-top">([\s\S]*?)<\/div>\s*<div class="cover-center">/
    );
    expect(standardTopMatch).not.toBeNull();
    expect(standardTopMatch![1]).toContain('<div class="cover-logo">');
    expect(standardTopMatch![1]).toContain(
      '<div class="cover-confidential">社外秘</div>'
    );

    const strictCompiled = await compileMarkdownToHtml(`---
title: "極秘レポート"
cover: true
toc: false
back_cover: false
confidential_mode: "strict"
confidential_label: "INTERNAL ONLY"
---

# 本文
`);
    expect(strictCompiled.html).toContain(
      '<div class="cover-confidential">INTERNAL ONLY</div>'
    );

    const blankFallbackCompiled = await compileMarkdownToHtml(`---
title: "空白ラベルテスト"
cover: true
toc: false
back_cover: false
confidential_mode: "standard"
confidential_label: "   "
---

# 本文
`);
    expect(blankFallbackCompiled.html).toContain(
      '<div class="cover-confidential">CONFIDENTIAL</div>'
    );

    const noneCompiled = await compileMarkdownToHtml(`---
title: "公開レポート"
cover: true
toc: false
back_cover: false
confidential_mode: "none"
confidential_label: "極秘ラベル"
---

# 本文
`);
    expect(noneCompiled.html).not.toContain("cover-confidential");
    expect(noneCompiled.html).not.toContain("極秘ラベル");

    const xssCompiled = await compileMarkdownToHtml(`---
title: "秘密タイトル"
cover: true
toc: false
back_cover: false
confidential_mode: "strict"
confidential_label: '<script>alert(1)</script> & {title}'
---

# 本文
`);
    expect(xssCompiled.html).not.toContain("<script>alert(1)</script>");
    expect(xssCompiled.html).toContain(
      '<div class="cover-confidential">&lt;script&gt;alert(1)&lt;/script&gt; &amp; {title}</div>'
    );
    expect(xssCompiled.html).not.toContain("秘密タイトル</div>");
  });

  it("supports cover_overlay: none-dark without overlay elements on cover/backcover while preserving none, light-fade, and dark-fade (#292)", async () => {
    const safePng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const buildMd = (overlayLine: string) => `---
title: "表紙オーバーレイ検証"
cover: true
toc: false
back_cover: true
cover_image: "${safePng}"
back_cover_image: "${safePng}"
${overlayLine}
---

# 本文
`;

    // none-dark: パース・シリアライズ維持、オーバーレイ非出力、none-dark クラス付与
    const noneDarkMd = buildMd('cover_overlay: "none-dark"');
    const parsedNoneDark = parseMarkdownDocument(noneDarkMd);
    expect(parsedNoneDark.frontmatter.cover_overlay).toBe("none-dark");
    const serialized = serializeFrontmatter(parsedNoneDark.frontmatter);
    expect(serialized).toContain("cover_overlay: none-dark");
    expect(parseMarkdownDocument(serialized).frontmatter.cover_overlay).toBe(
      "none-dark"
    );

    const noneDark = await compileMarkdownToHtml(noneDarkMd);
    expect(noneDark.frontmatter.cover_overlay).toBe("none-dark");
    expect(noneDark.html).toContain(
      'class="doc-cover has-cover-image cover-overlay-none-dark"'
    );
    expect(noneDark.html).toContain(
      'class="doc-backcover has-backcover-image backcover-overlay-none-dark"'
    );
    expect(noneDark.html).toContain('class="cover-bg-img"');
    expect(noneDark.html).toContain('class="backcover-bg-img"');
    expect(noneDark.html).not.toContain("cover-bg-overlay");
    expect(noneDark.html).not.toContain("backcover-bg-overlay");

    // 既存 none（白文字）の互換維持
    const noneCompiled = await compileMarkdownToHtml(
      buildMd('cover_overlay: "none"')
    );
    expect(noneCompiled.html).toContain(
      'class="doc-cover has-cover-image cover-overlay-none"'
    );
    expect(noneCompiled.html).toContain(
      'class="doc-backcover has-backcover-image backcover-overlay-none"'
    );
    expect(noneCompiled.html).not.toContain("cover-bg-overlay");
    expect(noneCompiled.html).not.toContain("backcover-bg-overlay");

    // デフォルト（light-fade）および dark-fade の互換維持
    const defaultCompiled = await compileMarkdownToHtml(buildMd(""));
    expect(defaultCompiled.frontmatter.cover_overlay).toBe("light-fade");
    expect(defaultCompiled.html).toContain("cover-overlay-light-fade");
    expect(defaultCompiled.html).toContain("backcover-overlay-light-fade");
    expect(defaultCompiled.html).toContain("cover-bg-overlay");
    expect(defaultCompiled.html).toContain("backcover-bg-overlay");

    const darkCompiled = await compileMarkdownToHtml(
      buildMd('cover_overlay: "dark-fade"')
    );
    expect(darkCompiled.html).toContain("cover-overlay-dark-fade");
    expect(darkCompiled.html).toContain("backcover-overlay-dark-fade");
    expect(darkCompiled.html).toContain("cover-bg-overlay");
    expect(darkCompiled.html).toContain("backcover-bg-overlay");
  });

  it("omits CSS gradient overlay elements while keeping overlay theme classes when pre-composited cover/back-cover images are provided (#293)", async () => {
    const rawPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const compositedCoverPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const compositedBackPng =
      "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

    const buildMd = (overlay: string) => `---
title: "事前合成オーバーレイ検証"
cover: true
toc: false
back_cover: true
cover_image: "asset:cover.png"
back_cover_image: "asset:back.png"
cover_overlay: "${overlay}"
---

# 本文
`;

    // buildCoverHtml / buildBackCoverHtml 直接検証（light-fade / dark-fade）
    const lightFm = parseMarkdownDocument(buildMd("light-fade")).frontmatter;
    const coverPre = buildCoverHtml(lightFm, "", compositedCoverPng, {
      preCompositedOverlay: true,
    });
    expect(coverPre).toContain(
      'class="doc-cover has-cover-image cover-overlay-light-fade"'
    );
    expect(coverPre).toContain(
      `<img class="cover-bg-img" src="${compositedCoverPng}"`
    );
    expect(coverPre).not.toContain("cover-bg-overlay");
    expect(coverPre).not.toContain("linear-gradient");

    const backPre = buildBackCoverHtml(lightFm, compositedBackPng, {
      preCompositedOverlay: true,
    });
    expect(backPre).toContain(
      'class="doc-backcover has-backcover-image backcover-overlay-light-fade"'
    );
    expect(backPre).toContain(
      `<img class="backcover-bg-img" src="${compositedBackPng}"`
    );
    expect(backPre).not.toContain("backcover-bg-overlay");

    // 事前合成未指定時は既存の CSS linear-gradient オーバーレイを維持
    const coverDefault = buildCoverHtml(lightFm, "", rawPng);
    expect(coverDefault).toContain("cover-bg-overlay");
    expect(coverDefault).toContain("linear-gradient(90deg, rgba(255,255,255,0.94)");
    const backDefault = buildBackCoverHtml(lightFm, rawPng);
    expect(backDefault).toContain("backcover-bg-overlay");
    expect(backDefault).toContain("rgba(255,255,255,0.82)");

    // dark-fade でも配色クラス維持 + overlay 省略
    const darkFm = parseMarkdownDocument(buildMd("dark-fade")).frontmatter;
    const darkCoverPre = buildCoverHtml(darkFm, "", compositedCoverPng, {
      preCompositedOverlay: true,
    });
    expect(darkCoverPre).toContain(
      'class="doc-cover has-cover-image cover-overlay-dark-fade"'
    );
    expect(darkCoverPre).not.toContain("cover-bg-overlay");
    expect(darkCoverPre).not.toContain("linear-gradient");

    // compileMarkdownToHtml 経由: assets 非破壊 & overlay 省略 & クラス維持
    const assets: Record<string, string> = {
      "asset:cover.png": rawPng,
      "asset:back.png": rawPng,
    };
    const assetsBefore = { ...assets };
    const compiledPre = await compileMarkdownToHtml(buildMd("light-fade"), assets, {
      preCompositedCoverImages: {
        cover: compositedCoverPng,
        backCover: compositedBackPng,
      },
    });
    expect(assets).toEqual(assetsBefore);
    expect(compiledPre.html).toContain("cover-overlay-light-fade");
    expect(compiledPre.html).toContain("backcover-overlay-light-fade");
    expect(compiledPre.html).toContain(`src="${compositedCoverPng}"`);
    expect(compiledPre.html).toContain(`src="${compositedBackPng}"`);
    expect(compiledPre.html).not.toContain("cover-bg-overlay");
    expect(compiledPre.html).not.toContain("backcover-bg-overlay");
    expect(compiledPre.html).not.toContain("linear-gradient");

    // 不正な URL が渡された場合は既存画像 + CSS オーバーレイへ安全フォールバック
    const compiledInvalid = await compileMarkdownToHtml(
      buildMd("light-fade"),
      assets,
      {
        preCompositedCoverImages: {
          cover: "javascript:alert(1)",
          backCover: "https://evil.example/cover.png",
        },
      }
    );
    expect(compiledInvalid.html).toContain(`src="${rawPng}"`);
    expect(compiledInvalid.html).toContain("cover-bg-overlay");
    expect(compiledInvalid.html).toContain("backcover-bg-overlay");
    expect(compiledInvalid.html).toContain("linear-gradient");
    expect(compiledInvalid.html).not.toContain("javascript:");
    expect(compiledInvalid.html).not.toContain("evil.example");

    // none / none-dark のときは preCompositedCoverImages を無視して元画像を維持
    for (const skipMode of ["none", "none-dark"] as const) {
      const compiledSkip = await compileMarkdownToHtml(
        buildMd(skipMode),
        assets,
        {
          preCompositedCoverImages: {
            cover: compositedCoverPng,
            backCover: compositedBackPng,
          },
        }
      );
      expect(compiledSkip.html).toContain(`src="${rawPng}"`);
      expect(compiledSkip.html).not.toContain(compositedCoverPng);
      expect(compiledSkip.html).not.toContain(compositedBackPng);
      expect(compiledSkip.html).not.toContain("cover-bg-overlay");
      expect(compiledSkip.html).not.toContain("backcover-bg-overlay");
    }
  });

  it("preCompositeCoverImages skips none/none-dark and external URLs, preserves assets, and falls back safely on failure or Node environment (#293)", async () => {
    const rawPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const compositedPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    const assets: Record<string, string> = {
      "asset:cover.png": rawPng,
      "asset:back.png": rawPng,
    };
    const assetsSnapshot = { ...assets };

    const makeFm = (extra: string) =>
      parseMarkdownDocument(`---
title: "合成ヘルパー検証"
cover: true
back_cover: true
cover_image: "asset:cover.png"
back_cover_image: "asset:back.png"
${extra}
---
`).frontmatter;

    // light-fade + landscape: compositor が表紙・裏表紙それぞれ呼ばれ、assets は非破壊
    const calls: Array<{
      kind: string;
      overlayMode: string;
      widthPx: number;
      heightPx: number;
    }> = [];
    const okResult = await preCompositeCoverImages(
      makeFm('cover_overlay: "light-fade"\npage_size: "A4"\norientation: "landscape"'),
      assets,
      async (input) => {
        calls.push({
          kind: input.kind,
          overlayMode: input.overlayMode,
          widthPx: input.widthPx,
          heightPx: input.heightPx,
        });
        return compositedPng;
      }
    );
    expect(okResult).toEqual({
      cover: compositedPng,
      backCover: compositedPng,
    });
    expect(calls).toEqual([
      { kind: "cover", overlayMode: "light-fade", widthPx: 1123, heightPx: 794 },
      { kind: "back-cover", overlayMode: "light-fade", widthPx: 1123, heightPx: 794 },
    ]);
    expect(assets).toEqual(assetsSnapshot);

    // none / none-dark は事前合成をスキップ
    let skippedCalls = 0;
    for (const mode of ["none", "none-dark"] as const) {
      const res = await preCompositeCoverImages(
        makeFm(`cover_overlay: "${mode}"`),
        assets,
        async () => {
          skippedCalls += 1;
          return compositedPng;
        }
      );
      expect(res).toEqual({});
    }
    expect(skippedCalls).toBe(0);

    // 外部 URL は Canvas taint 回避のためスキップ
    let externalCalls = 0;
    const externalFm = parseMarkdownDocument(`---
title: "外部URL"
cover: true
back_cover: false
cover_image: "https://example.com/cover.png"
cover_overlay: "light-fade"
---
`).frontmatter;
    const externalRes = await preCompositeCoverImages(
      externalFm,
      {},
      async () => {
        externalCalls += 1;
        return compositedPng;
      }
    );
    expect(externalRes).toEqual({});
    expect(externalCalls).toBe(0);

    // 合成失敗（例外・null・Node 非 Canvas 環境）時は空オブジェクトを返し CSS フォールバックを維持
    const thrownRes = await preCompositeCoverImages(
      makeFm('cover_overlay: "dark-fade"'),
      assets,
      async () => {
        throw new Error("canvas tainted");
      }
    );
    expect(thrownRes).toEqual({});

    const nodeDefaultRes = await preCompositeCoverImages(
      makeFm('cover_overlay: "light-fade"'),
      assets
    );
    expect(nodeDefaultRes).toEqual({});

    const fallbackCompiled = await compileMarkdownToHtml(
      `---
title: "フォールバック検証"
cover: true
back_cover: true
cover_image: "asset:cover.png"
back_cover_image: "asset:back.png"
cover_overlay: "dark-fade"
---

# 本文
`,
      assets,
      { preCompositedCoverImages: thrownRes }
    );
    expect(fallbackCompiled.html).toContain("cover-bg-overlay");
    expect(fallbackCompiled.html).toContain("backcover-bg-overlay");
    expect(fallbackCompiled.html).toContain("linear-gradient");
    expect(fallbackCompiled.html).toContain(`src="${rawPng}"`);
  });

  it("resolves rel: prefixed assets safely and renders unresolved rel: images as D&D placeholders (#321)", async () => {
    const safePng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const assets: Record<string, string> = {
      "rel:images/a.png": safePng,
    };

    expect(resolveAssetSrc("rel:images/a.png", assets)).toBe(safePng);
    expect(resolveAssetSrc("rel:sub/a.png", assets)).toBe(safePng);
    expect(resolveAssetSrc("rel:images/a.png", {})).toBe("");
    expect(
      resolveAssetSrc("rel:images/a.png", {}, { allowRelativePath: true })
    ).toBe("");
    expect(resolveAssetSrc("rel:javascript:alert(1)", assets)).toBe("");
    expect(resolveAssetSrc("rel:", assets)).toBe("");
    expect(resolveAssetSrc("rel:images/a.png\u0000", assets)).toBe("");

    const md = `---
title: "relアセット検証"
cover: false
toc: false
back_cover: false
---

![解決済み](rel:images/a.png)

![欠損画像](rel:images/missing.png)

![攻撃](rel:javascript:alert(1))
`;
    const compiled = await compileMarkdownToHtml(md, assets);

    expect(compiled.html).toContain(`<img src="${safePng}" alt="解決済み">`);
    expect(compiled.html).toContain(
      '<figure class="doc-asset-placeholder" data-asset-key="rel:images/missing.png"'
    );
    expect(compiled.html).toContain(
      '<span class="doc-asset-placeholder-name">images/missing.png</span>'
    );
    expect(compiled.html).not.toContain('src="rel:images/missing.png"');
    expect(compiled.html).not.toContain("javascript:");
    expect(compiled.html).not.toContain("rel:javascript:alert(1)");
  });

  it("rewrites in-body heading anchor links to match sec- prefixed heading IDs while preserving footnotes and non-matching links (#345)", async () => {
    const md = `---
title: "見出しアンカーリンク検証"
cover: false
toc: false
back_cover: false
footnote_placement: endnote
---

[はじめにへ](#はじめに)
<a href="#はじめに">生HTML日本語リンク</a>
[エンコード済み日本語](#%E3%81%AF%E3%81%98%E3%82%81%E3%81%AB)
[Section 1へ](#section-1)
[2026 Reportへ](#2026-report)
[1つ目のfoo](#foo)
[2つ目のfoo](#foo-1)
[空リンク](#)
[未一致アンカー](#missing-heading)
[プロトタイプキー](#constructor)
[外部URL](https://example.com/#section-1)
<a href="#%E0%A4%A">不正エスケープ</a>

本文の脚注参照[^1]。

# はじめに

## Section 1

## 2026 Report

## foo

最初の foo。

## foo

2つ目の foo。

[^1]: 脚注の説明テキスト
`;
    const compiled = await compileMarkdownToHtml(md);

    // 見出し ID に sec- 接頭辞が付与されていること
    expect(compiled.html).toContain('<h1 id="sec-はじめに">はじめに</h1>');
    expect(compiled.html).toContain('<h2 id="sec-section-1">Section 1</h2>');
    expect(compiled.html).toContain('<h2 id="sec-2026-report">2026 Report</h2>');
    expect(compiled.html).toContain('<h2 id="sec-foo">foo</h2>');
    expect(compiled.html).toContain('<h2 id="sec-foo-1">foo</h2>');

    // 日本語見出し・生HTML・パーセントエンコード済みアンカーが一致する uniqueId へ書き換わること
    expect(compiled.html).toContain('<a href="#sec-はじめに">はじめにへ</a>');
    expect(compiled.html).toContain('<a href="#sec-はじめに">生HTML日本語リンク</a>');
    expect(compiled.html).toContain('<a href="#sec-はじめに">エンコード済み日本語</a>');

    // 英数字・数字始まり見出しリンクが書き換わること
    expect(compiled.html).toContain('<a href="#sec-section-1">Section 1へ</a>');
    expect(compiled.html).toContain('<a href="#sec-2026-report">2026 Reportへ</a>');

    // 重複見出し（foo / foo-1）がそれぞれの uniqueId へ一意に解決すること
    expect(compiled.html).toContain('<a href="#sec-foo">1つ目のfoo</a>');
    expect(compiled.html).toContain('<a href="#sec-foo-1">2つ目のfoo</a>');

    // 脚注リンクが非破壊で維持されること
    expect(compiled.html).toContain('href="#user-content-fn-1"');
    expect(compiled.html).toContain('id="user-content-fn-1"');
    expect(compiled.html).toContain('href="#user-content-fnref-1"');
    expect(compiled.html).toContain('id="user-content-fnref-1"');
    expect(compiled.html).toContain('id="user-content-footnote-label"');
    expect(compiled.html).not.toContain('href="#sec-user-content-fn-1"');

    // 空リンク・未一致アンカー・プロトタイプキー・外部 URL・不正パーセントエンコードが変更されないこと
    expect(compiled.html).toContain('<a href="#">空リンク</a>');
    expect(compiled.html).toContain('<a href="#missing-heading">未一致アンカー</a>');
    expect(compiled.html).toContain('<a href="#constructor">プロトタイプキー</a>');
    expect(compiled.html).toContain(
      '<a href="https://example.com/#section-1">外部URL</a>'
    );
    expect(compiled.html).toContain('<a href="#%E0%A4%A">不正エスケープ</a>');
  });

  it("allows safe data:image/svg+xml;utf8 data URIs while rejecting dangerous SVG payloads (#356)", async () => {
    const safeRawSvg =
      "<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16'><rect width='16' height='16' fill='#0284c7'/></svg>";
    const safeEncodedSvgUri = `data:image/svg+xml;utf8,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="8" fill="#0284c7"/></svg>'
    )}`;
    const safeRawSvgUri = `data:image/svg+xml;utf8,${safeRawSvg}`;
    const safeCaseWhitespaceSvgUri = `data:image/svg+xml ; UTF8,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12"/></svg>'
    )}`;

    const dangerousScriptRawUri =
      "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
    const dangerousScriptEncodedUri = `data:image/svg+xml;utf8,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(2)</script></svg>'
    )}`;
    const dangerousOnloadRawUri =
      "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' onload='alert(3)'><rect width='10' height='10'/></svg>";
    const dangerousOnloadEncodedUri = `data:image/svg+xml;utf8,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(4)"><rect width="10" height="10"/></svg>'
    )}`;

    const md = `---
title: "SVG UTF8 Data URI Test"
cover: false
toc: false
back_cover: false
---

<img src="${safeEncodedSvgUri}" alt="safe-utf8-encoded" />
<img src="${safeRawSvgUri}" alt="safe-utf8-raw" />
<img src="${safeCaseWhitespaceSvgUri}" alt="safe-utf8-case-ws" />
<img src="${dangerousScriptRawUri}" alt="bad-utf8-script-raw" />
<img src="${dangerousScriptEncodedUri}" alt="bad-utf8-script-encoded" />
<img src="${dangerousOnloadRawUri}" alt="bad-utf8-onload-raw" />
<img src="${dangerousOnloadEncodedUri}" alt="bad-utf8-onload-encoded" />
`;

    const compiled = await compileMarkdownToHtml(md);

    // 安全な data:image/svg+xml;utf8,...（URL エンコード済み・生 SVG・大文字小文字/空白揺れ）が画像として保持されること
    expect(compiled.html).toContain(
      `<img src="${safeEncodedSvgUri}" alt="safe-utf8-encoded">`
    );
    expect(compiled.html).toContain(
      `<img src="${safeRawSvgUri.replace(/'/g, "&#x27;")}" alt="safe-utf8-raw">`
    );
    expect(compiled.html).toContain(
      `<img src="${safeCaseWhitespaceSvgUri}" alt="safe-utf8-case-ws">`
    );

    // 危険要素（<script>・onload=）を含む data:image/svg+xml;utf8,... は src が除去・拒否されること
    expect(compiled.html).not.toContain("alert(1)");
    expect(compiled.html).not.toContain("alert(2)");
    expect(compiled.html).not.toContain("alert(3)");
    expect(compiled.html).not.toContain("alert(4)");
    expect(compiled.html).not.toContain("<script");
    expect(compiled.html).not.toContain("onload=");
    expect(compiled.html).not.toContain("onload%3D");
    expect(compiled.html).toContain('<img alt="bad-utf8-script-raw">');
    expect(compiled.html).toContain('<img alt="bad-utf8-script-encoded">');
    expect(compiled.html).toContain('<img alt="bad-utf8-onload-raw">');
    expect(compiled.html).toContain('<img alt="bad-utf8-onload-encoded">');

    // sanitizeImageUrl 直接検証
    expect(sanitizeImageUrl(safeEncodedSvgUri)).toBe(safeEncodedSvgUri);
    expect(sanitizeImageUrl(safeRawSvgUri)).toBe(safeRawSvgUri);
    expect(sanitizeImageUrl(safeCaseWhitespaceSvgUri)).toBe(
      safeCaseWhitespaceSvgUri
    );
    expect(sanitizeImageUrl(dangerousScriptRawUri)).toBe("");
    expect(sanitizeImageUrl(dangerousScriptEncodedUri)).toBe("");
    expect(sanitizeImageUrl(dangerousOnloadRawUri)).toBe("");
    expect(sanitizeImageUrl(dangerousOnloadEncodedUri)).toBe("");
  });

  it("inlines footnotes into .doc-footnote spans and removes section[data-footnotes] by default, while supporting endnote switching and option overrides (#355)", async () => {
    const baseMd = `---
title: "脚注配置テスト"
cover: false
toc: false
back_cover: false
---

最初の参照[^1]と2回目の参照[^1]、さらに複数段落[^multi]と XSS[^xss]。

[^1]: **強調**と \`code\` と [リンク](https://example.com) を含む脚注。
[^multi]: 1段落目

    2段落目
[^xss]: <script>alert(1)</script>安全な本文
`;

    // 既定値 ("footnote"): インライン <span class="doc-footnote"> 展開・<section data-footnotes> 除去
    const asFootnote = await compileMarkdownToHtml(baseMd);
    expect(asFootnote.frontmatter.footnote_placement).toBe("footnote");
    expect(asFootnote.html).not.toContain("data-footnotes");
    expect(asFootnote.html).not.toContain("data-footnote-ref");
    expect(asFootnote.html).not.toContain("data-footnote-backref");
    expect(asFootnote.html).not.toContain("<script");

    // 複数回参照される脚注は独立した <span class="doc-footnote"> へ複製されること
    const repeatedMatches =
      asFootnote.html.match(
        /<span class="doc-footnote"><strong>強調<\/strong>と <code>code<\/code> と <a href="https:\/\/example\.com">リンク<\/a> を含む脚注。<\/span>/g
      ) ?? [];
    expect(repeatedMatches).toHaveLength(2);
    expect(asFootnote.html).not.toContain('<sup><span class="doc-footnote">');

    // 複数段落脚注は <p> を内包せず <br> で区切られること
    expect(asFootnote.html).toContain(
      '<span class="doc-footnote">1段落目<br>2段落目</span>'
    );
    expect(asFootnote.html).toContain(
      '<span class="doc-footnote">安全な本文</span>'
    );

    // オプション指定による endnote 切替（フロントマターより優先）
    const overrideEndnote = await compileMarkdownToHtml(baseMd, {}, {
      footnotePlacement: "endnote",
    });
    expect(overrideEndnote.html).toContain("data-footnotes");
    expect(overrideEndnote.html).toContain('href="#user-content-fn-1"');
    expect(overrideEndnote.html).not.toContain('class="doc-footnote"');

    // フロントマター endnote 指定とオプション footnote 上書き
    const endnoteMd = baseMd.replace(
      "back_cover: false",
      "back_cover: false\nfootnote_placement: endnote"
    );
    const asEndnote = await compileMarkdownToHtml(endnoteMd);
    expect(asEndnote.frontmatter.footnote_placement).toBe("endnote");
    expect(asEndnote.html).toContain("data-footnotes");
    expect(asEndnote.html).not.toContain('class="doc-footnote"');

    const overrideFootnote = await compileMarkdownToHtml(endnoteMd, {}, {
      footnotePlacement: "footnote",
    });
    expect(overrideFootnote.html).not.toContain("data-footnotes");
    expect(overrideFootnote.html).toContain('<span class="doc-footnote">');
  });
});
