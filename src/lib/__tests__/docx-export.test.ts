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

  it("provides unnumbered cover section foundation with empty header/footer and no pageNumbers", () => {
    const theme = resolveDocxTheme(DEFAULT_FRONTMATTER, "ja");
    const coverProps = buildUnnumberedCoverSectionProperties(theme);
    expect(coverProps.headers?.default).toBeDefined();
    expect(coverProps.footers?.default).toBeDefined();
    expect(coverProps.properties?.page?.pageNumbers).toBeUndefined();
  });
});
