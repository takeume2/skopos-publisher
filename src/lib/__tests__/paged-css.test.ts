import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  OFFSCREEN_PAGE_VISIBILITY_THRESHOLD,
  buildBadgeCss,
  buildCardCss,
  buildChartCss,
  buildColorBarCss,
  buildCoverCss,
  buildPagedMediaCss,
  buildPreviewPageVisibilityCss,
  buildTocCss,
  buildZonePagedCss,
  shouldEnablePageVisibilityCulling,
} from "@/lib/paged-css";
import { parseDocumentZones } from "@/lib/document-zones";
import { DEFAULT_FRONTMATTER, type PageSize } from "@/types/document";

describe("buildPagedMediaCss", () => {
  it("applies strict watermark only to main @page and @page toc, excluding cover/backcover", () => {
    const css = buildPagedMediaCss({
      ...DEFAULT_FRONTMATTER,
      confidential_mode: "strict",
      confidential_label: "INTERNAL ONLY",
    });

    expect(css).toContain("INTERNAL%20ONLY");
    expect(css).toContain("@page cover {");
    expect(css).toContain("background-image: none !important;");
  });

  it("applies strict watermark to @page chapter while keeping cover and backcover watermark-free (#357)", () => {
    const css = buildPagedMediaCss({
      ...DEFAULT_FRONTMATTER,
      confidential_mode: "strict",
      confidential_label: "INTERNAL ONLY",
    });

    const chapterMatch = css.match(/@page chapter \{[\s\S]*?\n    \}/);
    expect(chapterMatch).not.toBeNull();
    const chapterBlock = chapterMatch![0];
    expect(chapterBlock).toContain("background-color: var(--doc-bg-subtle);");
    expect(chapterBlock).toContain('background-image: url("data:image/svg+xml');
    expect(chapterBlock).toContain("INTERNAL%20ONLY");
    expect(chapterBlock).not.toContain("background-image: none !important;");

    const chapterCoverMatch = css.match(
      /\.doc-chapter-cover \{[\s\S]*?\n    \}/
    );
    expect(chapterCoverMatch).not.toBeNull();
    const chapterCoverBlock = chapterCoverMatch![0];
    expect(chapterCoverBlock).toContain("background-color: transparent;");
    expect(chapterCoverBlock).not.toContain(
      "background-color: var(--doc-bg-subtle);"
    );

    const coverMatch = css.match(/@page cover \{[\s\S]*?\n    \}/);
    expect(coverMatch).not.toBeNull();
    expect(coverMatch![0]).toContain("background-image: none !important;");
    expect(coverMatch![0]).not.toContain("data:image/svg+xml");

    const backcoverMatch = css.match(/@page backcover \{[\s\S]*?\n    \}/);
    expect(backcoverMatch).not.toBeNull();
    expect(backcoverMatch![0]).toContain("background-image: none !important;");
    expect(backcoverMatch![0]).not.toContain("data:image/svg+xml");
  });

  it("keeps background-image: none !important on @page chapter for standard and none confidential modes (#357)", () => {
    for (const mode of ["standard", "none"] as const) {
      const css = buildPagedMediaCss({
        ...DEFAULT_FRONTMATTER,
        confidential_mode: mode,
        confidential_label: "INTERNAL ONLY",
      });

      const chapterMatch = css.match(/@page chapter \{[\s\S]*?\n    \}/);
      expect(chapterMatch).not.toBeNull();
      const chapterBlock = chapterMatch![0];
      expect(chapterBlock).toContain("background-image: none !important;");
      expect(chapterBlock).not.toContain("data:image/svg+xml");
    }
  });

  it("generates left-aligned paragraphs, URL wrapping without mid-word breaks, and heading highlight rules (#74)", () => {
    const css = buildPagedMediaCss({
      ...DEFAULT_FRONTMATTER,
      heading_highlight: "solid",
    });

    const linkRuleMatch = css.match(/\.doc-body a \{[\s\S]*?\n    \}/);
    expect(linkRuleMatch).not.toBeNull();
    const linkRule = linkRuleMatch![0];

    expect(css).toContain("text-align: left;");
    expect(linkRule).toContain("overflow-wrap: anywhere;");
    expect(linkRule).toContain("word-break: normal;");
    expect(linkRule).not.toContain("word-break: break-all;");
    expect(css).toContain(".doc-root.heading-hl-solid");
  });

  it("rejects dangerous logo URLs and escapes closing style tags in margin content", () => {
    const css = buildPagedMediaCss({
      ...DEFAULT_FRONTMATTER,
      logo: 'javascript:alert(1)"); } </style><script>alert(1)</script>',
      logo_position: "cover-and-header",
      header_left: 'Title </style><script>alert(1)</script>',
    });

    expect(css).not.toContain("javascript:");
    expect(css).not.toContain("</style>");
    expect(css).toContain("@top-center { content: none; }");
  });

  it("includes Flexbox and print-safe CSS rules for colorbars", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    expect(css).toContain(".doc-colorbar {");
    expect(css).toContain(".doc-colorbar-track {");
    expect(css).toContain("display: flex;");
    expect(css).toContain(".doc-colorbar-segment {");
    expect(css).toContain("print-color-adjust: exact;");
    expect(css).toContain("break-inside: avoid;");
  });

  it("includes distinct styles for callout-caution, callout-summary, callout-success, and callout-tip", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    expect(css).toContain(".callout-caution {");
    expect(css).toContain(".callout-summary {");
    expect(css).toContain(".callout-success {");
    expect(css).toContain(".callout-tip {");
    expect(css).toContain(".callout-title:last-child {");

    // TIP（ティール系）と SUCCESS（グリーン系）が視覚的に差別化されていること
    expect(css).toContain("border-left-color: #0d9488;");
    expect(css).toContain("border-left-color: #16a34a;");
  });

  it("includes 2-4 column CSS Grid and print-safe rules for KPI card blocks", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    expect(css).toContain(".doc-cards {");
    expect(css).toContain("display: grid;");
    expect(css).toContain("grid-template-columns: repeat(2, minmax(0, 1fr));");
    expect(css).toContain("grid-template-columns: repeat(3, minmax(0, 1fr));");
    expect(css).toContain("grid-template-columns: repeat(4, minmax(0, 1fr));");
    expect(css).toContain(".doc-card {");
    expect(css).toContain(".doc-card-accent-critical {");
  });

  it("includes print-safe side-by-side layout rules for SVG pie and donut charts", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    expect(css).toContain(".doc-chart {");
    expect(css).toContain(".doc-chart-body {");
    expect(css).toContain(".doc-chart-svg {");
    expect(css).toContain("width: 44mm;");
    expect(css).toContain(".doc-chart-swatch {");
    expect(css).toContain(".doc-chart-legend {");
  });

  it("hides header and footer cleanly on @page toc without roman page numbers or inherited border/logo leaks", () => {
    const css = buildPagedMediaCss({
      ...DEFAULT_FRONTMATTER,
      logo: "https://example.com/logo.png",
      logo_position: "cover-and-header",
      zone_page_numbering: { front: { style: "none" } },
    });

    const tocMatch = css.match(/@page toc \{[\s\S]*?\n    \}/);
    expect(tocMatch).not.toBeNull();
    const tocBlock = tocMatch![0];

    expect(tocBlock).not.toContain("lower-roman");
    expect(tocBlock).not.toContain("counter(page");
    expect(tocBlock).toContain(
      "@top-left { content: none; border: none; background-image: none; }"
    );
    expect(tocBlock).toContain(
      "@top-center { content: none; border: none; background-image: none; }"
    );
    expect(tocBlock).toContain(
      "@top-right { content: none; border: none; background-image: none; }"
    );
    expect(tocBlock).toContain(
      "@bottom-left { content: none; border: none; background-image: none; }"
    );
    expect(tocBlock).toContain(
      "@bottom-center { content: none; border: none; background-image: none; }"
    );
    expect(tocBlock).toContain(
      "@bottom-right { content: none; border: none; background-image: none; }"
    );

    expect(css).toContain(
      ".pagedjs_toc_page .pagedjs_margin-top > .pagedjs_margin,"
    );
    expect(css).toContain(
      ".pagedjs_toc_page .pagedjs_margin-bottom > .pagedjs_margin {"
    );
    expect(css).toContain("visibility: hidden !important;");
  });

  it("uses phrase-aware wrapping on cover title/subtitle and tunes title font size when cover image is set", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    expect(css).toContain("word-break: auto-phrase;");
    expect(css).not.toContain("text-wrap: balance;");
    expect(css).toContain(
      ".doc-cover.has-cover-image .cover-title {\n        font-size: 22pt;\n      }"
    );
  });

  it("includes placeholder box styles for unresolved asset: images (#25)", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    expect(css).toContain(".doc-asset-placeholder {");
    expect(css).toContain("display: block;");
    expect(css).toContain(".doc-asset-placeholder-inline {");
    expect(css).toContain(".doc-asset-placeholder-inner {");
    expect(css).toContain(".doc-asset-placeholder-icon {");
    expect(css).toContain(".doc-asset-placeholder-name {");
    expect(css).toContain(".doc-asset-placeholder-hint {");
    expect(css).toContain("border: 1.5pt dashed var(--doc-border);");
    // 長大テーブルで Paged.js のレイアウト反復・欠落を防ぐため、table 全体ではなく tr 単位で改ページ抑止する
    expect(css).toContain(".doc-body tr {");
    expect(css).toContain("display: table-header-group;");
  });

  it("derives full-page cover/chapter/backcover height from Paged.js pagebox and margin variables and avoids flex-end fragmentation on doc-backcover", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    expect(css).toContain(
      "height: calc(var(--pagedjs-pagebox-height, 297mm) - var(--pagedjs-margin-top, 0px) - var(--pagedjs-margin-bottom, 0px) - 0.5mm);"
    );
    expect(css).toContain(".doc-backcover {");
    expect(css).toContain("position: relative;\n      display: block;");
    expect(css).toContain(
      ".backcover-inner {\n      position: absolute;\n      left: 24mm;\n      right: 24mm;\n      bottom: 26mm;\n      max-height: calc(100% - 52mm);\n      overflow: hidden;"
    );
    expect(css).toContain(
      ".pagedjs_cover_page .pagedjs_pagebox,\n    .pagedjs_chapter_page .pagedjs_pagebox,\n    .pagedjs_backcover_page .pagedjs_pagebox {"
    );
    expect(css).toContain(
      "grid-template-columns: [left] 0px [center] var(--pagedjs-pagebox-width) [right] 0px !important;"
    );
    expect(css).toContain(
      "grid-template-rows: [header] 0px [page] var(--pagedjs-pagebox-height) [footer] 0px !important;"
    );
    expect(css).toContain("max-height: 100%;");
  });

  it("includes fixed table-layout and word-wrap rules for tables with explicit column widths (#62)", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    expect(css).toContain(".doc-body table.doc-table-fixed-cols {");
    expect(css).toContain("table-layout: fixed;");
    expect(css).toContain(".doc-body table.doc-table-fixed-cols th,");
    expect(css).toContain("overflow-wrap: break-word;");
  });

  it("constrains auto-layout tables within page width and allows wrapping long unbroken tokens in cells (#241)", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const tableMatch = css.match(/\.doc-body table \{[\s\S]*?\n    \}/);
    expect(tableMatch).not.toBeNull();
    const tableRule = tableMatch![0];
    expect(tableRule).toContain("width: 100%;");
    expect(tableRule).toContain("max-width: 100%;");
    expect(tableRule).not.toContain("table-layout: fixed;");

    const cellMatch = css.match(
      /\.doc-body th,\n    \.doc-body td \{[\s\S]*?\n    \}/
    );
    expect(cellMatch).not.toBeNull();
    const cellRule = cellMatch![0];
    expect(cellRule).toContain("overflow-wrap: anywhere;");
    expect(cellRule).toContain("word-break: normal;");
  });

  it("allows code blocks to split across pages while keeping the language header attached (#157)", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const wrapperMatch = css.match(/\.code-block-wrapper \{[\s\S]*?\n    \}/);
    expect(wrapperMatch).not.toBeNull();
    const wrapperRule = wrapperMatch![0];
    expect(wrapperRule).toContain("break-inside: auto;");
    expect(wrapperRule).toContain("page-break-inside: auto;");
    expect(wrapperRule).not.toContain("break-inside: avoid;");
    expect(wrapperRule).not.toContain("page-break-inside: avoid;");

    const headerMatch = css.match(/\.code-block-header \{[\s\S]*?\n    \}/);
    expect(headerMatch).not.toBeNull();
    const headerRule = headerMatch![0];
    expect(headerRule).toContain("break-after: avoid;");
    expect(headerRule).toContain("page-break-after: avoid;");
    expect(headerRule).toContain("break-inside: avoid;");
    expect(headerRule).toContain("page-break-inside: avoid;");

    const preMatch = css.match(/\.doc-body pre \{[\s\S]*?\n    \}/);
    expect(preMatch).not.toBeNull();
    const preRule = preMatch![0];
    expect(preRule).toContain("break-inside: auto;");
    expect(preRule).toContain("page-break-inside: auto;");
    expect(preRule).not.toContain("break-inside: avoid;");
    expect(preRule).not.toContain("page-break-inside: avoid;");
  });

  it("styles split code block borders, corners, padding, and empty shells cleanly across page boundaries (#158)", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const wrapperMatch = css.match(/\.code-block-wrapper \{[\s\S]*?\n    \}/);
    expect(wrapperMatch).not.toBeNull();
    const wrapperRule = wrapperMatch![0];
    expect(wrapperRule).toContain("margin: 4.5mm 0;");
    expect(wrapperRule).toContain("border: 0.5pt solid var(--doc-border);");
    expect(wrapperRule).toContain("border-radius: 1.5mm;");
    expect(wrapperRule).toContain("background-color: #f8fafc;");
    expect(wrapperRule).toContain("overflow: visible;");
    expect(wrapperRule).not.toContain("overflow: hidden;");
    expect(wrapperRule).toContain("box-decoration-break: slice;");
    expect(wrapperRule).toContain("-webkit-box-decoration-break: slice;");

    const emptyMatch = css.match(
      /\.code-block-wrapper:empty,\s*\.doc-body pre:empty \{[\s\S]*?\n    \}/
    );
    expect(emptyMatch).not.toBeNull();
    expect(emptyMatch![0]).toContain("display: none;");

    const splitToWrapperMatch = css.match(
      /\.code-block-wrapper\[data-split-to\] \{[\s\S]*?\n    \}/
    );
    expect(splitToWrapperMatch).not.toBeNull();
    const splitToWrapperRule = splitToWrapperMatch![0];
    expect(splitToWrapperRule).toContain("margin-bottom: 0;");
    expect(splitToWrapperRule).toContain("border-bottom: none;");
    expect(splitToWrapperRule).toContain("border-bottom-left-radius: 0;");
    expect(splitToWrapperRule).toContain("border-bottom-right-radius: 0;");

    const splitFromWrapperMatch = css.match(
      /\.code-block-wrapper\[data-split-from\]:not\(:has\(> \.code-block-header\)\) \{[\s\S]*?\n    \}/
    );
    expect(splitFromWrapperMatch).not.toBeNull();
    const splitFromWrapperRule = splitFromWrapperMatch![0];
    expect(splitFromWrapperRule).toContain("margin-top: 0;");
    expect(splitFromWrapperRule).toContain("border-top: none;");
    expect(splitFromWrapperRule).toContain("border-top-left-radius: 0;");
    expect(splitFromWrapperRule).toContain("border-top-right-radius: 0;");

    const headerMatch = css.match(/\.code-block-header \{[\s\S]*?\n    \}/);
    expect(headerMatch).not.toBeNull();
    expect(headerMatch![0]).toContain(
      "border-top-left-radius: calc(1.5mm - 0.5pt);"
    );
    expect(headerMatch![0]).toContain(
      "border-top-right-radius: calc(1.5mm - 0.5pt);"
    );

    const preMatch = css.match(/\.doc-body pre \{[\s\S]*?\n    \}/);
    expect(preMatch).not.toBeNull();
    const preRule = preMatch![0];
    expect(preRule).toContain("overflow: visible;");
    expect(preRule).not.toContain("overflow-x: auto;");
    expect(preRule).toContain("overflow-wrap: break-word;");
    expect(preRule).toContain("orphans: 3;");
    expect(preRule).toContain("widows: 3;");
    expect(preRule).toContain("box-decoration-break: slice;");

    const wrappedPreMatch = css.match(
      /\.code-block-wrapper > pre \{[\s\S]*?\n    \}/
    );
    expect(wrappedPreMatch).not.toBeNull();
    expect(wrappedPreMatch![0]).toContain(
      "border-bottom-left-radius: calc(1.5mm - 0.5pt);"
    );
    expect(wrappedPreMatch![0]).toContain(
      "border-bottom-right-radius: calc(1.5mm - 0.5pt);"
    );

    const splitToPreMatch = css.match(
      /\.code-block-wrapper\[data-split-to\] > pre,\s*\.doc-body pre\[data-split-to\] \{[\s\S]*?\n    \}/
    );
    expect(splitToPreMatch).not.toBeNull();
    const splitToPreRule = splitToPreMatch![0];
    expect(splitToPreRule).toContain("margin-bottom: 0;");
    expect(splitToPreRule).toContain("padding-bottom: 0 !important;");
    expect(splitToPreRule).toContain("border-bottom-left-radius: 0;");
    expect(splitToPreRule).toContain("border-bottom-right-radius: 0;");
    expect(splitToPreRule).toContain("orphans: 1;");
    expect(splitToPreRule).toContain("widows: 1;");

    const splitFromPreMatch = css.match(
      /\.doc-body pre\[data-split-from\] \{[\s\S]*?\n    \}/
    );
    expect(splitFromPreMatch).not.toBeNull();
    const splitFromPreRule = splitFromPreMatch![0];
    expect(splitFromPreRule).toContain("margin-top: 0;");
    expect(splitFromPreRule).toContain("padding-top: 3mm !important;");
    expect(splitFromPreRule).toContain("border-top-left-radius: 0;");
    expect(splitFromPreRule).toContain("border-top-right-radius: 0;");
  });

  it("overrides highlight.js overflow-x: auto on pre code.hljs and keeps wrapped code attached to its header (#171)", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const preCodeMatch = css.match(
      /\.doc-body pre code,\s*\.doc-body pre code\.hljs \{[\s\S]*?\n    \}/
    );
    expect(preCodeMatch).not.toBeNull();
    const preCodeRule = preCodeMatch![0];
    expect(preCodeRule).toContain("display: block;");
    expect(preCodeRule).toContain("overflow: visible;");
    expect(preCodeRule).toContain("overflow-x: visible;");
    expect(preCodeRule).toContain("overflow-y: visible;");
    expect(preCodeRule).toContain("background: transparent;");
    expect(preCodeRule).toContain("border: none;");
    expect(preCodeRule).toContain("padding: 0;");
    expect(preCodeRule).toContain("break-inside: auto;");
    expect(preCodeRule).toContain("page-break-inside: auto;");
    expect(preCodeRule).not.toContain("overflow-x: auto;");
    expect(preCodeRule).not.toContain("overflow: hidden;");
    expect(preCodeRule).not.toContain("break-inside: avoid;");

    const wrappedCodeMatch = css.match(
      /\.code-block-wrapper > pre > code \{[\s\S]*?\n    \}/
    );
    expect(wrappedCodeMatch).not.toBeNull();
    const wrappedCodeRule = wrappedCodeMatch![0];
    expect(wrappedCodeRule).toContain("break-before: avoid;");
    expect(wrappedCodeRule).toContain("page-break-before: avoid;");

    const emptySplitPreMatch = css.match(
      /\.doc-body pre\[data-split-to\]:has\(> code:empty\),\s*\.doc-body pre\[data-split-from\]:has\(> code:empty\) \{[\s\S]*?\n    \}/
    );
    expect(emptySplitPreMatch).not.toBeNull();
    expect(emptySplitPreMatch![0]).toContain("display: none;");
  });

  it("prevents trailing code lines from being pushed into clipped column overflow on split-to fragments (#176)", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const splitToPreMatch = css.match(
      /\.code-block-wrapper\[data-split-to\] > pre,\s*\.doc-body pre\[data-split-to\] \{[\s\S]*?\n    \}/
    );
    expect(splitToPreMatch).not.toBeNull();
    const splitToPreRule = splitToPreMatch![0];
    expect(splitToPreRule).toContain("padding-bottom: 0 !important;");
    expect(splitToPreRule).not.toContain("padding-bottom: 3mm");
    expect(splitToPreRule).toContain("margin-bottom: 0;");
    expect(splitToPreRule).toContain("orphans: 1;");
    expect(splitToPreRule).toContain("widows: 1;");

    const splitToWrapperMatch = css.match(
      /\.code-block-wrapper\[data-split-to\] \{[\s\S]*?\n    \}/
    );
    expect(splitToWrapperMatch).not.toBeNull();
    expect(splitToWrapperMatch![0]).toContain("margin-bottom: 0;");
    expect(splitToWrapperMatch![0]).toContain("border-bottom: none;");

    const preMatch = css.match(/\.doc-body pre \{[\s\S]*?\n    \}/);
    expect(preMatch).not.toBeNull();
    expect(preMatch![0]).toContain("padding: 3mm 3.5mm;");
    expect(preMatch![0]).toContain("orphans: 3;");
    expect(preMatch![0]).toContain("widows: 3;");
    expect(preMatch![0]).toContain("box-decoration-break: slice;");

    const splitFromPreMatch = css.match(
      /\.doc-body pre\[data-split-from\] \{[\s\S]*?\n    \}/
    );
    expect(splitFromPreMatch).not.toBeNull();
    expect(splitFromPreMatch![0]).toContain("padding-top: 3mm !important;");
    expect(splitFromPreMatch![0]).toContain("margin-top: 0;");
  });

  it("styles .code-line as block with min-height matching code line-height (#187)", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const preCodeMatch = css.match(
      /\.doc-body pre code,\s*\.doc-body pre code\.hljs \{[\s\S]*?\n    \}/
    );
    expect(preCodeMatch).not.toBeNull();
    expect(preCodeMatch![0]).toContain("line-height: 1.55;");

    const codeLineMatch = css.match(
      /\.doc-body pre code \.code-line \{[\s\S]*?\n    \}/
    );
    expect(codeLineMatch).not.toBeNull();
    const codeLineRule = codeLineMatch![0];
    expect(codeLineRule).toContain("display: block;");
    expect(codeLineRule).toContain("min-height: 1.55em;");
  });

  it("produces byte-for-byte identical CSS for documents without zone directives (#160)", () => {
    const baselineCss = buildPagedMediaCss(DEFAULT_FRONTMATTER);
    const implicitZones = parseDocumentZones("# Title\n\nPlain body text.");
    const cssWithImplicitZones = buildPagedMediaCss(
      DEFAULT_FRONTMATTER,
      {},
      { zones: implicitZones }
    );

    expect(cssWithImplicitZones).toBe(baselineCss);
    expect(cssWithImplicitZones).not.toContain("@page zone-");
    expect(cssWithImplicitZones).not.toContain(".doc-zone-");
  });

  it("generates named @page rules without CSS page counters for front/main/back zones (#160, #191)", () => {
    const zones = parseDocumentZones(
      [
        "# 序文",
        "<!-- mainmatter -->",
        "# 第1章",
        "<!-- backmatter -->",
        "# 付録A",
      ].join("\n")
    );
    const css = buildPagedMediaCss({ ...DEFAULT_FRONTMATTER, toc: false }, {}, { zones });

    const frontPageMatch = css.match(/@page zone-front \{[\s\S]*?\n    \}/);
    const mainPageMatch = css.match(/@page zone-main \{[\s\S]*?\n    \}/);
    const backPageMatch = css.match(/@page zone-back \{[\s\S]*?\n    \}/);
    expect(frontPageMatch).not.toBeNull();
    expect(mainPageMatch).not.toBeNull();
    expect(backPageMatch).not.toBeNull();

    expect(frontPageMatch![0]).not.toContain("counter(page");
    expect(mainPageMatch![0]).not.toContain("counter(page");
    expect(backPageMatch![0]).not.toContain("counter(page");
    expect(css).toContain('content: "__MD_PAGE__ / __MD_PAGES__";');

    const frontRuleMatch = css.match(/\.doc-zone-front \{[\s\S]*?\n    \}/);
    const mainRuleMatch = css.match(/\.doc-zone-main \{[\s\S]*?\n    \}/);
    const backRuleMatch = css.match(/\.doc-zone-back \{[\s\S]*?\n    \}/);
    expect(frontRuleMatch).not.toBeNull();
    expect(mainRuleMatch).not.toBeNull();
    expect(backRuleMatch).not.toBeNull();

    expect(frontRuleMatch![0]).toContain("page: zone-front;");
    expect(frontRuleMatch![0]).not.toContain("counter-reset: page");
    expect(mainRuleMatch![0]).toContain("page: zone-main;");
    expect(mainRuleMatch![0]).not.toContain("counter-reset: page");
    expect(backRuleMatch![0]).toContain("page: zone-back;");
    expect(backRuleMatch![0]).not.toContain("counter-reset: page");
  });

  it("applies subtle default heading highlight rules to h3 in tinted and solid modes while preserving none/custom overrides (#194)", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const tintedH3Match = css.match(
      /\.doc-root\.heading-hl-tinted \.doc-body h3:not\(\.doc-hl-none\):not\(\.doc-hl-custom\) \{[\s\S]*?\n    \}/
    );
    expect(tintedH3Match).not.toBeNull();
    const tintedH3Rule = tintedH3Match![0];
    expect(tintedH3Rule).toContain(
      "background-color: color-mix(in srgb, var(--doc-accent) 4%, #ffffff);"
    );
    expect(tintedH3Rule).toContain("color: var(--doc-primary);");
    expect(tintedH3Rule).toContain(
      "border-left: 2pt solid color-mix(in srgb, var(--doc-accent) 65%, #ffffff);"
    );
    expect(tintedH3Rule).toContain("padding: 1.2mm 3mm;");

    const solidH3Match = css.match(
      /\.doc-root\.heading-hl-solid \.doc-body h3:not\(\.doc-hl-none\):not\(\.doc-hl-custom\) \{[\s\S]*?\n    \}/
    );
    expect(solidH3Match).not.toBeNull();
    const solidH3Rule = solidH3Match![0];
    expect(solidH3Rule).toContain("background-color: transparent;");
    expect(solidH3Rule).toContain("color: var(--doc-primary);");
    expect(solidH3Rule).toContain("border-left: 2.5pt solid var(--doc-accent);");
    expect(solidH3Rule).toContain("padding: 0.8mm 0 0.8mm 3mm;");

    // heading_highlight: none ではデフォルトハイライトが適用されないこと
    expect(css).not.toContain(".heading-hl-none .doc-body h3");

    // 明示指定（doc-hl-custom）の h3 ルールが引き続き有効であること
    const customH3Match = css.match(
      /\.doc-root:not\(\.heading-hl-none\) \.doc-body h3\.doc-hl-custom \{[\s\S]*?\n    \}/
    );
    expect(customH3Match).not.toBeNull();
    expect(css.indexOf(solidH3Rule)).toBeLessThan(
      css.indexOf(customH3Match![0])
    );
  });

  it("suppresses redundant .page-break immediately before .doc-chapter-cover while keeping standalone break rules (#242)", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const chapterCoverMatch = css.match(
      /\.doc-chapter-cover \{[\s\S]*?\n    \}/
    );
    expect(chapterCoverMatch).not.toBeNull();
    expect(chapterCoverMatch![0]).toContain("page: chapter;");
    expect(chapterCoverMatch![0]).toContain("break-before: page;");
    expect(chapterCoverMatch![0]).toContain("break-after: page;");

    const pageBreakMatch = css.match(/\.page-break \{[\s\S]*?\n    \}/);
    expect(pageBreakMatch).not.toBeNull();
    expect(pageBreakMatch![0]).toContain("break-before: page;");
    expect(pageBreakMatch![0]).toContain("page-break-before: always;");

    const suppressedMatch = css.match(
      /\.page-break:has\(\+ \.doc-chapter-cover\) \{[\s\S]*?\n    \}/
    );
    expect(suppressedMatch).not.toBeNull();
    const suppressedRule = suppressedMatch![0];
    expect(suppressedRule).toContain("display: none;");
    expect(suppressedRule).toContain("break-before: auto;");
    expect(suppressedRule).toContain("page-break-before: auto;");

    // Paged.js の Breaks ハンドラが後勝ちで data-break-before="auto" を適用できるよう、
    // .page-break 本体の直後に定義されていること
    expect(css.indexOf(pageBreakMatch![0])).toBeLessThan(
      css.indexOf(suppressedRule)
    );
  });

  it('uses "Yu Gothic" instead of "Yu Gothic UI" for Japanese technical theme font stacks (#331)', () => {
    const expectedJaTechStack =
      '"IBM Plex Sans JP", "Noto Sans JP", "Hiragino Sans", "Yu Gothic", system-ui, sans-serif';
    const jaTechCss = buildPagedMediaCss({
      ...DEFAULT_FRONTMATTER,
      theme: "technical",
      font_family: "theme",
      lang: "ja",
    });

    expect(jaTechCss).toContain(`--doc-font-sans: ${expectedJaTechStack};`);
    expect(jaTechCss).toContain(`--doc-font-heading: ${expectedJaTechStack};`);
    expect(jaTechCss).toContain('"Yu Gothic"');
    expect(jaTechCss).not.toContain('"Yu Gothic UI"');

    const enTechCss = buildPagedMediaCss({
      ...DEFAULT_FRONTMATTER,
      theme: "technical",
      font_family: "theme",
      lang: "en",
    });
    expect(enTechCss).toContain(
      '--doc-font-sans: "IBM Plex Sans", "Inter", "Segoe UI", "Helvetica Neue", Arial, "IBM Plex Sans JP", "Noto Sans JP", system-ui, sans-serif;'
    );
    expect(enTechCss).toContain(
      '--doc-font-heading: "IBM Plex Sans", "Inter", "Segoe UI", "Helvetica Neue", Arial, "IBM Plex Sans JP", "Noto Sans JP", system-ui, sans-serif;'
    );
    expect(enTechCss).not.toContain('"Yu Gothic"');
    expect(enTechCss).not.toContain('"Yu Gothic UI"');
  });

  it("allows callouts to split across pages while keeping callout titles attached and styling split boundaries (#335)", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const calloutMatch = css.match(/\.callout \{[\s\S]*?\n    \}/);
    expect(calloutMatch).not.toBeNull();
    const calloutRule = calloutMatch![0];
    expect(calloutRule).toContain("break-inside: auto;");
    expect(calloutRule).toContain("page-break-inside: auto;");
    expect(calloutRule).not.toContain("break-inside: avoid;");
    expect(calloutRule).not.toContain("page-break-inside: avoid;");
    expect(calloutRule).toContain("margin: 4.5mm 0;");
    expect(calloutRule).toContain("padding: 3mm 4mm;");
    expect(calloutRule).toContain("border-radius: 1.5mm;");
    expect(calloutRule).toContain("border-left: 3pt solid #3b82f6;");
    expect(calloutRule).toContain("background-color: #eff6ff;");

    const titleMatch = css.match(/\.callout-title \{[\s\S]*?\n    \}/);
    expect(titleMatch).not.toBeNull();
    const titleRule = titleMatch![0];
    expect(titleRule).toContain("break-after: avoid;");
    expect(titleRule).toContain("page-break-after: avoid;");

    const splitToMatch = css.match(
      /\.callout\[data-split-to\] \{[\s\S]*?\n    \}/
    );
    expect(splitToMatch).not.toBeNull();
    const splitToRule = splitToMatch![0];
    expect(splitToRule).toContain("margin-bottom: 0;");
    expect(splitToRule).toContain("padding-bottom: 0 !important;");
    expect(splitToRule).toContain("border-bottom-left-radius: 0;");
    expect(splitToRule).toContain("border-bottom-right-radius: 0;");
    expect(splitToRule).toContain("orphans: 1;");
    expect(splitToRule).toContain("widows: 1;");

    const splitFromMatch = css.match(
      /\.callout\[data-split-from\] \{[\s\S]*?\n    \}/
    );
    expect(splitFromMatch).not.toBeNull();
    const splitFromRule = splitFromMatch![0];
    expect(splitFromRule).toContain("margin-top: 0;");
    expect(splitFromRule).toContain("border-top-left-radius: 0;");
    expect(splitFromRule).toContain("border-top-right-radius: 0;");
  });

  it("outputs Paged.js footnote CSS rules for footnote_placement='footnote' and omits them for 'endnote' (#355)", () => {
    const defaultCss = buildPagedMediaCss(DEFAULT_FRONTMATTER);
    const pageBlock = defaultCss.match(/@page \{[\s\S]*?\n    \}/)?.[0] ?? "";

    expect(pageBlock).toContain("@footnote {");
    expect(pageBlock).toContain("border-top: 0.5pt solid var(--doc-border);");
    expect(pageBlock).toContain("padding-top: 2.5mm;");
    expect(pageBlock).toContain("margin-top: 4mm;");

    expect(defaultCss).toContain(".doc-footnote {");
    expect(defaultCss).toContain("float: footnote;");
    expect(defaultCss).toContain("::footnote-call {");
    expect(defaultCss).toContain("content: counter(footnote);");
    expect(defaultCss).toContain("vertical-align: super;");
    expect(defaultCss).toContain("::footnote-marker {");
    expect(defaultCss).toContain('content: counter(footnote-marker) ". ";');
    expect(defaultCss).toContain(".footnotes {");

    const endnoteCss = buildPagedMediaCss({
      ...DEFAULT_FRONTMATTER,
      footnote_placement: "endnote",
    });
    expect(endnoteCss).not.toContain("@footnote {");
    expect(endnoteCss).not.toContain(".doc-footnote {");
    expect(endnoteCss).not.toContain("float: footnote;");
    expect(endnoteCss).not.toContain("::footnote-call");
    expect(endnoteCss).not.toContain("::footnote-marker");
    expect(endnoteCss).toContain(".footnotes {");
  });
});

describe("buildZonePagedCss (#160, #191)", () => {
  it("suppresses only configured margin placeholders when a zone uses style 'none' and avoids CSS page counters", () => {
    const zones = parseDocumentZones(
      [
        "序文",
        "<!-- mainmatter -->",
        "本文",
        "<!-- backmatter -->",
        "付録",
      ].join("\n")
    );
    const css = buildZonePagedCss(
      zones,
      {
        front: { style: "none" },
        main: { style: "decimal", startMode: "restart", start: 1 },
        back: { style: "lower-roman", startMode: "restart", start: 1, prefix: "A-" },
      },
      {
        suppressedMargins: {
          topLeft: '"Doc Title"',
          bottomLeft: '"Author"',
          bottomRight: "none",
        },
      }
    );

    expect(css).toContain(
      '@page zone-front {\n      @top-left {\n        content: "Doc Title";\n      }\n      @bottom-left {\n        content: "Author";\n      }\n      @bottom-right {\n        content: none;\n      }\n    }'
    );
    expect(css).toContain("@page zone-main {\n    }");
    expect(css).toContain("@page zone-back {\n    }");
    expect(css).not.toContain("counter(page");
    expect(css).not.toContain("counter-reset: page");

    const customFooterCss = buildPagedMediaCss(
      {
        ...DEFAULT_FRONTMATTER,
        footer_left: "{author} | {page}",
        footer_right: "P.{page} ({pages})",
        zone_page_numbering: {
          front: { style: "none" },
          main: { style: "decimal" },
          back: { style: "decimal", startMode: "restart", prefix: "A-" },
        },
      },
      {},
      { zones }
    );
    expect(customFooterCss).toContain('content: "P.__MD_PAGE__ (__MD_PAGES__)";');
    expect(customFooterCss).toContain(
      `@page zone-front {\n      @bottom-left {\n        content: "${DEFAULT_FRONTMATTER.author}";\n      }\n      @bottom-right {\n        content: "P. ()";\n      }\n    }`
    );
    expect(customFooterCss).not.toContain("counter(page");
    expect(customFooterCss).not.toContain("counter-reset: page");
  });

  it("returns empty string for missing, empty, implicit-only, or bodyless zones", () => {
    expect(buildZonePagedCss(undefined)).toBe("");
    expect(buildZonePagedCss([])).toBe("");
    expect(buildZonePagedCss(parseDocumentZones("通常の本文のみ"))).toBe("");
    expect(
      buildZonePagedCss(
        parseDocumentZones("<!-- mainmatter -->\n")
      )
    ).toBe("");
  });

  it("supports custom zone numbering overrides with none suppression and placeholder inheritance", () => {
    const zones = parseDocumentZones(
      [
        "序文",
        "<!-- mainmatter -->",
        "本文",
        "<!-- backmatter -->",
        "付録",
      ].join("\n")
    );
    const css = buildZonePagedCss(zones, {
      front: { style: "none" },
      main: { style: "decimal", startMode: "restart", start: 5 },
      back: { style: "decimal", startMode: "restart", start: 1, prefix: "A-" },
    });

    expect(css).toContain("@page zone-front {\n      @bottom-right {\n        content: none;\n      }\n    }");
    expect(css).toContain(".doc-zone-main {\n      page: zone-main;\n    }");
    expect(css).toContain("@page zone-back {\n    }");
    expect(css).toContain(".doc-zone-back {\n      page: zone-back;\n    }");
    expect(css).not.toContain("counter(page");
    expect(css).not.toContain("counter-reset: page");
  });

  it("skips empty zones and binds active zones without counter-reset", () => {
    const backOnly = parseDocumentZones("<!-- mainmatter -->\n<!-- backmatter -->\n# 付録");
    const css = buildZonePagedCss(backOnly);

    expect(css).not.toContain("@page zone-front");
    expect(css).toContain("@page zone-back");
    expect(css).toContain(".doc-zone-back {\n      page: zone-back;\n    }");
    expect(css).not.toContain("counter-reset: page");
  });

  it("applies frontmatter.zone_page_numbering in buildPagedMediaCss and lets explicit options.zoneNumbering override (#161, #191)", () => {
    const zones = parseDocumentZones(
      [
        "序文",
        "<!-- mainmatter -->",
        "本文",
        "<!-- backmatter -->",
        "付録",
      ].join("\n")
    );
    const fmWithZones = {
      ...DEFAULT_FRONTMATTER,
      zone_page_numbering: {
        front: { style: "none" as const },
        main: { startMode: "continue" as const },
        back: { style: "decimal" as const, startMode: "restart" as const, prefix: "A-" },
      },
    };

    const cssFromFm = buildPagedMediaCss(fmWithZones, {}, { zones });
    expect(cssFromFm).toContain("@page zone-front {\n      @bottom-right {\n        content: none;\n      }\n    }");
    expect(cssFromFm).toContain(".doc-zone-main {\n      page: zone-main;\n    }");
    expect(cssFromFm).toContain("@page zone-back {\n    }");
    expect(cssFromFm).toContain(".doc-zone-back {\n      page: zone-back;\n    }");
    expect(cssFromFm).not.toContain("counter(page");
    expect(cssFromFm).not.toContain("counter-reset: page");

    const cssWithExplicitOverride = buildPagedMediaCss(
      fmWithZones,
      {},
      { zones, zoneNumbering: { back: { style: "none" } } }
    );
    expect(cssWithExplicitOverride).toContain("@page zone-back {\n      @bottom-right {\n        content: none;\n      }\n    }");
    expect(cssWithExplicitOverride).not.toContain("counter(page");
  });

  it("assigns TOC to zone-front and continues front zone body without CSS counter resets (#162, #191)", () => {
    const zones = parseDocumentZones(
      [
        "# 序文",
        "<!-- mainmatter -->",
        "# 第1章",
        "<!-- backmatter -->",
        "# 付録A",
      ].join("\n")
    );
    const css = buildPagedMediaCss(
      { ...DEFAULT_FRONTMATTER, toc: true },
      {},
      { zones }
    );

    expect(css).toContain(".doc-toc {\n      page: zone-front;\n    }");
    expect(css).toContain(".doc-toc {\n      page: zone-front;\n      break-after: page;\n    }");
    expect(css).not.toContain(".doc-toc {\n      page: toc;");

    const frontRuleMatch = css.match(/\.doc-zone-front \{[\s\S]*?\n    \}/);
    expect(frontRuleMatch).not.toBeNull();
    expect(frontRuleMatch![0]).toContain("page: zone-front;");
    expect(frontRuleMatch![0]).not.toContain("counter-reset:");

    const mainRuleMatch = css.match(/\.doc-zone-main \{[\s\S]*?\n    \}/);
    expect(mainRuleMatch).not.toBeNull();
    expect(mainRuleMatch![0]).toContain("page: zone-main;");
    expect(mainRuleMatch![0]).not.toContain("counter-reset:");
  });

  it("reflects zone_page_numbering.front.style on @page toc and suppresses main placeholders when main.style is none (#175)", () => {
    const romanCss = buildPagedMediaCss(DEFAULT_FRONTMATTER);
    const romanToc = romanCss.match(/@page toc \{[\s\S]*?\n    \}/);
    expect(romanToc).not.toBeNull();
    expect(romanToc![0]).toContain('@bottom-right { content: "__MD_PAGE__";');
    expect(romanToc![0]).toContain(
      "@bottom-center { content: none; border: none; background-image: none; }"
    );

    const hiddenMainCss = buildPagedMediaCss({
      ...DEFAULT_FRONTMATTER,
      footer_left: "{author} | {page}",
      footer_right: "{page} / {pages}",
      zone_page_numbering: { main: { style: "none" } },
    });
    const basePageMatch = hiddenMainCss.match(/@page \{[\s\S]*?\n    \}/);
    expect(basePageMatch).not.toBeNull();
    expect(basePageMatch![0]).toContain("@bottom-right {\n        content: none;");
    expect(basePageMatch![0]).toContain(`@bottom-left {\n        content: "${DEFAULT_FRONTMATTER.author}";`);
    expect(basePageMatch![0]).not.toContain("__MD_PAGE__");
    expect(basePageMatch![0]).not.toContain("__MD_PAGES__");
  });

  it("activates zone-front for TOC even when markdown has no front zone content (#162, #191)", () => {
    const mainAndBackOnly = parseDocumentZones(
      [
        "<!-- mainmatter -->",
        "# 第1章",
        "<!-- backmatter -->",
        "# 付録A",
      ].join("\n")
    );

    const css = buildZonePagedCss(
      mainAndBackOnly,
      { front: { style: "upper-roman", start: 3, prefix: "F-" }, main: { startMode: "continue" } },
      { includeToc: true }
    );

    expect(css).toContain(
      '@page zone-front {\n      @bottom-right {\n        content: "__MD_PAGE__";\n      }\n    }'
    );
    expect(css).toContain(".doc-toc {\n      page: zone-front;\n    }");
    expect(css).not.toContain(".doc-zone-front");
    expect(css).toContain(".doc-zone-main {\n      page: zone-main;\n    }");
    expect(css).not.toContain("counter(page");
    expect(css).not.toContain("counter-reset:");

    // Without zone directives, includeToc must still produce empty string and keep legacy TOC page
    expect(buildZonePagedCss(parseDocumentZones("# 本文のみ"), undefined, { includeToc: true })).toBe("");
    const noZoneCss = buildPagedMediaCss(
      { ...DEFAULT_FRONTMATTER, toc: true },
      {},
      { zones: parseDocumentZones("# 本文のみ") }
    );
    expect(noZoneCss).toContain(".doc-toc {\n      page: toc;\n      break-after: page;\n    }");
  });

  it("places TOC and frontmatter page numbers at @bottom-right consistently with and without zone directives (#181, #191)", () => {
    const noZoneCss = buildPagedMediaCss(
      { ...DEFAULT_FRONTMATTER, toc: true },
      {},
      { zones: parseDocumentZones("# 本文のみ") }
    );
    const tocBlock = noZoneCss.match(/@page toc \{[\s\S]*?\n    \}/)?.[0] ?? "";
    const frontmatterBlock =
      noZoneCss.match(/@page frontmatter \{[\s\S]*?\n    \}/)?.[0] ?? "";

    expect(tocBlock).toContain('@bottom-right { content: "__MD_PAGE__";');
    expect(tocBlock).toContain(
      "@bottom-center { content: none; border: none; background-image: none; }"
    );
    expect(frontmatterBlock).toContain('@bottom-right { content: "__MD_PAGE__";');
    expect(frontmatterBlock).toContain(
      "@bottom-center { content: none; border: none; background-image: none; }"
    );
    expect(noZoneCss).toContain(".pagedjs_toc_page .pagedjs_margin-bottom-center");
    expect(noZoneCss).not.toContain(".pagedjs_toc_page .pagedjs_margin-bottom-right");
    expect(noZoneCss).toContain(
      ".pagedjs_frontmatter_page .pagedjs_margin-bottom, .pagedjs_toc_page .pagedjs_margin-bottom { grid-template-columns: 0 0 1fr !important; }"
    );

    const zonedCss = buildPagedMediaCss(
      { ...DEFAULT_FRONTMATTER, toc: true },
      {},
      { zones: parseDocumentZones("<!-- mainmatter -->\n# 第1章") }
    );
    expect(zonedCss).toContain(
      '@page zone-front {\n      @bottom-right {\n        content: "__MD_PAGE__";\n      }\n    }'
    );
    expect(zonedCss).toContain('content: "__MD_PAGE__ / __MD_PAGES__";');
    expect(zonedCss).not.toContain("counter(page");

    const hiddenZonedCss = buildPagedMediaCss(
      {
        ...DEFAULT_FRONTMATTER,
        toc: true,
        zone_page_numbering: { front: { style: "none" } },
      },
      {},
      { zones: parseDocumentZones("<!-- mainmatter -->\n# 第1章") }
    );
    expect(hiddenZonedCss).toContain(
      "@page zone-front {\n      @bottom-right {\n        content: none;\n      }\n    }"
    );

    const hiddenNoZoneCss = buildPagedMediaCss({
      ...DEFAULT_FRONTMATTER,
      toc: true,
      zone_page_numbering: { front: { style: "none" } },
    });
    const hiddenTocBlock =
      hiddenNoZoneCss.match(/@page toc \{[\s\S]*?\n    \}/)?.[0] ?? "";
    expect(hiddenTocBlock).toContain(
      "@bottom-center { content: none; border: none; background-image: none; }"
    );
    expect(hiddenTocBlock).toContain(
      "@bottom-right { content: none; border: none; background-image: none; }"
    );
    expect(hiddenTocBlock).not.toContain("__MD_PAGE__");
  });

  it("renders standalone __MD_PAGE__ on @page zone-front without inheriting footer_right while preserving main/back footer_right (#203)", () => {
    const zones = parseDocumentZones(
      [
        "# 序文",
        "<!-- mainmatter -->",
        "# 第1章",
        "<!-- backmatter -->",
        "# 付録A",
      ].join("\n")
    );

    // デフォルトの footer_right ("{page} / {pages}") でも zone-front は単独 __MD_PAGE__ になること
    const defaultCss = buildPagedMediaCss(
      { ...DEFAULT_FRONTMATTER, toc: true },
      {},
      { zones }
    );
    expect(defaultCss).toContain(
      '@page zone-front {\n      @bottom-right {\n        content: "__MD_PAGE__";\n      }\n    }'
    );
    expect(defaultCss).toContain("@page zone-main {\n    }");
    expect(defaultCss).toContain("@page zone-back {\n    }");
    expect(defaultCss).toContain('content: "__MD_PAGE__ / __MD_PAGES__";');

    // カスタム footer_right や空 footer_right でも zone-front は単独 __MD_PAGE__ を維持し、main/back は footer_right を継承すること
    const customFooterCss = buildPagedMediaCss(
      {
        ...DEFAULT_FRONTMATTER,
        toc: true,
        footer_right: "P.{page} ({pages})",
      },
      {},
      { zones }
    );
    expect(customFooterCss).toContain(
      '@page zone-front {\n      @bottom-right {\n        content: "__MD_PAGE__";\n      }\n    }'
    );
    expect(customFooterCss).toContain("@page zone-main {\n    }");
    expect(customFooterCss).toContain("@page zone-back {\n    }");
    expect(customFooterCss).toContain('content: "P.__MD_PAGE__ (__MD_PAGES__)";');

    const emptyFooterCss = buildPagedMediaCss(
      {
        ...DEFAULT_FRONTMATTER,
        toc: true,
        footer_right: "",
      },
      {},
      { zones }
    );
    expect(emptyFooterCss).toContain(
      '@page zone-front {\n      @bottom-right {\n        content: "__MD_PAGE__";\n      }\n    }'
    );

    // 非ゾーン文書の @page toc / @page frontmatter もカスタム footer_right の影響を受けないこと
    const noZoneCustomCss = buildPagedMediaCss({
      ...DEFAULT_FRONTMATTER,
      toc: true,
      footer_right: "P.{page} ({pages})",
    });
    const noZoneTocBlock =
      noZoneCustomCss.match(/@page toc \{[\s\S]*?\n    \}/)?.[0] ?? "";
    const noZoneFrontmatterBlock =
      noZoneCustomCss.match(/@page frontmatter \{[\s\S]*?\n    \}/)?.[0] ?? "";
    expect(noZoneTocBlock).toContain('@bottom-right { content: "__MD_PAGE__";');
    expect(noZoneFrontmatterBlock).toContain(
      '@bottom-right { content: "__MD_PAGE__";'
    );
    expect(noZoneTocBlock).not.toContain("__MD_PAGES__");
    expect(noZoneFrontmatterBlock).not.toContain("__MD_PAGES__");

    // front.style === "none" のときは現行どおり非表示であること
    const hiddenFrontCss = buildPagedMediaCss(
      {
        ...DEFAULT_FRONTMATTER,
        toc: true,
        zone_page_numbering: { front: { style: "none" } },
      },
      {},
      { zones }
    );
    expect(hiddenFrontCss).toContain(
      "@page zone-front {\n      @bottom-right {\n        content: none;\n      }\n    }"
    );
    const hiddenZoneFrontBlock =
      hiddenFrontCss.match(/@page zone-front \{[\s\S]*?\n    \}/)?.[0] ?? "";
    expect(hiddenZoneFrontBlock).not.toContain("__MD_PAGE__");
  });
});

describe("buildCoverCss & buildTocCss (#195)", () => {
  it("generates cover CSS with page height, language-specific line/word breaks, and cover-image overlays", () => {
    const jaCoverCss = buildCoverCss({
      fullPageHeight: "calc(var(--pagedjs-pagebox-height, 297mm) - 0.5mm)",
      coverLineBreak: "strict",
      coverWordBreak: "auto-phrase",
    });

    expect(jaCoverCss).toContain("height: calc(var(--pagedjs-pagebox-height, 297mm) - 0.5mm);");
    expect(jaCoverCss).toContain("line-break: strict;");
    expect(jaCoverCss).toContain("word-break: auto-phrase;");
    expect(jaCoverCss).toContain(".doc-cover.has-cover-image {");
    expect(jaCoverCss).toContain(".theme-minimal .cover-meta {");

    const enCoverCss = buildCoverCss({
      fullPageHeight: "calc(var(--pagedjs-pagebox-height, 182mm) - 0.5mm)",
      coverLineBreak: "auto",
      coverWordBreak: "normal",
    });

    expect(enCoverCss).toContain("height: calc(var(--pagedjs-pagebox-height, 182mm) - 0.5mm);");
    expect(enCoverCss).toContain("line-break: auto;");
    expect(enCoverCss).toContain("word-break: normal;");
  });

  it("styles .cover-top right-aligned layout and .cover-confidential across base themes and image overlays (#270, #320)", () => {
    const css = buildCoverCss({
      fullPageHeight: "calc(var(--pagedjs-pagebox-height, 297mm) - 0.5mm)",
      coverLineBreak: "strict",
      coverWordBreak: "auto-phrase",
    });

    const coverTopMatch = css.match(/\n    \.cover-top \{[\s\S]*?\n    \}/);
    expect(coverTopMatch).not.toBeNull();
    const coverTopRule = coverTopMatch![0];
    expect(coverTopRule).toContain("display: flex;");
    expect(coverTopRule).toContain("justify-content: space-between;");
    expect(coverTopRule).toContain("align-items: flex-start;");
    expect(coverTopRule).toContain("gap: 6mm;");

    const imageCoverTopMatch = css.match(
      /\.doc-cover\.has-cover-image \.cover-top \{[\s\S]*?\n      \}/
    );
    expect(imageCoverTopMatch).not.toBeNull();
    expect(imageCoverTopMatch![0]).toContain("justify-content: space-between;");
    expect(imageCoverTopMatch![0]).toContain("align-items: flex-start;");
    expect(imageCoverTopMatch![0]).toContain("gap: 6mm;");

    const confidentialMatch = css.match(
      /\n    \.cover-confidential \{[\s\S]*?\n    \}/
    );
    expect(confidentialMatch).not.toBeNull();
    const confidentialRule = confidentialMatch![0];
    expect(confidentialRule).toContain("margin-left: auto;");
    expect(confidentialRule).toContain("font-size: 11pt;");
    expect(confidentialRule).toContain("font-weight: 700;");
    expect(confidentialRule).toContain("letter-spacing: 0.12em;");
    expect(confidentialRule).toContain("text-indent: 0.12em;");
    expect(confidentialRule).toContain("padding: 1.8mm 4.5mm;");
    expect(confidentialRule).toContain("border: 1pt solid currentColor;");
    expect(confidentialRule).toContain("border-radius: 0;");
    expect(confidentialRule).toContain("white-space: nowrap;");
    expect(confidentialRule).toContain("flex-shrink: 0;");
    expect(confidentialRule).toContain("-webkit-print-color-adjust: exact;");
    expect(confidentialRule).toContain("print-color-adjust: exact;");
    expect(confidentialRule).not.toContain("background-color:");

    const lightFadeMatch = css.match(
      /\.doc-cover\.has-cover-image\.cover-overlay-light-fade \.cover-confidential,\s*\.doc-cover\.has-cover-image\.cover-overlay-none-dark \.cover-confidential \{[\s\S]*?\n      \}/
    );
    expect(lightFadeMatch).not.toBeNull();
    expect(lightFadeMatch![0]).toContain("color: #0f172a;");
    expect(lightFadeMatch![0]).toContain("border-color: rgba(15, 23, 42, 0.72);");
    expect(lightFadeMatch![0]).toContain("background-color: #ffffff;");

    const darkAndNoneMatch = css.match(
      /\.doc-cover\.has-cover-image\.cover-overlay-dark-fade \.cover-confidential,\s*\.doc-cover\.has-cover-image\.cover-overlay-none \.cover-confidential \{[\s\S]*?\n      \}/
    );
    expect(darkAndNoneMatch).not.toBeNull();
    expect(darkAndNoneMatch![0]).toContain("color: #ffffff;");
    expect(darkAndNoneMatch![0]).toContain("border-color: rgba(255, 255, 255, 0.85);");
    expect(darkAndNoneMatch![0]).toContain("background-color: rgba(15, 23, 42, 0.88);");
  });

  it("applies light-fade dark text, border, and badge colors to cover-overlay-none-dark and backcover-overlay-none-dark (#292)", () => {
    const coverCss = buildCoverCss({
      fullPageHeight: "calc(var(--pagedjs-pagebox-height, 297mm) - 0.5mm)",
      coverLineBreak: "strict",
      coverWordBreak: "auto-phrase",
    });

    expect(coverCss).toContain(
      ".doc-cover.has-cover-image.cover-overlay-light-fade .cover-title,\n      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-title {\n        color: var(--doc-primary);\n      }"
    );
    expect(coverCss).toContain(
      ".doc-cover.has-cover-image.cover-overlay-light-fade .cover-subtitle,\n      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-subtitle {"
    );
    expect(coverCss).toContain(
      ".doc-cover.has-cover-image.cover-overlay-light-fade .cover-recipient,\n      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-recipient {"
    );
    expect(coverCss).toContain(
      ".doc-cover.has-cover-image.cover-overlay-light-fade .cover-author,\n      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-author {"
    );
    expect(coverCss).toContain(
      ".doc-cover.has-cover-image.cover-overlay-light-fade .cover-date,\n      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-date {"
    );
    expect(coverCss).toContain(
      ".doc-cover.has-cover-image.cover-overlay-light-fade .cover-meta,\n      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-meta {\n        border-top: 0.5pt solid rgba(15, 23, 42, 0.16);\n      }"
    );
    expect(coverCss).toContain(
      ".doc-cover.has-cover-image.cover-overlay-light-fade .cover-confidential,\n      .doc-cover.has-cover-image.cover-overlay-none-dark .cover-confidential {"
    );

    const fullCss = buildPagedMediaCss(DEFAULT_FRONTMATTER);
    expect(fullCss).toContain(
      ".doc-backcover.has-backcover-image.backcover-overlay-none .backcover-bg-overlay,\n      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-bg-overlay {\n        display: none;\n      }"
    );
    expect(fullCss).toContain(
      ".doc-backcover.has-backcover-image.backcover-overlay-light-fade .backcover-inner,\n      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-inner {\n        border-top: 1pt solid var(--doc-border);\n      }"
    );
    expect(fullCss).toContain(
      ".doc-backcover.has-backcover-image.backcover-overlay-light-fade .backcover-title,\n      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-title {\n        color: var(--doc-primary);\n      }"
    );
    expect(fullCss).toContain(
      ".doc-backcover.has-backcover-image.backcover-overlay-light-fade .backcover-divider,\n      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-divider {\n        background-color: var(--doc-accent);\n      }"
    );
    expect(fullCss).toContain(
      ".doc-backcover.has-backcover-image.backcover-overlay-light-fade .backcover-text,\n      .doc-backcover.has-backcover-image.backcover-overlay-light-fade .backcover-meta,\n      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-text,\n      .doc-backcover.has-backcover-image.backcover-overlay-none-dark .backcover-meta {\n        color: var(--doc-muted);\n      }"
    );
  });

  it("sets explicit height and auto width on .cover-logo img so viewBox-only SVGs render reliably (#291)", () => {
    const coverCss = buildCoverCss({
      fullPageHeight: "calc(var(--pagedjs-pagebox-height, 297mm) - 0.5mm)",
      coverLineBreak: "strict",
      coverWordBreak: "auto-phrase",
    });

    const logoImgMatch = coverCss.match(
      /\n    \.cover-logo img \{[\s\S]*?\n    \}/
    );
    expect(logoImgMatch).not.toBeNull();
    const logoImgRule = logoImgMatch![0];
    expect(logoImgRule).toContain("display: block;");
    expect(logoImgRule).toContain("height: 18mm;");
    expect(logoImgRule).toContain("width: auto;");
    expect(logoImgRule).toContain("max-height: 18mm;");
    expect(logoImgRule).toContain("max-width: 60mm;");
    expect(logoImgRule).toContain("object-fit: contain;");
  });

  it("unifies base cover three-section layout and padding with cover-image layout while preserving theme and image-specific overrides (#322)", () => {
    const css = buildCoverCss({
      fullPageHeight: "calc(var(--pagedjs-pagebox-height, 297mm) - 0.5mm)",
      coverLineBreak: "strict",
      coverWordBreak: "auto-phrase",
    });

    const baseCoverMatch = css.match(/^\.doc-cover \{[\s\S]*?\n    \}/);
    expect(baseCoverMatch).not.toBeNull();
    expect(baseCoverMatch![0]).toContain("padding: 24mm 22mm;");
    expect(baseCoverMatch![0]).not.toContain("padding: 28mm 24mm;");

    const minimalCoverMatch = css.match(
      /\n    \.theme-minimal \.doc-cover \{[\s\S]*?\n    \}/
    );
    expect(minimalCoverMatch).not.toBeNull();
    expect(minimalCoverMatch![0]).toContain(
      "border-left: 6mm solid var(--doc-primary);"
    );

    const coverInnerMatch = css.match(/\n    \.cover-inner \{[\s\S]*?\n    \}/);
    expect(coverInnerMatch).not.toBeNull();
    const coverInnerRule = coverInnerMatch![0];
    expect(coverInnerRule).toContain("height: 100%;");
    expect(coverInnerRule).toContain("display: flex;");
    expect(coverInnerRule).toContain("flex-direction: column;");
    expect(coverInnerRule).toContain("justify-content: space-between;");
    expect(coverInnerRule).toContain("gap: 0;");
    expect(coverInnerRule).not.toContain("gap: 10mm;");

    const coverTopMatch = css.match(/\n    \.cover-top \{[\s\S]*?\n    \}/);
    expect(coverTopMatch).not.toBeNull();
    expect(coverTopMatch![0]).toContain("min-height: 14mm;");

    const coverCenterMatch = css.match(
      /\n    \.cover-center \{[\s\S]*?\n    \}/
    );
    expect(coverCenterMatch).not.toBeNull();
    expect(coverCenterMatch![0]).toContain("margin: auto 0;");
    expect(coverCenterMatch![0]).toContain("padding-top: 8mm;");

    const coverMetaMatch = css.match(/\n    \.cover-meta \{[\s\S]*?\n    \}/);
    expect(coverMetaMatch).not.toBeNull();
    expect(coverMetaMatch![0]).toContain("margin-top: 0;");
    expect(coverMetaMatch![0]).not.toContain("margin-top: 18mm;");

    const imageCoverMatch = css.match(
      /\.doc-cover\.has-cover-image \{[\s\S]*?\n      \}/
    );
    expect(imageCoverMatch).not.toBeNull();
    expect(imageCoverMatch![0]).toContain("position: relative;");
    expect(imageCoverMatch![0]).toContain(
      "background-color: transparent !important;"
    );
    expect(imageCoverMatch![0]).toContain("border-left: none !important;");

    const imageInnerMatch = css.match(
      /\.doc-cover\.has-cover-image \.cover-inner \{[\s\S]*?\n      \}/
    );
    expect(imageInnerMatch).not.toBeNull();
    expect(imageInnerMatch![0]).toContain("position: relative;");
    expect(imageInnerMatch![0]).toContain("z-index: 2;");

    const imageCenterMatch = css.match(
      /\.doc-cover\.has-cover-image \.cover-center \{[\s\S]*?\n      \}/
    );
    expect(imageCenterMatch).not.toBeNull();
    expect(imageCenterMatch![0]).toContain("max-width: 78%;");

    const imageAccentBarMatch = css.match(
      /\.doc-cover\.has-cover-image \.cover-accent-bar \{[\s\S]*?\n      \}/
    );
    expect(imageAccentBarMatch).not.toBeNull();
    expect(imageAccentBarMatch![0]).toContain("display: none;");

    const imageTitleMatch = css.match(
      /\.doc-cover\.has-cover-image \.cover-title \{[\s\S]*?\n      \}/
    );
    expect(imageTitleMatch).not.toBeNull();
    expect(imageTitleMatch![0]).toContain("font-size: 22pt;");

    const imageMetaMatch = css.match(
      /\.doc-cover\.has-cover-image \.cover-meta \{[\s\S]*?\n      \}/
    );
    expect(imageMetaMatch).not.toBeNull();
    expect(imageMetaMatch![0]).toContain("max-width: 65%;");
  });

  it("generates TOC CSS switching named page between toc and zone-front", () => {
    const defaultTocCss = buildTocCss(false);
    expect(defaultTocCss).toContain(".doc-toc {\n      page: toc;");
    expect(defaultTocCss).toContain(".doc-frontmatter {");
    expect(defaultTocCss).toContain(".toc-heading {");
    expect(defaultTocCss).toContain(".toc-empty {");

    const zonedTocCss = buildTocCss(true);
    expect(zonedTocCss).toContain(".doc-toc {\n      page: zone-front;");
    expect(zonedTocCss).not.toContain("page: toc;");
  });

  it("produces byte-for-byte identical CSS to pre-split output across representative cover, TOC, and theme combinations", () => {
    const sha256 = (value: string) =>
      createHash("sha256").update(value, "utf8").digest("hex");

    const cases = [
      {
        name: "business theme / cover on (with cover_image) / TOC on / ja",
        fm: {
          ...DEFAULT_FRONTMATTER,
          date: "2026-11-14",
          theme: "business" as const,
          cover: true,
          cover_image: "https://example.com/cover.png",
          toc: true,
          lang: "ja" as const,
        },
        assets: {},
        options: {},
        expectedLength: 48801,
        expectedSha256:
          "183f859715afee43f9c6148eed5dc773cfad6fa320627d362a521fe486cb4ac4",
      },
      {
        name: "business theme / cover off / TOC off / ja",
        fm: {
          ...DEFAULT_FRONTMATTER,
          date: "2026-11-14",
          theme: "business" as const,
          cover: false,
          cover_image: "",
          toc: false,
          lang: "ja" as const,
        },
        assets: {},
        options: {},
        expectedLength: 48809,
        expectedSha256:
          "de915dabad0d72127cba6ba385a419782dab33e906def67d40d543bb83924105",
      },
      {
        name: "minimal theme / cover on / TOC on in front zone / en",
        fm: {
          ...DEFAULT_FRONTMATTER,
          date: "2026-11-14",
          theme: "minimal" as const,
          cover: true,
          cover_image: "",
          toc: true,
          lang: "en" as const,
        },
        assets: {},
        options: {
          zones: parseDocumentZones("<!-- mainmatter -->\n# Chapter 1"),
        },
        expectedLength: 49022,
        expectedSha256:
          "30b8eba0901a53af71acc4f20b9e24cb380b26f87d08ea0e567c841f07fc9795",
      },
      {
        name: "technical theme / cover off / TOC on / B5 landscape",
        fm: {
          ...DEFAULT_FRONTMATTER,
          date: "2026-11-14",
          theme: "technical" as const,
          cover: false,
          cover_image: "",
          toc: true,
          page_size: "B5" as const,
          orientation: "landscape" as const,
        },
        assets: {},
        options: {},
        expectedLength: 48839,
        expectedSha256:
          "c3cea383cf57d409d8dc29b97d12b26b96c8b5bf3c78b5e6ddfe7d6577ecdff5",
      },
      {
        name: "technical theme / cover on (with coverImageUrl asset) / TOC off",
        fm: {
          ...DEFAULT_FRONTMATTER,
          date: "2026-11-14",
          theme: "technical" as const,
          cover: true,
          toc: false,
        },
        assets: { coverImageUrl: "https://example.com/asset-cover.png" },
        options: {},
        expectedLength: 48830,
        expectedSha256:
          "41eadaa190a77a80c4ee85bf8c614fb3cf1c629aa572338de655227f446d4954",
      },
    ];

    for (const testCase of cases) {
      const css = buildPagedMediaCss(
        testCase.fm,
        testCase.assets,
        testCase.options
      );
      expect(css.length, `${testCase.name}: byte length`).toBe(
        testCase.expectedLength
      );
      expect(sha256(css), `${testCase.name}: sha256`).toBe(
        testCase.expectedSha256
      );
    }
  });
});

describe("buildBadgeCss, buildColorBarCss & buildCardCss (#202)", () => {
  it("generates badge CSS with base badge styles and severity/status/generic variants", () => {
    const css = buildBadgeCss();

    expect(css).toContain("/* 特定単語バッジ */");
    expect(css).toContain(".doc-badge {");
    expect(css).toContain(".doc-badge-critical {");
    expect(css).toContain(".doc-badge-high {");
    expect(css).toContain(".doc-badge-open {");
    expect(css).toContain(".doc-badge-fixed {");
    expect(css).toContain(".doc-badge-not-retested {");
    expect(css).toContain(".doc-badge-generic {");
  });

  it("generates color bar CSS with Flexbox track, segments, legend, and print color preservation", () => {
    const css = buildColorBarCss();

    expect(css).toContain("/* カラーバー（割合積み上げ棒） */");
    expect(css).toContain(".doc-colorbar {");
    expect(css).toContain(".doc-colorbar-track {");
    expect(css).toContain(".doc-colorbar-segment {");
    expect(css).toContain(".doc-colorbar-segment-label {");
    expect(css).toContain(".doc-colorbar-empty {");
    expect(css).toContain(".doc-colorbar-legend {");
    expect(css).toContain(".doc-colorbar-swatch {");
    expect(css).toContain(".doc-colorbar-total {");
    expect(css).toContain("print-color-adjust: exact;");
  });

  it("generates card CSS with 2-4 column grid layouts, card typography, and accent variants", () => {
    const css = buildCardCss();

    expect(css).toContain("/* カードブロック（サマリー／KPIカード） */");
    expect(css).toContain(".doc-cards {");
    expect(css).toContain(".doc-cards-cols-2 {");
    expect(css).toContain(".doc-cards-cols-3 {");
    expect(css).toContain(".doc-cards-cols-4 {");
    expect(css).toContain(".doc-card {");
    expect(css).toContain(".doc-card-label {");
    expect(css).toContain(".doc-card-value {");
    expect(css).toContain(".doc-card-note {");
    expect(css).toContain(".doc-card-accent-critical {");
    expect(css).toContain(".doc-card-accent-none {");
  });

  it("embeds badge, color bar, and card CSS consecutively inside buildPagedMediaCss", () => {
    const badgeCss = buildBadgeCss();
    const colorBarCss = buildColorBarCss();
    const cardCss = buildCardCss();
    const fullCss = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const badgeIdx = fullCss.indexOf(badgeCss);
    const colorBarIdx = fullCss.indexOf(colorBarCss);
    const cardIdx = fullCss.indexOf(cardCss);

    expect(badgeIdx).toBeGreaterThan(-1);
    expect(colorBarIdx).toBeGreaterThan(badgeIdx);
    expect(cardIdx).toBeGreaterThan(colorBarIdx);
    expect(fullCss).toContain(
      `    ${badgeCss}\n\n    ${colorBarCss}\n\n    ${cardCss}`
    );
  });
});

describe("buildChartCss (#205)", () => {
  it("generates chart CSS with SVG layout, legend, swatch print color preservation, and total row", () => {
    const css = buildChartCss();

    expect(css).toContain("/* 円グラフ／ドーナツグラフ（純SVGベクター） */");
    expect(css).toContain(".doc-chart {");
    expect(css).toContain(".doc-chart-title {");
    expect(css).toContain(".doc-chart-body {");
    expect(css).toContain(".doc-chart-svg {");
    expect(css).toContain(".doc-chart-legend {");
    expect(css).toContain(".doc-chart-legend-item {");
    expect(css).toContain(".doc-chart-swatch {");
    expect(css).toContain(".doc-chart-legend-label {");
    expect(css).toContain(".doc-chart-legend-value {");
    expect(css).toContain(".doc-chart-total {");
    expect(css).toContain("print-color-adjust: exact;");
  });

  it("embeds chart CSS immediately after card CSS inside buildPagedMediaCss", () => {
    const cardCss = buildCardCss();
    const chartCss = buildChartCss();
    const fullCss = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const cardIdx = fullCss.indexOf(cardCss);
    const chartIdx = fullCss.indexOf(chartCss);

    expect(cardIdx).toBeGreaterThan(-1);
    expect(chartIdx).toBeGreaterThan(cardIdx);
    expect(fullCss).toContain(`    ${cardCss}\n\n    ${chartCss}`);
  });
});

describe("KaTeX display containment CSS (#243)", () => {
  it("constrains .katex-display horizontally while keeping vertical overflow visible and inline math untouched", () => {
    const css = buildPagedMediaCss(DEFAULT_FRONTMATTER);

    const displayMatch = css.match(/\.katex-display \{[\s\S]*?\n    \}/);
    expect(displayMatch).not.toBeNull();
    const displayRule = displayMatch![0];

    expect(displayRule).toContain("max-width: 100%;");
    expect(displayRule).toContain("overflow-x: hidden;");
    expect(displayRule).toContain("overflow-x: clip;");
    expect(displayRule).toContain("overflow-y: visible;");
    expect(displayRule).toContain("break-inside: avoid;");
    expect(displayRule).toContain("page-break-inside: avoid;");

    const innerMatch = css.match(/\.katex-display > \.katex \{[\s\S]*?\n    \}/);
    expect(innerMatch).not.toBeNull();
    expect(innerMatch![0]).toContain("max-width: 100%;");

    // インライン数式（単独 .katex）には上書きスタイルを当てないこと
    expect(css).not.toMatch(/(?<!\.katex-display > )\.katex \{/);
  });
});

describe("buildPreviewPageVisibilityCss (#258)", () => {
  it("applies content-visibility: auto with page-dimension contain-intrinsic-size on screen and resets to visible/none on print", () => {
    const css = buildPreviewPageVisibilityCss("A4", "portrait");

    const screenMatch = css.match(/@media screen \{[\s\S]*?\n\}/);
    expect(screenMatch).not.toBeNull();
    const screenBlock = screenMatch![0];
    expect(screenBlock).toContain(
      ".paged-preview-canvas.is-page-visibility-auto .pagedjs_page {"
    );
    expect(screenBlock).toContain("content-visibility: auto;");
    expect(screenBlock).toContain("contain-intrinsic-size: 210mm 297mm;");

    const printMatch = css.match(/@media print \{[\s\S]*?\n\}/);
    expect(printMatch).not.toBeNull();
    const printBlock = printMatch![0];
    expect(printBlock).toContain(
      ".paged-preview-canvas.is-page-visibility-auto .pagedjs_page,"
    );
    expect(printBlock).toContain(".paged-preview-canvas .pagedjs_page {");
    expect(printBlock).toContain("content-visibility: visible !important;");
    expect(printBlock).toContain("contain-intrinsic-size: none !important;");
  });

  it("adapts contain-intrinsic-size to page size and landscape orientation and falls back safely on unknown sizes", () => {
    expect(buildPreviewPageVisibilityCss("A4", "landscape")).toContain(
      "contain-intrinsic-size: 297mm 210mm;"
    );
    expect(buildPreviewPageVisibilityCss("A5", "portrait")).toContain(
      "contain-intrinsic-size: 148mm 210mm;"
    );
    expect(buildPreviewPageVisibilityCss("B5", "landscape")).toContain(
      "contain-intrinsic-size: 257mm 182mm;"
    );
    expect(buildPreviewPageVisibilityCss("Letter", "portrait")).toContain(
      "contain-intrinsic-size: 8.5in 11in;"
    );
    expect(
      buildPreviewPageVisibilityCss("Unknown" as PageSize, "portrait")
    ).toContain("contain-intrinsic-size: 210mm 297mm;");
  });

  it("shouldEnablePageVisibilityCulling enables off-screen culling only at or above the long-document threshold", () => {
    expect(shouldEnablePageVisibilityCulling(0)).toBe(false);
    expect(shouldEnablePageVisibilityCulling(1)).toBe(false);
    expect(
      shouldEnablePageVisibilityCulling(OFFSCREEN_PAGE_VISIBILITY_THRESHOLD - 1)
    ).toBe(false);
    expect(
      shouldEnablePageVisibilityCulling(OFFSCREEN_PAGE_VISIBILITY_THRESHOLD)
    ).toBe(true);
    expect(shouldEnablePageVisibilityCulling(100)).toBe(true);
    expect(shouldEnablePageVisibilityCulling(-5)).toBe(false);
    expect(shouldEnablePageVisibilityCulling(Number.NaN)).toBe(false);
    expect(shouldEnablePageVisibilityCulling(Number.POSITIVE_INFINITY)).toBe(
      false
    );
  });
});
