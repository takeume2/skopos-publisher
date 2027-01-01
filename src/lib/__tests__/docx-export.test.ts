import { describe, it, expect } from "vitest";
import { deflateSync, inflateRawSync } from "node:zlib";
import {
  exportMarkdownToDocxBuffer,
} from "@/lib/docx/export-docx";
import {
  DOCX_MARGIN_BOTTOM_MM,
  DOCX_MARGIN_LEFT_MM,
  DOCX_MARGIN_RIGHT_MM,
  DOCX_MARGIN_TOP_MM,
  mixHexWithWhite,
  resolveDocxHeadingStyle,
  resolveDocxPageLayout,
  resolveDocxTheme,
} from "@/lib/docx/theme";
import {
  buildUnresolvedImagePlaceholder,
  decodeDocxRasterDataUrl,
  scaleImageDimensions,
} from "@/lib/docx/assets";
import {
  collectLinkDefinitions,
  convertMdastToDocxBlocks,
  isJapaneseChar,
  joinSoftLineBreaks,
  parseMarkdownToMdast,
} from "@/lib/docx/convert-body";
import { buildUnnumberedCoverSectionProperties } from "@/lib/docx/header-footer";
import {
  DEFAULT_FRONTMATTER,
  type PageOrientation,
  type PageSize,
} from "@/types/document";

/**
 * Minimal pure-Node ZIP entry extractor (reads Central Directory + inflates DEFLATE entries)
 * so tests inspect the actual OOXML emitted by the `docx` library without extra dependencies.
 */
function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  // Locate End of Central Directory signature (0x06054b50)
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: EOCD signature not found");
  }

  const cdEntries = buffer.readUInt16LE(eocdOffset + 10);
  let offset = buffer.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < cdEntries; i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("Invalid ZIP central directory header");
    }
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawData = buffer.subarray(dataStart, dataStart + compressedSize);

    const content =
      compressionMethod === 0
        ? Buffer.from(rawData)
        : compressionMethod === 8
          ? inflateRawSync(rawData)
          : Buffer.alloc(0);

    entries.set(name, content);
    offset += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

function getZipText(entries: Map<string, Buffer>, path: string): string {
  const buf = entries.get(path);
  if (!buf) return "";
  return buf.toString("utf8");
}

// 1x1 solid blue PNG (valid PNG header + IHDR + IDAT + IEND)
const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("docx export Phase 1 (#97)", () => {
  it("generates a valid .docx ZIP with updateFields enabled and matching page layout/margins", async () => {
    const md = `---
title: "提案書サンプル"
author: "テスト著者"
date: "2026-12-18"
cover: false
back_cover: false
page_size: "B5"
orientation: "landscape"
header_left: "{title}"
header_right: "{date}"
footer_left: "{author}"
footer_right: "{page} / {pages}"
---

# 第1章 はじめに

本文の段落です。**太字**と*斜体*と\`inlineCode\`を含みます。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    expect(buf[0]).toBe(0x50); // 'P'
    expect(buf[1]).toBe(0x4b); // 'K'

    const entries = readZipEntries(buf);
    const settingsXml = getZipText(entries, "word/settings.xml");
    expect(settingsXml).toContain("<w:updateFields/>");

    const docXml = getZipText(entries, "word/document.xml");
    // B5 landscape: 257mm width x 182mm height (docx swaps w/h on landscape)
    expect(docXml).toContain('w:orient="landscape"');
    const pgSzMatch = docXml.match(/<w:pgSz[^>]*w:w="(\d+)"[^>]*w:h="(\d+)"/);
    expect(pgSzMatch).not.toBeNull();
    expect(Number(pgSzMatch![1])).toBeGreaterThan(Number(pgSzMatch![2]));

    // Margins: 22mm top/bottom (1247 twips), 18mm left/right (1020 twips)
    expect(DOCX_MARGIN_TOP_MM).toBe(22);
    expect(DOCX_MARGIN_BOTTOM_MM).toBe(22);
    expect(DOCX_MARGIN_LEFT_MM).toBe(18);
    expect(DOCX_MARGIN_RIGHT_MM).toBe(18);
    expect(docXml).toContain('w:top="1247"');
    expect(docXml).toContain('w:bottom="1247"');
    expect(docXml).toContain('w:left="1020"');
    expect(docXml).toContain('w:right="1020"');

    // Header/Footer expansion + SECTIONPAGES unified field (section 1 = standalone TOC, section 2 = body)
    const headerXml = getZipText(entries, "word/header2.xml");
    expect(headerXml).toContain("提案書サンプル");
    expect(headerXml).toContain("2026-12-18");

    const footerXml = getZipText(entries, "word/footer2.xml");
    expect(footerXml).toContain("テスト著者");
    expect(footerXml).toContain("PAGE");
    expect(footerXml).toContain("SECTIONPAGES");
    expect(footerXml).not.toContain("NUMPAGES");
  });

  it("converts headings (h1-h3 highlight with h3 weaker than h2), lists, links, pagebreaks, and repeated footnotes safely", async () => {
    const md = `---
title: "本文変換テスト"
theme: "business"
heading_highlight: "tinted"
---

# 大見出し

## 中見出し

### 小見出し

- 箇条書き1
  - ネスト箇条書き
- 箇条書き2

1. 番号リスト1
2. 番号リスト2

外部リンク: [Skopos](https://example.com/skopos)

脚注テスト: 最初の参照[^1]と二回目の参照[^1]。

<!-- pagebreak -->

2ページ目の本文です。

\\newpage

3ページ目の本文です。

[^1]: 共通の脚注テキストです。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const relsXml = getZipText(entries, "word/_rels/document.xml.rels");
    const footnotesXml = getZipText(entries, "word/footnotes.xml");

    // Headings & lists
    expect(docXml).toContain("大見出し");
    expect(docXml).toContain("中見出し");
    expect(docXml).toContain("小見出し");
    expect(docXml).toContain("箇条書き1");
    expect(docXml).toContain("ネスト箇条書き");
    expect(docXml).toContain("番号リスト1");

    // External hyperlink
    expect(docXml).toContain("<w:hyperlink");
    expect(relsXml).toContain("https://example.com/skopos");

    // Both <!-- pagebreak --> and \newpage become OOXML page breaks
    const pageBreakMatches = docXml.match(/<w:br w:type="page"\/>/g) ?? [];
    expect(pageBreakMatches.length).toBeGreaterThanOrEqual(2);

    // Repeated footnote references get distinct w:id values and proper <w:footnoteRef/>
    const refIds = Array.from(
      docXml.matchAll(/<w:footnoteReference[^>]*w:id="(\d+)"/g)
    ).map((m) => m[1]);
    expect(refIds).toEqual(["1", "2"]);
    expect(footnotesXml).toContain('<w:footnote w:id="1">');
    expect(footnotesXml).toContain('<w:footnote w:id="2">');
    expect(footnotesXml).toContain("<w:footnoteRef/>");
    expect(footnotesXml).toContain("共通の脚注テキストです。");
  });

  it("applies default heading highlights to h1-h3 with h3 visually lighter than h2", () => {
    const themeTinted = resolveDocxTheme(
      { ...DEFAULT_FRONTMATTER, theme: "business", heading_highlight: "tinted" },
      "ja"
    );
    const h1 = resolveDocxHeadingStyle(1, themeTinted);
    const h2 = resolveDocxHeadingStyle(2, themeTinted);
    const h3 = resolveDocxHeadingStyle(3, themeTinted);
    const h4 = resolveDocxHeadingStyle(4, themeTinted);

    expect(h1.shading?.fill).toBe(mixHexWithWhite(themeTinted.colors.primary, 0.1));
    expect(h2.shading?.fill).toBe(mixHexWithWhite(themeTinted.colors.accent, 0.09));
    expect(h3.shading?.fill).toBe(mixHexWithWhite(themeTinted.colors.accent, 0.04));
    expect((h3.leftBorder?.size ?? 0)).toBeLessThan(h2.leftBorder?.size ?? 0);
    expect(h4.shading).toBeUndefined();

    const themeSolid = resolveDocxTheme(
      { ...DEFAULT_FRONTMATTER, theme: "technical", heading_highlight: "solid" },
      "en"
    );
    const solidH1 = resolveDocxHeadingStyle(1, themeSolid);
    const solidH2 = resolveDocxHeadingStyle(2, themeSolid);
    const solidH3 = resolveDocxHeadingStyle(3, themeSolid);
    expect(solidH1.color).toBe("FFFFFF");
    expect(solidH2.shading?.fill).toBeDefined();
    expect(solidH3.shading).toBeUndefined();
    expect(solidH3.leftBorder?.size).toBeLessThan(solidH2.leftBorder?.size ?? 0);
  });

  it("embeds resolved asset: PNG data URLs, skips fetching external URLs, and renders framed placeholders for unresolved assets", async () => {
    const decoded = decodeDocxRasterDataUrl(SAMPLE_PNG_DATA_URL);
    expect(decoded).not.toBeNull();
    expect(decoded?.type).toBe("png");
    expect(decoded?.widthPx).toBe(1);
    expect(decoded?.heightPx).toBe(1);

    const md = `---
title: "画像テスト"
cover: false
back_cover: false
---

![埋め込み図](asset:diagram.png)

![未解決図](asset:missing-diagram.png)

![外部画像](https://example.com/external.png)
`;

    const buf = await exportMarkdownToDocxBuffer(
      md,
      { "asset:diagram.png": SAMPLE_PNG_DATA_URL },
      { locale: "ja" }
    );
    const entries = readZipEntries(buf);
    const mediaKeys = Array.from(entries.keys()).filter((k) =>
      k.startsWith("word/media/")
    );
    expect(mediaKeys.length).toBe(1);

    const docXml = getZipText(entries, "word/document.xml");
    expect(docXml).toContain("<w:drawing>");
    expect(docXml).toContain("[Image: missing-diagram.png (未解決図)]");
    expect(docXml).toContain("[Image: https://example.com/external.png (外部画像)]");

    // Unresolved placeholder helper builds a bordered table
    const theme = resolveDocxTheme(DEFAULT_FRONTMATTER, "ja");
    const placeholder = buildUnresolvedImagePlaceholder("foo.png", "Foo", theme);
    expect(placeholder).toBeDefined();
  });

  it("splits Word sections by zones with roman standalone frontmatter, reset mainmatter, and continue/prefix backmatter", async () => {
    const md = `---
title: "ゾーン文書"
author: "著者A"
cover: false
back_cover: false
footer_left: "{author}"
footer_right: "{page} / {pages}"
zone_page_numbering:
  front:
    style: "lower-roman"
    startMode: "restart"
    start: 1
  main:
    style: "decimal"
    startMode: "restart"
    start: 1
  back:
    style: "decimal"
    startMode: "restart"
    start: 1
    prefix: "A-"
---

# 序文

前付けの本文です。

<!-- mainmatter -->

# 第1章

本文のセクションです。

<!-- backmatter -->

# 付録A

後付けのセクションです。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    // 3 sections -> 3 <w:sectPr> elements with lowerRoman, decimal, decimal
    const sectPrMatches = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrMatches.length).toBe(3);

    expect(sectPrMatches[0]).toContain('w:fmt="lowerRoman"');
    expect(sectPrMatches[0]).toContain('w:start="1"');
    expect(sectPrMatches[1]).toContain('w:fmt="decimal"');
    expect(sectPrMatches[1]).toContain('w:start="1"');
    expect(sectPrMatches[2]).toContain('w:fmt="decimal"');
    expect(sectPrMatches[2]).toContain('w:start="1"');

    // Inspect all footer XML parts
    const footerXmls = Array.from(entries.keys())
      .filter((k) => /^word\/footer\d+\.xml$/.test(k))
      .sort()
      .map((k) => getZipText(entries, k));
    expect(footerXmls.length).toBe(3);

    // Front footer: standalone PAGE without SECTIONPAGES denominator and without footer_left
    const frontFooter = footerXmls.find(
      (xml) => xml.includes("PAGE") && !xml.includes("SECTIONPAGES")
    );
    expect(frontFooter).toBeDefined();
    expect(frontFooter).not.toContain("著者A");

    // Main footer: PAGE / SECTIONPAGES with footer_left
    const mainFooter = footerXmls.find(
      (xml) =>
        xml.includes("PAGE") &&
        xml.includes("SECTIONPAGES") &&
        !xml.includes("A-")
    );
    expect(mainFooter).toBeDefined();
    expect(mainFooter).toContain("著者A");

    // Back footer: prefix A- with PAGE / SECTIONPAGES
    const backFooter = footerXmls.find((xml) => xml.includes("A-"));
    expect(backFooter).toBeDefined();
    expect(backFooter).toContain("PAGE");
    expect(backFooter).toContain("SECTIONPAGES");
  });

  it("continues backmatter numbering from main by default when startMode is continue", async () => {
    const md = `---
title: "継続後付けテスト"
cover: false
back_cover: false
---

<!-- mainmatter -->

# 第1章

本文です。

<!-- backmatter -->

# 付録

後付けです。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const sectPrMatches = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrMatches.length).toBe(2);
    // First section resets to 1, second (backmatter continue) omits w:start so Word continues numbering
    expect(sectPrMatches[0]).toContain('w:start="1"');
    expect(sectPrMatches[1]).not.toContain("w:start=");
  });

  it("provides unnumbered cover section foundation with empty header/footer, no pageNumbers, and optional nextPage break", () => {
    const theme = resolveDocxTheme(DEFAULT_FRONTMATTER, "ja");
    const coverProps = buildUnnumberedCoverSectionProperties(theme);
    expect(coverProps.headers?.default).toBeDefined();
    expect(coverProps.footers?.default).toBeDefined();
    expect(coverProps.properties?.page?.pageNumbers).toBeUndefined();
    expect(coverProps.properties?.type).toBeUndefined();

    const backCoverProps = buildUnnumberedCoverSectionProperties(theme, {
      nextPage: true,
    });
    expect(backCoverProps.properties?.type).toBe("nextPage");
  });

  it("assigns distinct w:numId values to two separate ordered lists separated by body text", async () => {
    const md = `---
title: "複数番号リストテスト"
---

1. 最初のリスト項目A
2. 最初のリスト項目B

間に挟まる本文段落です。

1. 二番目のリスト項目X
2. 二番目のリスト項目Y
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    const numIds = Array.from(
      docXml.matchAll(/<w:numId w:val="(\d+)"/g)
    ).map((m) => m[1]);
    expect(numIds.length).toBe(4);
    expect(numIds[0]).toBe(numIds[1]);
    expect(numIds[2]).toBe(numIds[3]);
    expect(numIds[0]).not.toBe(numIds[2]);
  });

  it("does not emit <w:hyperlink> or relationships for unsafe URLs such as javascript: and data:", async () => {
    const md = `---
title: "危険URL検証"
---

- [JSリンク](javascript:alert(1))
- [Dataリンク](data:text/html,<script>alert(1)</script>)
- [安全なリンク](https://example.com/safe)
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const relsXml = getZipText(entries, "word/_rels/document.xml.rels");

    const hyperlinks = docXml.match(/<w:hyperlink\b/g) ?? [];
    expect(hyperlinks.length).toBe(1);
    expect(docXml).toContain("JSリンク");
    expect(docXml).toContain("Dataリンク");
    expect(docXml).toContain("安全なリンク");
    expect(relsXml).toContain("https://example.com/safe");
    expect(relsXml).not.toContain("javascript:");
    expect(relsXml).not.toContain("data:text/html");
  });

  it("renders tables with explicit tblGrid/gridCol widths, blockquotes, code blocks, and task lists without duplicate bullets", async () => {
    const md = `---
title: "ブロック要素テスト"
page_size: "A4"
orientation: "portrait"
---

| 項目 | 値 | 備考 |
| :--- | :---: | ---: |
| Alpha | 100 | OK |
| Beta | 200 | NG |

> これは引用ブロックのテキストです。

\`\`\`ts
const answer = 42;
console.log(answer);
\`\`\`

- [x] 完了タスク
- [ ] 未完了タスク
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    // Body markdown table grid with 3 explicit <w:gridCol w:w="...">
    const bodyTable = (docXml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) ?? []).find((t) =>
      t.includes("Alpha")
    );
    expect(bodyTable).toBeDefined();
    expect(bodyTable).toContain("<w:tblGrid>");
    const gridCols = Array.from(
      bodyTable!.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)
    ).map((m) => Number(m[1]));
    expect(gridCols.length).toBe(3);
    expect(gridCols.every((w) => w > 0)).toBe(true);
    expect(docXml).toContain("Alpha");
    expect(docXml).toContain("Beta");

    // Blockquote & code block
    expect(docXml).toContain("これは引用ブロックのテキストです。");
    expect(docXml).toContain("const answer = 42;");
    expect(docXml).toContain("console.log(answer);");

    // Task list uses checkbox characters without <w:numPr> bullet numbering
    expect(docXml).toContain("\u2611 ");
    expect(docXml).toContain("\u2610 ");
    expect(docXml).not.toContain("<w:numPr>");
  });

  it("preserves images and footnotes inside links without silently dropping them", async () => {
    const md = `---
title: "リンク内要素テスト"
---

[![図のリンク](asset:linked.png)](https://example.com/img-link)

[脚注付きリンク[^1]](https://example.com/fn-link)

[^1]: リンク内の脚注です。
`;

    const buf = await exportMarkdownToDocxBuffer(
      md,
      { "asset:linked.png": SAMPLE_PNG_DATA_URL },
      { locale: "ja" }
    );
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const footnotesXml = getZipText(entries, "word/footnotes.xml");

    expect(docXml).toContain("<w:drawing>");
    expect(docXml).toContain("<w:hyperlink");
    expect(docXml).toContain("<w:footnoteReference");
    expect(footnotesXml).toContain("リンク内の脚注です。");
  });

  it("attaches confidential labels to headers and footers for both standard and strict confidential_mode", async () => {
    for (const mode of ["standard", "strict"] as const) {
      const md = `---
title: "機密文書"
author: "作成者"
date: "2026-12-18"
cover: false
back_cover: false
confidential_mode: "${mode}"
confidential_label: "社外秘"
header_right: "{date}"
footer_left: "{author}"
---

本文です。
`;
      const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
      const entries = readZipEntries(buf);
      const headerXml = getZipText(entries, "word/header2.xml");
      const footerXml = getZipText(entries, "word/footer2.xml");

      expect(headerXml).toContain("社外秘 | 2026-12-18");
      expect(footerXml).toContain("作成者 | 社外秘");
    }
  });

  it("strips {page} and {pages} tokens from headers and footers when zone_page_numbering sets style to none", async () => {
    const md = `---
title: "番号非表示テスト"
author: "作成者"
cover: false
back_cover: false
header_left: "{title}"
header_right: "{page} / {pages}"
footer_left: "{author}"
footer_right: "{page} / {pages}"
zone_page_numbering:
  main:
    style: "none"
---

# 見出し

本文です。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const headerXml = getZipText(entries, "word/header2.xml");
    const footerXml = getZipText(entries, "word/footer2.xml");

    expect(headerXml).toContain("番号非表示テスト");
    expect(headerXml).not.toContain("PAGE");
    expect(headerXml).not.toContain("SECTIONPAGES");
    expect(footerXml).toContain("作成者");
    expect(footerXml).not.toContain("PAGE");
    expect(footerXml).not.toContain("SECTIONPAGES");
  });

  it("rejects corrupted/non-PNG bytes in a PNG data URL and falls back to placeholder without writing word/media/", async () => {
    const fakePngDataUrl = "data:image/png;base64,bm90LWEtcmVhbC1wbmc="; // "not-a-real-png"
    expect(decodeDocxRasterDataUrl(fakePngDataUrl)).toBeNull();

    // Also supports base64 payloads containing embedded newlines when valid
    const multilineValidPng = `data:image/png;base64,${SAMPLE_PNG_DATA_URL.split(",")[1].slice(0, 20)}\n${SAMPLE_PNG_DATA_URL.split(",")[1].slice(20)}`;
    expect(decodeDocxRasterDataUrl(multilineValidPng)?.type).toBe("png");

    const md = `---
title: "破損画像テスト"
cover: false
back_cover: false
---

![壊れた画像](asset:corrupted.png)
`;

    const buf = await exportMarkdownToDocxBuffer(
      md,
      { "asset:corrupted.png": fakePngDataUrl },
      { locale: "ja" }
    );
    const entries = readZipEntries(buf);
    const mediaKeys = Array.from(entries.keys()).filter((k) =>
      k.startsWith("word/media/")
    );
    expect(mediaKeys).toEqual([]);

    const docXml = getZipText(entries, "word/document.xml");
    expect(docXml).not.toContain("<w:drawing>");
    expect(docXml).toContain("[Image: corrupted.png (壊れた画像)]");
  });

  it("resolves cross-zone footnote references from frontmatter and mainmatter to definitions in backmatter without leaking stub text", async () => {
    const md = `---
title: "ゾーン跨ぎ脚注テスト"
cover: false
back_cover: false
---

# はじめに

前付の記述です[^fm1]。

<!-- mainmatter -->
# 本論

本文の最初の参照[^1]と、同じ脚注の再参照[^1]、さらに大文字小文字混在の参照[^NoteA]です。

<!-- backmatter -->
# 付録

付録の本文です。

[^fm1]: 前付向けの脚注定義です。
[^1]: 本文で複数回参照される脚注定義です。
[^NoteA]: 大文字小文字混在識別子の脚注定義です。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const footnotesXml = getZipText(entries, "word/footnotes.xml");

    // 4 footnote references (frontmatter [^fm1], mainmatter [^1] x2, [^NoteA]) with unique w:id values
    const refIds = Array.from(
      docXml.matchAll(/<w:footnoteReference[^>]*w:id="(\d+)"/g)
    ).map((m) => m[1]);
    expect(refIds).toEqual(["1", "2", "3", "4"]);

    // No raw footnote reference/definition syntax remains in body
    expect(docXml).not.toContain("[^");

    // Each reference has a matching footnote entry with <w:footnoteRef/> and real text
    for (const id of refIds) {
      expect(footnotesXml).toContain(`<w:footnote w:id="${id}">`);
    }
    const footnoteRefTags = footnotesXml.match(/<w:footnoteRef\/>/g) ?? [];
    expect(footnoteRefTags.length).toBeGreaterThanOrEqual(4);
    expect(footnotesXml).toContain("前付向けの脚注定義です。");
    expect(footnotesXml).toContain("本文で複数回参照される脚注定義です。");
    expect(footnotesXml).toContain("大文字小文字混在識別子の脚注定義です。");

    // Temporary dummy stub text ("_") must never leak into body or footnote XML text runs
    const extractTextRuns = (xml: string): string[] =>
      Array.from(xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)).map(
        (m) => m[1]
      );
    expect(extractTextRuns(docXml)).not.toContain("_");
    expect(extractTextRuns(footnotesXml)).not.toContain("_");
    expect(footnotesXml).not.toContain("[^");
  });
});

function buildSolidPngDataUrl(width: number, height: number): string {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const makeChunk = (type: string, data: Buffer): Buffer => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, "ascii");
    data.copy(out, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < 8 + data.length; i++) {
      crc ^= out[i];
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  // Minimal valid scanlines (1 filter byte + width * 3 bytes per row)
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  const idat = deflateSync(raw);
  const png = Buffer.concat([
    sig,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

function buildMinimalJpegBytes(width: number, height: number): Buffer {
  // SOI + SOF0 (length 11, 8-bit, H, W, 1 component) + EOI
  const buf = Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
  return buf;
}

function buildMinimalGifBytes(width: number, height: number): Buffer {
  const buf = Buffer.alloc(14);
  buf.write("GIF89a", 0, "ascii");
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  buf[13] = 0x3b;
  return buf;
}

function buildMinimalBmpBytes(width: number, height: number): Buffer {
  const buf = Buffer.alloc(26);
  buf.write("BM", 0, "ascii");
  buf.writeUInt32LE(26, 2);
  buf.writeUInt32LE(26, 10);
  buf.writeUInt32LE(12, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  return buf;
}

function parseRelationshipsMap(relsXml: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*?)\/>/g)) {
    const attrs = m[1];
    const id = attrs.match(/\bId="([^"]+)"/)?.[1];
    const target = attrs.match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target) {
      map.set(id, target);
    }
  }
  return map;
}

function resolveSectionHeaderFooterXml(
  sectPr: string,
  relsMap: Map<string, string>,
  entries: Map<string, Buffer>
): { headerXml: string; footerXml: string } {
  const headerRid = sectPr.match(/<w:headerReference[^>]*r:id="([^"]+)"/)?.[1];
  const footerRid = sectPr.match(/<w:footerReference[^>]*r:id="([^"]+)"/)?.[1];
  const headerTarget = headerRid ? relsMap.get(headerRid) : undefined;
  const footerTarget = footerRid ? relsMap.get(footerRid) : undefined;
  return {
    headerXml: headerTarget ? getZipText(entries, `word/${headerTarget}`) : "",
    footerXml: footerTarget ? getZipText(entries, `word/${footerTarget}`) : "",
  };
}

function assertWellFormedXml(xml: string, partName: string): void {
  // Reject unescaped ampersands anywhere in the XML part
  const unescapedAmp = xml.match(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/);
  expect(unescapedAmp, `${partName} has unescaped '&'`).toBeNull();

  // Strip XML declaration and comments, then validate tag nesting & text nodes
  const body = xml
    .replace(/<\?xml[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const stack: string[] = [];
  const tokenRe = /<(\/)?([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)(\/)?>|([^<]+)/g;
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(body)) !== null) {
    expect(m.index, `${partName} has malformed '<' at offset ${lastIndex}`).toBe(lastIndex);
    lastIndex = tokenRe.lastIndex;
    const [, isClose, tagName, attrs, isSelfClose, text] = m;
    if (text !== undefined) {
      expect(text, `${partName} has unescaped '>' in text node`).not.toContain(">");
      continue;
    }
    if (isClose) {
      const opened = stack.pop();
      expect(opened, `${partName} mismatched closing tag </${tagName}>`).toBe(tagName);
    } else if (!isSelfClose) {
      // Attribute values must not contain unescaped '<'
      expect(attrs, `${partName} malformed attributes on <${tagName}>`).not.toContain("<");
      stack.push(tagName);
    }
  }
  expect(lastIndex, `${partName} trailing unparsed XML`).toBe(body.length);
  expect(stack, `${partName} unclosed XML tags`).toEqual([]);
}

describe("docx export adversarial QA (#222)", () => {
  // ── 1. 複合・相互作用 ──────────────────────────────────────────────
  it("keeps section count, w:sectPr, w:pgNumType, and header/footer links intact with cover + all zones + col-widths table + image + footnotes + back cover", async () => {
    const logoPng = buildSolidPngDataUrl(40, 20);
    const bodyPng = buildSolidPngDataUrl(120, 80);
    const md = `---
title: "総合仕様書"
subtitle: "全機能統合テスト"
author: "品質保証部"
date: "2026-12-19"
cover: true
back_cover: true
logo: "asset:logo.png"
logo_position: "cover-and-header"
back_cover_text: "発行元: 品質保証部"
header_left: "{title}"
header_right: "{date}"
footer_left: "{author}"
footer_right: "{page} / {pages}"
zone_page_numbering:
  front:
    style: "lower-roman"
    start_mode: "restart"
    start: 1
  main:
    style: "decimal"
    start_mode: "restart"
    start: 1
  back:
    style: "decimal"
    start_mode: "restart"
    start: 1
    prefix: "A-"
---

# はじめに

前付の本文です[^f1]。

<!-- mainmatter -->
# 本論

<!-- col-widths: 20, 50, 30 -->

| 項目 | 説明 | 担当 |
| --- | --- | --- |
| 設計 | 基本設計書[^m1] | 開発 |
| 検証 | 結合テスト | QA |

![構成図](asset:arch.png)

<!-- backmatter -->
# 付録

付録セクションです。

[^f1]: 前付からの参照脚注です。
[^m1]: 本論表セルからの参照脚注です。
`;

    const buf = await exportMarkdownToDocxBuffer(
      md,
      { "asset:logo.png": logoPng, "asset:arch.png": bodyPng },
      { locale: "ja" }
    );
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const relsMap = parseRelationshipsMap(
      getZipText(entries, "word/_rels/document.xml.rels")
    );
    const footnotesXml = getZipText(entries, "word/footnotes.xml");

    // 5 sections: cover -> front -> main -> back -> back_cover
    const sectPrs: string[] = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs.length).toBe(5);

    const [coverSect, frontSect, mainSect, backSect, backCoverSect] = sectPrs;

    // Cover: unnumbered, no PAGE/SECTIONPAGES in linked header/footer
    expect(coverSect).not.toContain("w:start=");
    expect(coverSect).not.toContain("w:fmt=");
    const coverHf = resolveSectionHeaderFooterXml(coverSect, relsMap, entries);
    expect(coverHf.headerXml).not.toContain("PAGE");
    expect(coverHf.footerXml).not.toContain("PAGE");

    // Frontmatter: nextPage, lowerRoman start=1, empty header, footer has PAGE but no SECTIONPAGES
    expect(frontSect).toContain('<w:type w:val="nextPage"/>');
    expect(frontSect).toContain('w:fmt="lowerRoman"');
    expect(frontSect).toContain('w:start="1"');
    const frontHf = resolveSectionHeaderFooterXml(frontSect, relsMap, entries);
    expect(frontHf.headerXml).not.toContain("総合仕様書");
    expect(frontHf.footerXml).toContain("PAGE");
    expect(frontHf.footerXml).not.toContain("SECTIONPAGES");

    // Mainmatter: nextPage, decimal start=1, header has title + logo drawing, footer has PAGE + SECTIONPAGES
    expect(mainSect).toContain('<w:type w:val="nextPage"/>');
    expect(mainSect).toContain('w:fmt="decimal"');
    expect(mainSect).toContain('w:start="1"');
    const mainHf = resolveSectionHeaderFooterXml(mainSect, relsMap, entries);
    expect(mainHf.headerXml).toContain("総合仕様書");
    expect(mainHf.headerXml).toContain("<w:drawing>");
    expect(mainHf.footerXml).toContain("PAGE");
    expect(mainHf.footerXml).toContain("SECTIONPAGES");

    // Backmatter: nextPage, decimal start=1, footer has A- prefix + PAGE + SECTIONPAGES
    expect(backSect).toContain('<w:type w:val="nextPage"/>');
    expect(backSect).toContain('w:fmt="decimal"');
    expect(backSect).toContain('w:start="1"');
    const backHf = resolveSectionHeaderFooterXml(backSect, relsMap, entries);
    expect(backHf.headerXml).toContain("総合仕様書");
    expect(backHf.footerXml).toContain("A-");
    expect(backHf.footerXml).toContain("PAGE");
    expect(backHf.footerXml).toContain("SECTIONPAGES");

    // Back cover: nextPage, unnumbered, cell-level bottom alignment (no section vAlign), no PAGE/SECTIONPAGES
    expect(backCoverSect).toContain('<w:type w:val="nextPage"/>');
    expect(backCoverSect).not.toContain("<w:vAlign");
    expect(backCoverSect).not.toContain("w:start=");
    expect(backCoverSect).not.toContain("w:fmt=");
    const backCoverHf = resolveSectionHeaderFooterXml(backCoverSect, relsMap, entries);
    expect(backCoverHf.headerXml).not.toContain("PAGE");
    expect(backCoverHf.footerXml).not.toContain("PAGE");

    // col-widths fixed table with exact DXA total (excluding 1x1 cover/back-cover frame tables)
    const theme = resolveDocxTheme({ ...DEFAULT_FRONTMATTER }, "ja");
    const allTables = docXml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) ?? [];
    expect(allTables[0]).toContain('<w:vAlign w:val="center"/>');
    expect(allTables[allTables.length - 1]).toContain('<w:vAlign w:val="bottom"/>');
    const bodyTbl = allTables.find((t) => t.includes("基本設計書"));
    expect(bodyTbl).toBeDefined();
    expect(bodyTbl!).toContain('<w:tblLayout w:type="fixed"/>');
    const gridCols = Array.from(bodyTbl!.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)).map(
      (m) => Number(m[1])
    );
    expect(gridCols.length).toBe(3);
    expect(gridCols.reduce((a, b) => a + b, 0)).toBe(theme.pageLayout.contentWidthTwips);

    // Embedded images & cross-zone footnotes resolved
    const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(mediaKeys.length).toBeGreaterThanOrEqual(2);
    expect(docXml).toContain('name="構成図"');
    expect(footnotesXml).toContain("前付からの参照脚注です。");
    expect(footnotesXml).toContain("本論表セルからの参照脚注です。");
  });

  it("applies strict confidential watermark to zoned body sections while keeping cover and back cover headers clean", async () => {
    const md = `---
title: "機密統合文書"
author: "法務部"
cover: true
back_cover: true
confidential_mode: "strict"
confidential_label: "取扱注意"
---

前付内容

<!-- mainmatter -->
本論内容

<!-- backmatter -->
付録内容
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const relsMap = parseRelationshipsMap(
      getZipText(entries, "word/_rels/document.xml.rels")
    );
    const sectPrs: string[] = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs.length).toBe(5);

    const [coverSect, frontSect, mainSect, backSect, backCoverSect] = sectPrs;
    const coverHf = resolveSectionHeaderFooterXml(coverSect, relsMap, entries);
    const frontHf = resolveSectionHeaderFooterXml(frontSect, relsMap, entries);
    const mainHf = resolveSectionHeaderFooterXml(mainSect, relsMap, entries);
    const backHf = resolveSectionHeaderFooterXml(backSect, relsMap, entries);
    const backCoverHf = resolveSectionHeaderFooterXml(backCoverSect, relsMap, entries);

    // Cover & back cover do not carry watermark or confidential running labels
    expect(coverHf.headerXml).not.toContain("取扱注意");
    expect(backCoverHf.headerXml).not.toContain("取扱注意");

    // Frontmatter keeps strict watermark in header without running title
    expect(frontHf.headerXml).toContain("取扱注意");
    expect(frontHf.headerXml).not.toContain("機密統合文書");

    // Main & back keep both watermark and confidential header/footer labels
    expect(mainHf.headerXml).toContain("取扱注意");
    expect(mainHf.footerXml).toContain("取扱注意");
    expect(backHf.headerXml).toContain("取扱注意");
    expect(backHf.footerXml).toContain("取扱注意");
  });

  it("omits empty zones when explicit zone markers include empty frontmatter and backmatter alongside cover and back cover", async () => {
    const md = `---
title: "空ゾーン混在テスト"
cover: true
back_cover: true
---

<!-- mainmatter -->
# 本論のみ

実体のある本文です。

<!-- backmatter -->
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    // Empty front/back zones are dropped -> cover + main + back_cover = 3 sections
    const sectPrs: string[] = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs.length).toBe(3);
    expect(sectPrs[0]).not.toContain("w:fmt=");
    expect(sectPrs[1]).toContain('w:fmt="decimal"');
    expect(sectPrs[1]).toContain('w:start="1"');
    expect(sectPrs[1]).not.toContain("lowerRoman");
    expect(sectPrs[2]).not.toContain("<w:vAlign");
    expect(docXml).toContain('<w:vAlign w:val="bottom"/>');
    expect(docXml).toContain("実体のある本文です。");
  });

  // ── 2. 境界値・極端入力 ────────────────────────────────────────────
  it("produces valid .docx sections for empty body, frontmatter-only, and all-empty explicit zones", async () => {
    const cases = [
      "",
      `---\ntitle: "フロントマターのみ"\ncover: false\nback_cover: false\n---\n`,
      `---\ntitle: "全空ゾーン"\ncover: false\nback_cover: false\n---\n<!-- mainmatter -->\n\n<!-- backmatter -->\n`,
    ];

    for (const md of cases) {
      const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
      const entries = readZipEntries(buf);
      const docXml = getZipText(entries, "word/document.xml");

      expect(docXml).toContain("<w:body>");
      expect(docXml).toContain("<w:p");
      expect(docXml).toContain("<w:sectPr");
      assertWellFormedXml(docXml, "word/document.xml");
    }
  });

  it("handles CRLF line endings and properly XML-escapes special characters (< > & \" ') across title, body, headers, footnotes, and image alt text", async () => {
    const validPng = buildSolidPngDataUrl(16, 16);
    const md = [
      "---",
      `title: "R&D <Alpha> 'Beta' \\"Gamma\\""`,
      `author: "Tom & Jerry <QA>"`,
      `header_left: "{title}"`,
      `footer_left: "{author}"`,
      "cover: false",
      "back_cover: false",
      "---",
      "",
      "# 見出し <1> & '2'",
      "",
      `本文の特殊文字: 1 < 2 && 3 > 2, "quoted" & 'single'[^sp1]。`,
      "",
      `![図 <A&B> "C" 'D'](asset:ok.png)`,
      "",
      `![未解決 <X&Y>](asset:missing.png)`,
      "",
      `[^sp1]: 脚注 a < b & "value" 'ok' > 0 \`<tag>\``,
      "",
    ].join("\r\n");

    const buf = await exportMarkdownToDocxBuffer(
      md,
      { "asset:ok.png": validPng },
      { locale: "ja" }
    );
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const headerXml = getZipText(entries, "word/header2.xml");
    const footerXml = getZipText(entries, "word/footer2.xml");
    const footnotesXml = getZipText(entries, "word/footnotes.xml");
    const coreXml = getZipText(entries, "docProps/core.xml");

    for (const [name, xml] of [
      ["word/document.xml", docXml],
      ["word/header1.xml", getZipText(entries, "word/header1.xml")],
      ["word/footer1.xml", getZipText(entries, "word/footer1.xml")],
      ["word/header2.xml", headerXml],
      ["word/footer2.xml", footerXml],
      ["word/footnotes.xml", footnotesXml],
      ["docProps/core.xml", coreXml],
    ] as const) {
      assertWellFormedXml(xml, name);
    }

    expect(headerXml).toContain("R&amp;D &lt;Alpha&gt;");
    expect(footerXml).toContain("Tom &amp; Jerry &lt;QA&gt;");
    expect(docXml).toContain("1 &lt; 2 &amp;&amp; 3 &gt; 2");
    expect(docXml).toContain("図 &lt;A&amp;B&gt; &quot;C&quot;");
    expect(docXml).toContain("missing.png (未解決 &lt;X&amp;Y&gt;)");
    expect(footnotesXml).toContain("脚注 a &lt; b &amp; &quot;value&quot; &apos;ok&apos; &gt; 0");
    expect(footnotesXml).toContain("&lt;tag&gt;");
    expect(coreXml).toContain("R&amp;D &lt;Alpha&gt;");
  });

  it("clamps extreme aspect-ratio images (tall 2x2000 and wide 2000x2) to positive EMU extents within page bounds", async () => {
    const tallPng = buildSolidPngDataUrl(2, 2000);
    const widePng = buildSolidPngDataUrl(2000, 2);

    const theme = resolveDocxTheme({ ...DEFAULT_FRONTMATTER }, "ja");
    const maxW = theme.pageLayout.contentWidthPx;
    expect(scaleImageDimensions(2, 2000, maxW)).toEqual({ width: 1, height: 520 });
    expect(scaleImageDimensions(2000, 2, maxW)).toEqual({ width: maxW, height: 1 });

    const md = `---
title: "極端アスペクト比画像"
cover: false
back_cover: false
---

![縦長画像](asset:tall.png)

![横長画像](asset:wide.png)
`;

    const buf = await exportMarkdownToDocxBuffer(
      md,
      { "asset:tall.png": tallPng, "asset:wide.png": widePng },
      { locale: "ja" }
    );
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    const extents = Array.from(
      docXml.matchAll(/<wp:extent\s+cx="(\d+)"\s+cy="(\d+)"\/>/g)
    ).map((m) => ({ cx: Number(m[1]), cy: Number(m[2]) }));
    expect(extents.length).toBe(2);

    // 1 px = 9525 EMU; both images must stay >= 1 px and <= page bounds
    const maxCx = maxW * 9525;
    const maxCy = 520 * 9525;
    for (const ext of extents) {
      expect(ext.cx).toBeGreaterThanOrEqual(9525);
      expect(ext.cy).toBeGreaterThanOrEqual(9525);
      expect(ext.cx).toBeLessThanOrEqual(maxCx);
      expect(ext.cy).toBeLessThanOrEqual(maxCy);
    }
    // Tall image hits height cap while wide image hits width cap
    expect(extents[0].cy).toBe(maxCy);
    expect(extents[0].cx).toBe(9525);
    expect(extents[1].cx).toBe(maxCx);
    expect(extents[1].cy).toBe(9525);
  });

  // ── 3. 異常系・破損データ ──────────────────────────────────────────
  it("rejects corrupted JPEG/GIF/BMP bytes and MIME-mismatched data URLs without writing word/media/, while decoding valid headers", async () => {
    const validJpeg = buildMinimalJpegBytes(320, 240);
    const validGif = buildMinimalGifBytes(64, 48);
    const validBmp = buildMinimalBmpBytes(100, 50);
    const validPngBytes = Buffer.from(SAMPLE_PNG_DATA_URL.split(",")[1], "base64");

    // Sanity check: valid minimal headers decode accurately
    expect(
      decodeDocxRasterDataUrl(`data:image/jpeg;base64,${validJpeg.toString("base64")}`)
    ).toMatchObject({ type: "jpg", widthPx: 320, heightPx: 240 });
    expect(
      decodeDocxRasterDataUrl(`data:image/gif;base64,${validGif.toString("base64")}`)
    ).toMatchObject({ type: "gif", widthPx: 64, heightPx: 48 });
    expect(
      decodeDocxRasterDataUrl(`data:image/bmp;base64,${validBmp.toString("base64")}`)
    ).toMatchObject({ type: "bmp", widthPx: 100, heightPx: 50 });

    const corruptedPayloads: Record<string, string> = {
      // Truncated / malformed JPEG (SOI only, zero-dim SOF0, truncated segment)
      "asset:bad-jpg-1.jpg": `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64")}`,
      "asset:bad-jpg-2.jpg": `data:image/jpeg;base64,${buildMinimalJpegBytes(0, 100).toString("base64")}`,
      "asset:bad-jpg-3.jpg": `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x01]).toString("base64")}`,
      // Truncated / zero-dim GIF
      "asset:bad-gif-1.gif": `data:image/gif;base64,${Buffer.from("GIF89a").toString("base64")}`,
      "asset:bad-gif-2.gif": `data:image/gif;base64,${buildMinimalGifBytes(0, 10).toString("base64")}`,
      // Truncated / zero-dim BMP
      "asset:bad-bmp-1.bmp": `data:image/bmp;base64,${Buffer.from("BM1234").toString("base64")}`,
      "asset:bad-bmp-2.bmp": `data:image/bmp;base64,${buildMinimalBmpBytes(10, 0).toString("base64")}`,
      // MIME vs actual payload mismatches
      "asset:mismatch-jpg.jpg": `data:image/jpeg;base64,${validPngBytes.toString("base64")}`,
      "asset:mismatch-png.png": `data:image/png;base64,${validGif.toString("base64")}`,
      "asset:mismatch-gif.gif": `data:image/gif;base64,${validBmp.toString("base64")}`,
      "asset:mismatch-bmp.bmp": `data:image/bmp;base64,${validJpeg.toString("base64")}`,
      // Non-base64 & unsupported SVG data URLs
      "asset:non-b64.png": "data:image/png,raw-not-base64",
      "asset:svg-img.svg": `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`,
    };

    for (const [key, dataUrl] of Object.entries(corruptedPayloads)) {
      expect(decodeDocxRasterDataUrl(dataUrl), `${key} must be rejected`).toBeNull();
    }

    const md = [
      "---",
      'title: "破損データ網羅テスト"',
      "cover: false",
      "back_cover: false",
      "---",
      "",
      ...Object.keys(corruptedPayloads).map((k) => `![${k}](${k})`),
    ].join("\n\n");

    const buf = await exportMarkdownToDocxBuffer(md, corruptedPayloads, { locale: "ja" });
    const entries = readZipEntries(buf);
    const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(mediaKeys).toEqual([]);

    const docXml = getZipText(entries, "word/document.xml");
    expect(docXml).not.toContain("<w:drawing>");
    expect(docXml).toContain("[Image: bad-jpg-1.jpg");
    expect(docXml).toContain("[Image: mismatch-png.png");
    expect(docXml).toContain("[Image: bad-bmp-2.bmp");
  });

  it("safely falls back for out-of-range and invalid page_size, orientation, font_size, and line_height values", async () => {
    // 1. Direct resolveDocxTheme guardrails with invalid runtime values
    const extremeLow = resolveDocxTheme(
      {
        ...DEFAULT_FRONTMATTER,
        page_size: "INVALID_SIZE" as PageSize,
        orientation: "diagonal" as PageOrientation,
        font_size: -50,
        line_height: 0.2,
        primary_color: "not-hex",
        accent_color: "#zzzzzz",
      },
      "ja"
    );
    const a4Portrait = resolveDocxPageLayout("A4", "portrait");
    expect(extremeLow.pageLayout.size).toEqual(a4Portrait.size);
    expect(extremeLow.bodySizeHalfPt).toBe(14); // 7pt lower clamp
    expect(extremeLow.lineSpacing).toBe(Math.round(7 * 1.1 * 20)); // 7pt * 1.1 lower clamp in twips
    expect(extremeLow.lineRule).toBe("atLeast");
    expect(extremeLow.colors.primary).toBe("1E3A5F");

    const extremeHigh = resolveDocxTheme(
      {
        ...DEFAULT_FRONTMATTER,
        font_size: 999,
        line_height: 12,
      },
      "ja"
    );
    expect(extremeHigh.bodySizeHalfPt).toBe(40); // 20pt upper clamp
    expect(extremeHigh.lineSpacing).toBe(Math.round(20 * 2.5 * 20)); // 20pt * 2.5 upper clamp in twips
    expect(extremeHigh.lineRule).toBe("atLeast");

    const nonFinite = resolveDocxTheme(
      {
        ...DEFAULT_FRONTMATTER,
        font_size: Number.NaN,
        line_height: Number.POSITIVE_INFINITY,
      },
      "ja"
    );
    expect(nonFinite.bodySizeHalfPt).toBe(20); // 10pt default
    expect(nonFinite.lineSpacing).toBe(Math.round(10 * 1.7 * 20)); // 10pt * 1.7 default in twips
    expect(nonFinite.lineRule).toBe("atLeast");

    // 2. End-to-end YAML frontmatter with invalid/out-of-range values
    const md = `---
title: "不正ページ設定フォールバック"
cover: false
back_cover: false
page_size: "A0"
orientation: "upside-down"
font_size: 999
line_height: -3
---

フォールバック本文です。
`;
    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const stylesXml = getZipText(entries, "word/styles.xml");

    // A4 portrait fallback matches resolveDocxPageLayout("A4", "portrait")
    expect(docXml).toContain(`w:w="${a4Portrait.size.width}"`);
    expect(docXml).toContain(`w:h="${a4Portrait.size.height}"`);
    expect(docXml).not.toContain('w:orient="landscape"');
    // Clamped font_size (999 -> 12pt = 24 half-pt) and line_height (-3 -> 1.4 => 12 * 1.4 * 20 = 336 twips atLeast) in docDefaults & body
    const docDefaults = stylesXml.match(/<w:docDefaults>[\s\S]*?<\/w:docDefaults>/)?.[0] ?? "";
    expect(docDefaults).toContain('<w:sz w:val="24"/>');
    expect(docDefaults).toContain('w:line="336"');
    expect(docDefaults).toContain('w:lineRule="atLeast"');
    expect(docXml).toContain('<w:sz w:val="24"/>');
    expect(docXml).toContain('w:line="336"');
    expect(docXml).toContain('w:lineRule="atLeast"');
  });

  // ── 4. セキュリティ・否定条件 ──────────────────────────────────────
  it("blocks dangerous link schemes (mixed-case javascript:, vbscript:, file:, data:) and external/HTML/SVG images from .rels, hyperlinks, and word/media/", async () => {
    const md = `---
title: "セキュリティ否定条件テスト"
cover: false
back_cover: false
---

- [大文字JS](JAVASCRIPT:alert(1))
- [VBScript](vbscript:msgbox(1))
- [FileURI](file:///etc/passwd)
- [DataHTML](data:text/html;base64,PHNjcmlwdD4=)
- [安全HTTPS](https://example.com/ok)
- [安全Mailto](mailto:qa@example.com)

![外部HTTP画像](http://evil.example/pixel.png)

<img src="https://evil.example/tracker.gif" alt="tracker" />

![インラインSVG](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+)

![インラインHTML](data:text/html,<script>alert(1)</script>)
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    // Collect every .rels file in the archive
    const allRelsXml = Array.from(entries.entries())
      .filter(([name]) => name.endsWith(".rels"))
      .map(([, content]) => content.toString("utf8"))
      .join("\n");

    // Only the 2 safe links emit <w:hyperlink>
    const hyperlinks = docXml.match(/<w:hyperlink\b/g) ?? [];
    expect(hyperlinks.length).toBe(2);
    expect(allRelsXml).toContain("https://example.com/ok");
    expect(allRelsXml).toContain("mailto:qa@example.com");

    // Dangerous schemes & external image hosts must never appear in .rels
    for (const forbidden of [
      "javascript:",
      "JAVASCRIPT:",
      "vbscript:",
      "file://",
      "data:text/html",
      "data:image/svg",
      "evil.example",
    ]) {
      expect(allRelsXml.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }

    // No external or SVG images are written into word/media/
    const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(mediaKeys).toEqual([]);
    expect(docXml).not.toContain("<w:drawing>");
  });

  it("does not resolve traversal-like or javascript: HTML img paths into word/media/ or relationships", async () => {
    const md = `---
title: "不正画像パス検証"
cover: false
back_cover: false
---

![traversal](../../etc/passwd)

![asset-traversal](asset:../secret.png)

<img src="javascript:alert(1)" alt="xss-img" />
`;

    const buf = await exportMarkdownToDocxBuffer(
      md,
      { "asset:secret.png": SAMPLE_PNG_DATA_URL },
      { locale: "ja" }
    );
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const relsXml = getZipText(entries, "word/_rels/document.xml.rels");

    const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(mediaKeys).toEqual([]);
    expect(docXml).not.toContain("<w:drawing>");
    expect(relsXml).not.toContain("javascript:");
    expect(relsXml).not.toContain("passwd");
    expect(docXml).toContain("[Image:");
  });

  // ── 5. 繰り返し・状態分離・冪等性 ──────────────────────────────────
  it("isolates w:numId across nested ordered lists inside bullet items and across document zones", async () => {
    const md = `---
title: "リストID分離テスト"
cover: false
back_cover: false
---

1. 前付リスト1
2. 前付リスト2

<!-- mainmatter -->
- 親箇条書きA
  1. ネスト順序A-1
  2. ネスト順序A-2
- 親箇条書きB
  1. ネスト順序B-1
  2. ネスト順序B-2

1. 親順序1
   1. 子順序1-a
   2. 子順序1-b
2. 親順序2
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const numberingXml = getZipText(entries, "word/numbering.xml");

    // Extract (ilvl, numId) pairs in document order
    const numPrMatches = Array.from(
      docXml.matchAll(
        /<w:numPr><w:ilvl w:val="(\d+)"\/><w:numId w:val="(\d+)"\/><\/w:numPr>/g
      )
    ).map((m) => ({ ilvl: Number(m[1]), numId: m[2] }));

    // Expected items:
    // 0,1: front ordered (ilvl 0)
    // 2: bullet A (ilvl 0), 3,4: nested ordered A (ilvl 1)
    // 5: bullet B (ilvl 0), 6,7: nested ordered B (ilvl 1)
    // 8: parent ordered 1 (ilvl 0), 9,10: child ordered (ilvl 1), 11: parent ordered 2 (ilvl 0)
    expect(numPrMatches.length).toBe(12);

    const frontNumId = numPrMatches[0].numId;
    const nestedANumId = numPrMatches[3].numId;
    const nestedBNumId = numPrMatches[6].numId;
    const parentOrderedNumId = numPrMatches[8].numId;

    // Pairs inside the same list share a numId
    expect(numPrMatches[1].numId).toBe(frontNumId);
    expect(numPrMatches[4].numId).toBe(nestedANumId);
    expect(numPrMatches[7].numId).toBe(nestedBNumId);
    expect(numPrMatches[9].numId).toBe(parentOrderedNumId);
    expect(numPrMatches[10].numId).toBe(parentOrderedNumId);
    expect(numPrMatches[11].numId).toBe(parentOrderedNumId);

    // Nesting levels are accurate
    expect(numPrMatches[3].ilvl).toBe(1);
    expect(numPrMatches[6].ilvl).toBe(1);
    expect(numPrMatches[9].ilvl).toBe(1);

    // All 4 distinct ordered lists have mutually distinct w:numId values
    expect(new Set([frontNumId, nestedANumId, nestedBNumId, parentOrderedNumId]).size).toBe(4);

    // Every emitted w:numId is declared in word/numbering.xml
    for (const { numId } of numPrMatches) {
      expect(numberingXml).toContain(`<w:num w:numId="${numId}">`);
    }
  });

  it("produces identical XML structure across repeated runs with the same input (idempotent & isolated from intervening exports)", async () => {
    const md = `---
title: "冪等性検証文書"
author: "テスト著者"
date: "2026-12-19"
cover: true
back_cover: true
---

# はじめに

前付[^fn1]。

<!-- mainmatter -->
# 本文

1. 項目1
2. 項目2

<!-- col-widths: 30, 70 -->

| A | B |
| --- | --- |
| 1 | 2 |

![図](asset:img.png)

<!-- backmatter -->
[^fn1]: 共通脚注。
`;
    const assets = { "asset:img.png": SAMPLE_PNG_DATA_URL };

    const buf1 = await exportMarkdownToDocxBuffer(md, assets, { locale: "ja" });
    // Run an unrelated export in between to detect any leaked module-level state
    await exportMarkdownToDocxBuffer("# 別文書\n\n1. X\n2. Y\n", {}, { locale: "en" });
    const buf2 = await exportMarkdownToDocxBuffer(md, assets, { locale: "ja" });

    const entries1 = readZipEntries(buf1);
    const entries2 = readZipEntries(buf2);

    const keys1 = Array.from(entries1.keys()).sort();
    const keys2 = Array.from(entries2.keys()).sort();
    expect(keys1).toEqual(keys2);

    const normalizeVolatileXml = (name: string, xml: string): string => {
      if (name === "docProps/core.xml") {
        return xml.replace(
          /<dcterms:(created|modified)[^>]*>[^<]*<\/dcterms:(created|modified)>/g,
          "<dcterms:$1/>"
        );
      }
      return xml;
    };

    for (const key of keys1) {
      if (key.endsWith(".xml") || key.endsWith(".rels")) {
        const xml1 = normalizeVolatileXml(key, getZipText(entries1, key));
        const xml2 = normalizeVolatileXml(key, getZipText(entries2, key));
        expect(xml2, `XML mismatch on repeated export for ${key}`).toBe(xml1);
      }
    }
  });

  // ── 6. 不変条件（Invariant）────────────────────────────────────────
  it("satisfies XML well-formedness, zero unescaped characters, and unique w:id / wp:docPr id invariants across all parts", async () => {
    const imgA = buildSolidPngDataUrl(40, 30);
    const imgB = buildSolidPngDataUrl(60, 20);
    const md = `---
title: "不変条件 <Check> & Verify"
subtitle: "A & B"
author: "QA <Team>"
date: "2026-12-19"
cover: true
back_cover: true
logo: "asset:logo.png"
logo_position: "cover-and-header"
confidential_mode: "strict"
confidential_label: "社外秘 & 限定"
back_cover_text: "Copyright <2026> & All Rights Reserved"
---

# 前付 <1>

参照[^a]と[^b]。

<!-- mainmatter -->
# 本論 & 詳細

1. リストA[^a]
2. リストB

![図A <1&2>](asset:a.png)

![図B "quote"](asset:b.png)

![欠損図 <3>](asset:missing.png)

<!-- col-widths: 25, 75 -->

| キー | 値 |
| --- | --- |
| k1 | v1 & <v2> |

<!-- backmatter -->
# 付録

[^a]: 脚注A <ok> & 1
[^b]: 脚注B "ok" & 2
`;

    const buf = await exportMarkdownToDocxBuffer(
      md,
      { "asset:logo.png": imgA, "asset:a.png": imgA, "asset:b.png": imgB },
      { locale: "ja" }
    );
    const entries = readZipEntries(buf);

    const xmlEntries = Array.from(entries.entries()).filter(
      ([name]) => name.endsWith(".xml") || name.endsWith(".rels")
    );
    expect(xmlEntries.length).toBeGreaterThan(5);

    for (const [name, content] of xmlEntries) {
      const xml = content.toString("utf8");
      assertWellFormedXml(xml, name);

      // Unique w:id per element type within each XML part (e.g. footnote, footnoteReference, bookmarkStart)
      const idsByTag = new Map<string, Set<string>>();
      for (const m of xml.matchAll(/<([A-Za-z_][\w:.-]*)\b[^>]*\bw:id="([^"]+)"/g)) {
        const [, tag, idVal] = m;
        if (tag === "w:bookmarkEnd") continue; // pairs with bookmarkStart
        const seen = idsByTag.get(tag) ?? new Set<string>();
        expect(
          seen.has(idVal),
          `${name} has duplicate w:id="${idVal}" on <${tag}>`
        ).toBe(false);
        seen.add(idVal);
        idsByTag.set(tag, seen);
      }

      // Unique <wp:docPr id="..."/> within each XML part
      const docPrIds = Array.from(xml.matchAll(/<wp:docPr\b[^>]*\bid="(\d+)"/g)).map(
        (m) => m[1]
      );
      expect(
        new Set(docPrIds).size,
        `${name} has duplicate <wp:docPr id> values: ${docPrIds.join(",")}`
      ).toBe(docPrIds.length);
    }
  });
});

describe("docx Word Online layout compatibility (#234)", () => {
  it("renders headers and footers as 100%-width 2-column/3-column borderless tables without tab stops", async () => {
    const baseMd = `---
title: "ヘッダー表検証"
author: "作成者"
date: "2026-12-19"
cover: false
back_cover: false
toc: false
header_left: "{title}"
header_right: "{date}"
footer_left: "{author}"
footer_right: "{page} / {pages}"
---

本文です。
`;
    const baseEntries = readZipEntries(await exportMarkdownToDocxBuffer(baseMd, {}, { locale: "ja" }));
    const header2Col = getZipText(baseEntries, "word/header1.xml");
    const footer2Col = getZipText(baseEntries, "word/footer1.xml");

    // 2-column header/footer table with 100% width, left/right alignment, and no tab stops
    for (const xml of [header2Col, footer2Col]) {
      expect(xml).toContain("<w:tbl>");
      expect(xml).toContain('<w:tblW w:type="pct" w:w="5000"/>');
      expect((xml.match(/<w:gridCol\b/g) ?? []).length).toBe(2);
      expect(xml).toContain('<w:jc w:val="left"/>');
      expect(xml).toContain('<w:jc w:val="right"/>');
      expect(xml).not.toContain("<w:tabs>");
      expect(xml).not.toContain("<w:tab/>");
    }
    // Header has bottom-only single border; footer has top-only single border
    expect(header2Col).toContain('<w:top w:val="none"');
    expect(header2Col).toContain('<w:bottom w:val="single"');
    expect(footer2Col).toContain('<w:top w:val="single"');
    expect(footer2Col).toContain('<w:bottom w:val="none"');

    // 3-column header table when header logo is active
    const logoMd = `---
title: "ロゴ付きヘッダー"
author: "作成者"
date: "2026-12-19"
cover: false
back_cover: false
toc: false
logo: "asset:hdr-logo.png"
logo_position: "header-only"
header_left: "{title}"
header_right: "{date}"
---

本文です。
`;
    const logoEntries = readZipEntries(
      await exportMarkdownToDocxBuffer(logoMd, { "asset:hdr-logo.png": SAMPLE_PNG_DATA_URL }, { locale: "ja" })
    );
    const header3Col = getZipText(logoEntries, "word/header1.xml");
    expect(header3Col).toContain("<w:tbl>");
    expect((header3Col.match(/<w:gridCol\b/g) ?? []).length).toBe(3);
    expect(header3Col).toContain('<w:jc w:val="left"/>');
    expect(header3Col).toContain('<w:jc w:val="center"/>');
    expect(header3Col).toContain('<w:jc w:val="right"/>');
    expect(header3Col).toContain('name="Logo"');
    expect(header3Col).not.toContain("<w:tabs>");
  });

  it("omits SECTIONPAGES when footer_right uses {page} without {pages}", async () => {
    const md = `---
title: "単独ページ番号テスト"
author: "作成者"
cover: false
back_cover: false
toc: false
footer_left: "{author}"
footer_right: "{page}"
---

本文です。
`;
    const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
    const footerXml = getZipText(entries, "word/footer1.xml");

    expect(footerXml).toContain("作成者");
    expect(footerXml).toContain("PAGE");
    expect(footerXml).not.toContain("SECTIONPAGES");
    expect(footerXml).not.toContain("NUMPAGES");
  });

  it("outputs body paragraph w:spacing in font_size*line_height*20 twips with lineRule='atLeast' tracking font_size and line_height (#236)", async () => {
    const cases = [
      { fontSize: 10, lineHeight: 1.7, expectedTwips: 340 },
      { fontSize: 9, lineHeight: 1.5, expectedTwips: 270 },
      { fontSize: 11, lineHeight: 1.8, expectedTwips: 396 },
    ];

    for (const { fontSize, lineHeight, expectedTwips } of cases) {
      const md = `---
title: "行間テスト"
cover: false
back_cover: false
toc: false
font_size: ${fontSize}
line_height: ${lineHeight}
---

本文段落の行間を確認します。
`;
      const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      const stylesXml = getZipText(entries, "word/styles.xml");
      const docXml = getZipText(entries, "word/document.xml");

      const docDefaults = stylesXml.match(/<w:docDefaults>[\s\S]*?<\/w:docDefaults>/)?.[0] ?? "";
      expect(docDefaults).toContain(`w:line="${expectedTwips}"`);
      expect(docDefaults).toContain('w:lineRule="atLeast"');

      const bodyParagraph = (docXml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? []).find((p) =>
        p.includes("本文段落の行間を確認します。")
      );
      expect(bodyParagraph).toBeDefined();
      expect(bodyParagraph).toContain(`w:line="${expectedTwips}"`);
      expect(bodyParagraph).toContain('w:lineRule="atLeast"');
    }
  });

  it("joins Japanese soft line breaks without inserting spaces while preserving spaces between Latin words (#236)", async () => {
    // 1. Unit tests for pure helpers
    expect(isJapaneseChar("あ")).toBe(true);
    expect(isJapaneseChar("カ")).toBe(true);
    expect(isJapaneseChar("漢")).toBe(true);
    expect(isJapaneseChar("。")).toBe(true);
    expect(isJapaneseChar("（")).toBe(true);
    expect(isJapaneseChar("A")).toBe(false);
    expect(isJapaneseChar("1")).toBe(false);

    expect(joinSoftLineBreaks("日本語の文章が\n途中で改行されている。")).toBe(
      "日本語の文章が途中で改行されている。"
    );
    expect(joinSoftLineBreaks("句読点。\r\n「次の行」\n（補足）")).toBe(
      "句読点。「次の行」（補足）"
    );
    expect(joinSoftLineBreaks("Hello\nworld\r\nagain")).toBe("Hello world again");
    expect(joinSoftLineBreaks("TypeScript\n対応\n123")).toBe("TypeScript 対応 123");
    expect(joinSoftLineBreaks("日本語 \n  改行")).toBe("日本語改行");
    expect(joinSoftLineBreaks("Hello \n  world")).toBe("Hello world");
    expect(joinSoftLineBreaks("これは\n", "", "重")).toBe("これは");
    expect(joinSoftLineBreaks("\n文章です。", "な", "")).toBe("文章です。");
    expect(joinSoftLineBreaks("\n", "調", "斜")).toBe("");
    expect(joinSoftLineBreaks("\n", "o", "w")).toBe(" ");
    expect(joinSoftLineBreaks("\n二行目", "", "")).toBe("二行目");

    // 2. End-to-end DOCX export
    const md = [
      "---",
      'title: "ソフト改行テスト"',
      "cover: false",
      "back_cover: false",
      "toc: false",
      "---",
      "",
      "日本語の段落が",
      "途中でソフト改行され",
      "**強調**",
      "されても空白が入りません。",
      "",
      "Hello",
      "world with",
      "**bold**",
      "words.",
      "",
      "明示改行の一行目<br>",
      "明示改行の二行目",
    ].join("\n");

    const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
    const docXml = getZipText(entries, "word/document.xml");
    assertWellFormedXml(docXml, "word/document.xml");

    const paragraphs = docXml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
    const extractText = (p: string) =>
      Array.from(p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g))
        .map((m) => m[1])
        .join("");

    const jaPara = paragraphs.find((p) => p.includes("日本語の段落が"));
    expect(jaPara).toBeDefined();
    expect(extractText(jaPara!)).toBe("日本語の段落が途中でソフト改行され強調されても空白が入りません。");
    expect(jaPara).not.toContain("<w:br/>");

    const enPara = paragraphs.find((p) => p.includes("Hello"));
    expect(enPara).toBeDefined();
    expect(extractText(enPara!)).toBe("Hello world with bold words.");
    expect(enPara).not.toContain("<w:br/>");

    const brPara = paragraphs.find((p) => p.includes("明示改行の一行目"));
    expect(brPara).toBeDefined();
    expect(brPara).toContain("<w:br/>");
    expect(extractText(brPara!)).toBe("明示改行の一行目明示改行の二行目");
  });

  it("resolves Markdown reference links (full, collapsed, shortcut, case-insensitive, first-wins, and cross-zone) in DOCX output (#354)", async () => {
    const dupTree = parseMarkdownToMdast(
      [
        "[Dup]: https://example.com/first \"First Title\"",
        "[dup]: https://example.com/second",
      ].join("\n")
    );
    const defs = collectLinkDefinitions(dupTree);
    expect(defs.size).toBe(1);
    expect(defs.get("dup")).toEqual({
      url: "https://example.com/first",
      title: "First Title",
    });

    const md = `---
title: "参照リンクテスト"
cover: false
back_cover: false
toc: false
---

# はじめに

前付からのゾーン跨ぎ参照: [付録ガイド][Back-Guide]

<!-- mainmatter -->

# 本論

- フル参照: [公式ドキュメント][docs-id]
- 省略参照: [Skopos][]
- 短縮参照: [ShortRef]
- 大文字小文字混在: [大文字参照][UPPER-ID]
- 重複定義の先勝ち: [先勝ち確認][dup-id]

<!-- backmatter -->

# 付録

定義一覧を後付けに配置します。

[back-guide]: https://example.com/back-guide
[docs-id]: https://example.com/docs
[skopos]: https://example.com/skopos
[shortref]: https://example.com/short
[upper-id]: https://example.com/upper
[dup-id]: https://example.com/winner
[DUP-ID]: https://example.com/loser
`;

    const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
    const docXml = getZipText(entries, "word/document.xml");
    const relsXml = getZipText(entries, "word/_rels/document.xml.rels");
    assertWellFormedXml(docXml, "word/document.xml");
    assertWellFormedXml(relsXml, "word/_rels/document.xml.rels");

    const hyperlinks = docXml.match(/<w:hyperlink\b/g) ?? [];
    expect(hyperlinks.length).toBe(6);

    expect(docXml).toContain("付録ガイド");
    expect(docXml).toContain("公式ドキュメント");
    expect(docXml).toContain("Skopos");
    expect(docXml).toContain("ShortRef");
    expect(docXml).toContain("大文字参照");
    expect(docXml).toContain("先勝ち確認");

    expect(relsXml).toContain("https://example.com/back-guide");
    expect(relsXml).toContain("https://example.com/docs");
    expect(relsXml).toContain("https://example.com/skopos");
    expect(relsXml).toContain("https://example.com/short");
    expect(relsXml).toContain("https://example.com/upper");
    expect(relsXml).toContain("https://example.com/winner");
    expect(relsXml).not.toContain("https://example.com/loser");
    expect(relsXml).not.toContain('Target="#"');
  });

  it("embeds Markdown imageReference from assets data URLs (standalone, inline, and cross-zone) and falls back for unresolved references (#354)", async () => {
    const md = `---
title: "参照画像テスト"
cover: false
back_cover: false
toc: false
---

# はじめに

![単独参照画像][hero-img]

インライン参照画像 ![インライン図][INLINE-IMG] の確認です。

![未解決参照画像][missing-img]

<!-- mainmatter -->

# 本論

[hero-img]: asset:hero.png
[inline-img]: asset:inline.png
[missing-img]: asset:not-found.png
`;

    const entries = readZipEntries(
      await exportMarkdownToDocxBuffer(
        md,
        {
          "asset:hero.png": SAMPLE_PNG_DATA_URL,
          "asset:inline.png": buildSolidPngDataUrl(2, 2),
        },
        { locale: "ja" }
      )
    );
    const docXml = getZipText(entries, "word/document.xml");
    assertWellFormedXml(docXml, "word/document.xml");

    const mediaKeys = Array.from(entries.keys()).filter((k) =>
      k.startsWith("word/media/")
    );
    expect(mediaKeys.length).toBe(2);

    const drawings = docXml.match(/<w:drawing>/g) ?? [];
    expect(drawings.length).toBe(2);
    expect(docXml).toContain("インライン参照画像");
    expect(docXml).toContain("[Image: not-found.png (未解決参照画像)]");
  });

  it("safely falls back for undefined references and dangerous URL schemes in reference links and images (#354)", async () => {
    const md = `---
title: "危険参照URLテスト"
cover: false
back_cover: false
toc: false
---

- 危険JS参照: [JS参照][js-ref]
- 危険Data参照: [Data参照][data-ref]
- 未定義参照: [未定義表示][undefined-ref]
- 安全参照: [安全リンク][safe-ref]

[js-ref]: javascript:alert(1)
[data-ref]: data:text/html,<script>alert(1)</script>
[safe-ref]: https://example.com/safe-ref
`;

    const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
    const docXml = getZipText(entries, "word/document.xml");
    const relsXml = getZipText(entries, "word/_rels/document.xml.rels");
    assertWellFormedXml(docXml, "word/document.xml");

    const hyperlinks = docXml.match(/<w:hyperlink\b/g) ?? [];
    expect(hyperlinks.length).toBe(1);
    expect(docXml).toContain("JS参照");
    expect(docXml).toContain("Data参照");
    expect(docXml).toContain("未定義表示");
    expect(docXml).toContain("安全リンク");
    expect(relsXml).toContain("https://example.com/safe-ref");
    expect(relsXml).not.toContain("javascript:");
    expect(relsXml).not.toContain("data:text/html");

    // Verify fallback behavior when linkDefinitions is omitted or missing identifier on mdast nodes
    const theme = resolveDocxTheme(DEFAULT_FRONTMATTER, "ja");
    const syntheticTree = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            {
              type: "linkReference",
              identifier: "missing-with-child",
              label: "MissingChild",
              children: [{ type: "text", value: "子ノードテキスト" }],
            },
            { type: "text", value: " / " },
            {
              type: "linkReference",
              identifier: "missing-empty",
              label: "EmptyLabel",
              children: [],
            },
            { type: "text", value: " / " },
            {
              type: "imageReference",
              identifier: "missing-img-ref",
              label: "MissingImg",
              alt: "未定義図",
            },
          ],
        },
      ],
    };
    const blocks = convertMdastToDocxBlocks(syntheticTree, {
      theme,
      assets: {},
      footnoteDefinitions: new Map(),
      footnotes: {},
      nextFootnoteId: 0,
      nextOrderedListInstance: 0,
    });
    expect(blocks.length).toBe(1);
    const serialized = JSON.stringify(blocks);
    expect(serialized).toContain("子ノードテキスト");
    expect(serialized).toContain("[EmptyLabel]");
    expect(serialized).toContain("[Image: 未定義図]");
    expect(serialized).not.toContain("ExternalHyperlink");
  });
});
