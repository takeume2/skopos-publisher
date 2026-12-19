import { describe, it, expect } from "vitest";
import { inflateRawSync } from "node:zlib";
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
  resolveDocxTheme,
} from "@/lib/docx/theme";
import { buildUnresolvedImagePlaceholder, decodeDocxRasterDataUrl } from "@/lib/docx/assets";
import { buildUnnumberedCoverSectionProperties } from "@/lib/docx/header-footer";
import { DEFAULT_FRONTMATTER } from "@/types/document";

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

    // Header/Footer expansion + SECTIONPAGES unified field
    const headerXml = getZipText(entries, "word/header1.xml");
    expect(headerXml).toContain("提案書サンプル");
    expect(headerXml).toContain("2026-12-18");

    const footerXml = getZipText(entries, "word/footer1.xml");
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

<!-- frontmatter -->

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

    // Table grid with 3 explicit <w:gridCol w:w="...">
    expect(docXml).toContain("<w:tblGrid>");
    const gridCols = Array.from(
      docXml.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)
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
      const headerXml = getZipText(entries, "word/header1.xml");
      const footerXml = getZipText(entries, "word/footer1.xml");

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
    const headerXml = getZipText(entries, "word/header1.xml");
    const footerXml = getZipText(entries, "word/footer1.xml");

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

<!-- frontmatter -->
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
