import { describe, it, expect } from "vitest";
import { inflateRawSync } from "node:zlib";
import { exportMarkdownToDocxBuffer } from "@/lib/docx/export-docx";
import { buildDocxCoverSection } from "@/lib/docx/cover";
import { resolveConfidentialLabel } from "@/lib/docx/header-footer";
import { buildDocxTocBlocks, resolveDocxTocDepth } from "@/lib/docx/toc";
import { resolveDocxTheme } from "@/lib/docx/theme";
import { DEFAULT_FRONTMATTER } from "@/types/document";

function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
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
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const fileNameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const fileName = buffer.toString("utf8", offset + 46, offset + 46 + fileNameLen);

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawData = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = compressionMethod === 8 ? inflateRawSync(rawData) : rawData;
    entries.set(fileName, data);

    offset += 46 + fileNameLen + extraLen + commentLen;
  }
  return entries;
}

function getZipText(entries: Map<string, Buffer>, path: string): string {
  const buf = entries.get(path);
  if (!buf) {
    throw new Error(`ZIP entry not found: ${path}`);
  }
  return buf.toString("utf8");
}

function assertWellFormedXml(xml: string, label: string): Document {
  const parsed = new DOMParser().parseFromString(xml, "application/xml");
  const err = parsed.querySelector("parsererror");
  expect(err, `Invalid XML in ${label}: ${err?.textContent ?? ""}`).toBeNull();
  return parsed;
}

describe("Word export TOC field and confidential standard mode (#102)", () => {
  it("normalizes toc_depth defensively to 1..3", () => {
    expect(resolveDocxTocDepth(1)).toBe(1);
    expect(resolveDocxTocDepth(2)).toBe(2);
    expect(resolveDocxTocDepth(3)).toBe(3);
    expect(resolveDocxTocDepth(0)).toBe(3);
    expect(resolveDocxTocDepth(4)).toBe(3);
    expect(resolveDocxTocDepth(undefined)).toBe(3);
    expect(resolveDocxTocDepth("2")).toBe(3);
  });

  it("returns empty blocks when toc is false", () => {
    const theme = resolveDocxTheme(DEFAULT_FRONTMATTER, "ja");
    expect(buildDocxTocBlocks({ ...DEFAULT_FRONTMATTER, toc: false }, theme)).toEqual([]);
  });

  it("inserts a dirty Word TOC field reflecting toc_depth without embedding an update note", async () => {
    const md = `---
title: "目次テスト文書"
author: "作成者"
cover: false
back_cover: false
toc: true
toc_depth: 2
---

# 第1章 はじめに

本文1です。

## 1.1 背景

本文2です。

### 1.1.1 詳細

本文3です。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const settingsXml = getZipText(entries, "word/settings.xml");

    expect(settingsXml).toContain("<w:updateFields/>");
    expect(docXml).toContain('<w:alias w:val="目次"/>');
    expect(docXml).toContain('TOC \\h \\o &quot;1-2&quot; \\u \\z');
    expect(docXml).toContain('<w:fldChar w:fldCharType="begin" w:dirty="true"/>');
    // Cached TOC entries respect toc_depth: H1 and H2 included, H3 excluded, TOC title excluded
    const sdtMatch = docXml.match(/<w:sdt>[\s\S]*?<\/w:sdt>/);
    expect(sdtMatch).not.toBeNull();
    const sdtXml = sdtMatch![0];
    expect(sdtXml).toContain("第1章 はじめに");
    expect(sdtXml).toContain("1.1 背景");
    expect(sdtXml).not.toContain("1.1.1 詳細");
    expect(sdtXml).not.toContain(">目次<");
    // No field-update guidance text inside the Word document itself
    expect(docXml).not.toContain("フィールド更新");
    expect(docXml).not.toContain("Update Field");
  });

  it("uses English TOC heading when lang is en and supports toc_depth 1 and 3", async () => {
    for (const depth of [1, 3] as const) {
      const md = `---
title: "TOC Depth Test"
lang: "en"
cover: false
back_cover: false
toc: true
toc_depth: ${depth}
---

# Chapter 1

## Section 1.1

### Subsection 1.1.1
`;

      const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "en" });
      const entries = readZipEntries(buf);
      const docXml = getZipText(entries, "word/document.xml");

      expect(docXml).toContain('<w:alias w:val="Table of Contents"/>');
      expect(docXml).toContain(`TOC \\h \\o &quot;1-${depth}&quot; \\u \\z`);
      const sdtXml = docXml.match(/<w:sdt>[\s\S]*?<\/w:sdt>/)?.[0] ?? "";
      expect(sdtXml).toContain("Chapter 1");
      if (depth === 1) {
        expect(sdtXml).not.toContain("Section 1.1");
        expect(sdtXml).not.toContain("Subsection 1.1.1");
      } else {
        expect(sdtXml).toContain("Section 1.1");
        expect(sdtXml).toContain("Subsection 1.1.1");
      }
    }
  });

  it("omits TOC field when toc is false", async () => {
    const md = `---
title: "目次なし文書"
cover: false
back_cover: false
toc: false
---

# 第1章

本文です。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    expect(docXml).not.toContain("<w:sdt>");
    expect(docXml).not.toContain("TOC \\h");
  });

  it("separates TOC into its own section for non-zone documents, and inserts a page break only before non-chapter headings inside explicit zones", async () => {
    const normalMd = `---
title: "通常本文"
cover: false
back_cover: false
toc: true
---

# 第1章
`;
    const normalXml = getZipText(
      readZipEntries(await exportMarkdownToDocxBuffer(normalMd, {}, { locale: "ja" })),
      "word/document.xml"
    );
    const normalSectPrs = normalXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(normalSectPrs).toHaveLength(2);
    expect(normalSectPrs[0]).toContain('w:fmt="lowerRoman"');
    expect(normalSectPrs[1]).toContain('<w:type w:val="nextPage"/>');
    expect(normalSectPrs[1]).toContain('w:fmt="decimal"');
    expect(normalXml).not.toContain('<w:br w:type="page"/>');

    const zonedMd = `---
title: "ゾーン本文"
cover: false
back_cover: false
toc: true
---

# まえがき

<!-- mainmatter -->

# 第1章
`;
    const zonedXml = getZipText(
      readZipEntries(await exportMarkdownToDocxBuffer(zonedMd, {}, { locale: "ja" })),
      "word/document.xml"
    );
    expect(zonedXml).toContain('<w:br w:type="page"/>');

    const chapterMd = `---
title: "チャプター開始"
cover: false
back_cover: false
toc: true
---

<!-- chapter -->
# 第1部
リード文です。
`;
    const chapterXml = getZipText(
      readZipEntries(await exportMarkdownToDocxBuffer(chapterMd, {}, { locale: "ja" })),
      "word/document.xml"
    );
    expect(chapterXml).toContain("<w:sdt>");
    expect(chapterXml).toContain("<w:pageBreakBefore/>");
    expect(chapterXml).not.toContain('<w:br w:type="page"/>');
  });

  it("isolates TOC into a dedicated section matching @page toc in non-zone documents and preserves strict watermark (#234)", async () => {
    const md = `---
title: "非ゾーン目次独立テスト"
author: "作成者"
date: "2026-12-19"
cover: true
back_cover: true
toc: true
confidential_mode: "strict"
confidential_label: "社外秘"
header_left: "{title}"
header_right: "{date}"
footer_left: "{author}"
footer_right: "{page} / {pages}"
---

# 第1章 本文

本文内容です。
`;

    const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
    const docXml = getZipText(entries, "word/document.xml");
    assertWellFormedXml(docXml, "word/document.xml");

    // 4 sections: cover -> TOC -> body -> back_cover
    const sectPrs = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs).toHaveLength(4);
    expect(sectPrs[0]).toContain("<w:pgNumType/>");
    expect(sectPrs[1]).toContain('<w:type w:val="nextPage"/>');
    expect(sectPrs[1]).toContain('w:fmt="lowerRoman"');
    expect(sectPrs[1]).toContain('w:start="1"');
    expect(sectPrs[2]).toContain('<w:type w:val="nextPage"/>');
    expect(sectPrs[2]).toContain('w:fmt="decimal"');
    expect(sectPrs[2]).toContain('w:start="1"');
    expect(sectPrs[3]).toContain("<w:pgNumType/>");

    // Header/footer checks per section: cover(1), TOC(2), body(3), back_cover(4)
    const coverHeader = getZipText(entries, "word/header1.xml");
    const tocHeader = getZipText(entries, "word/header2.xml");
    const bodyHeader = getZipText(entries, "word/header3.xml");
    const backHeader = getZipText(entries, "word/header4.xml");
    const tocFooter = getZipText(entries, "word/footer2.xml");
    const bodyFooter = getZipText(entries, "word/footer3.xml");

    expect(coverHeader).not.toContain("PowerPlusWaterMarkObject");
    expect(backHeader).not.toContain("PowerPlusWaterMarkObject");

    // TOC section: strict watermark preserved, NO running header table/title/date, standalone PAGE without footer_left/SECTIONPAGES
    expect(tocHeader).toContain("PowerPlusWaterMarkObject");
    expect(tocHeader).not.toContain("<w:tbl>");
    expect(tocHeader).not.toContain("非ゾーン目次独立テスト");
    expect(tocHeader).not.toContain("2026-12-19");
    expect(tocFooter).toContain("PAGE");
    expect(tocFooter).not.toContain("SECTIONPAGES");
    expect(tocFooter).not.toContain("作成者");
    expect(tocFooter).not.toContain("<w:tbl>");

    // Body section: full table header/footer + strict watermark
    expect(bodyHeader).toContain("PowerPlusWaterMarkObject");
    expect(bodyHeader).toContain("<w:tbl>");
    expect(bodyHeader).toContain("非ゾーン目次独立テスト");
    expect(bodyFooter).toContain("<w:tbl>");
    expect(bodyFooter).toContain("作成者 | 社外秘");
    expect(bodyFooter).toContain("PAGE");
    expect(bodyFooter).toContain("SECTIONPAGES");

    // frontmatter_page_number: none omits page number in TOC footer while keeping body start=1
    const noFmNumMd = `---
title: "目次番号なし"
cover: false
back_cover: false
toc: true
frontmatter_page_number: "none"
page_number_mode: "continuous"
---

# 第1章
`;
    const noFmEntries = readZipEntries(await exportMarkdownToDocxBuffer(noFmNumMd, {}, { locale: "ja" }));
    const noFmDocXml = getZipText(noFmEntries, "word/document.xml");
    const noFmSectPrs = noFmDocXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(noFmSectPrs).toHaveLength(2);
    expect(noFmSectPrs[0]).not.toContain("w:fmt=");
    expect(noFmSectPrs[1]).toContain('w:start="1"');
    expect(getZipText(noFmEntries, "word/footer1.xml")).not.toContain("PAGE");
  });

  it("resolves confidential label only for standard/strict modes and defaults blank label to CONFIDENTIAL", () => {
    expect(
      resolveConfidentialLabel({
        ...DEFAULT_FRONTMATTER,
        confidential_mode: "none",
        confidential_label: "社外秘",
      })
    ).toBeNull();
    expect(
      resolveConfidentialLabel({
        ...DEFAULT_FRONTMATTER,
        confidential_mode: "standard",
        confidential_label: "   ",
      })
    ).toBe("CONFIDENTIAL");
    expect(
      resolveConfidentialLabel({
        ...DEFAULT_FRONTMATTER,
        confidential_mode: "standard",
        confidential_label: " 社外秘 ",
      })
    ).toBe("社外秘");
  });

  it("synthesizes confidential_label in standard mode without dangling separators or variable expansion", async () => {
    const md = `---
title: "標準機密テスト"
author: ""
date: ""
cover: false
back_cover: false
toc: false
confidential_mode: "standard"
confidential_label: "社外秘 {title}"
header_right: "{date}"
footer_left: "{author}"
---

本文です。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const headerXml = getZipText(entries, "word/header1.xml");
    const footerXml = getZipText(entries, "word/footer1.xml");

    expect(headerXml).toContain("社外秘 {title}");
    expect(headerXml).not.toContain("社外秘 {title} |");
    expect(headerXml).not.toContain("社外秘 標準機密テスト");
    expect(footerXml).toContain("社外秘 {title}");
    expect(footerXml).not.toContain("| 社外秘 {title}");
  });

  it("does not inject confidential_label into header or footer when confidential_mode is none", async () => {
    const md = `---
title: "公開文書"
author: "作成者"
date: "2026-12-19"
cover: false
back_cover: false
toc: false
confidential_mode: "none"
confidential_label: "極秘"
header_right: "{date}"
footer_left: "{author}"
---

本文です。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const headerXml = getZipText(entries, "word/header1.xml");
    const footerXml = getZipText(entries, "word/footer1.xml");

    expect(headerXml).toContain("2026-12-19");
    expect(headerXml).not.toContain("極秘");
    expect(footerXml).toContain("作成者");
    expect(footerXml).not.toContain("極秘");
  });

  describe("adversarial QA (#223)", () => {
    it("[composite] integrates TOC, multi-zone strict watermark, cards, callout (badge+math+link), charts, and display math", async () => {
      const md = `---
title: "統合検証レポート"
author: "セキュリティチーム"
date: "2026-12-19"
cover: true
back_cover: true
toc: true
toc_depth: 3
confidential_mode: "strict"
confidential_label: "社外秘"
header_right: "{date}"
footer_left: "{author}"
---

# はじめに

まえがき本文です。

<!-- mainmatter -->

# 第1章 評価結果

<!-- cards: 2 -->
- Critical | 2 | 即時対応 | critical
- High | 5 | 計画対応 | high
<!-- /cards -->

> [!IMPORTANT] :Critical: 重要所見
> 詳細は [公式ガイド](https://example.com/guide) と式 $E = mc^2$ および ::監査済:: を参照。

<!-- colorbar: Critical=2, High=5, Low=3 -->

<!-- donut(対応状況): 完了=7, 未対応=3 -->

## 1.1 スコア算出

$$
S = \\frac{a + b}{\\sqrt{c^2 + 1}}
$$

<!-- backmatter -->

# 付録A 参考資料

### A.1 詳細

付録本文です。
`;

      const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      const docXml = getZipText(entries, "word/document.xml");
      const relsXml = getZipText(entries, "word/_rels/document.xml.rels");
      assertWellFormedXml(docXml, "word/document.xml");
      assertWellFormedXml(relsXml, "word/_rels/document.xml.rels");

      // TOC appears exactly once across the multi-zone document and includes headings from zones
      const sdtMatches = docXml.match(/<w:sdt>[\s\S]*?<\/w:sdt>/g) ?? [];
      expect(sdtMatches).toHaveLength(1);
      expect(sdtMatches[0]).toContain("はじめに");
      expect(sdtMatches[0]).toContain("第1章 評価結果");
      expect(sdtMatches[0]).toContain("1.1 スコア算出");
      expect(sdtMatches[0]).toContain("付録A 参考資料");
      expect(sdtMatches[0]).toContain("A.1 詳細");
      expect(sdtMatches[0]).not.toContain(">目次<");

      // Cards, callout (with badge, math, hyperlink), display math, and both SVG charts present
      expect(docXml).toContain('w:fill="FFF1F2"');
      expect(docXml).toContain('w:fill="F5F3FF"');
      expect(docXml).toContain(" 監査済 ");
      expect(docXml).toContain("<m:oMath>");
      expect(docXml).toContain("<m:oMathPara>");
      expect(docXml).toContain("<w:hyperlink");
      expect(relsXml).toContain("https://example.com/guide");
      expect(docXml).toContain("asvg:svgBlip");

      const svgFiles = [...entries.entries()].filter(([k]) => k.startsWith("word/media/") && k.endsWith(".svg"));
      expect(svgFiles).toHaveLength(2);
      for (const [name, data] of svgFiles) {
        assertWellFormedXml(data.toString("utf8"), name);
      }

      // 5 sections: cover, frontmatter, mainmatter, backmatter, back_cover
      const headers = [...entries.entries()]
        .filter(([k]) => /^word\/header\d+\.xml$/.test(k))
        .sort(([a], [b]) => a.localeCompare(b));
      expect(headers).toHaveLength(5);
      headers.forEach(([name, data]) => assertWellFormedXml(data.toString("utf8"), name));
      const hXmls = headers.map(([, d]) => d.toString("utf8"));

      // Cover & back_cover: no watermark; front/main/back: strict watermark present
      expect(hXmls[0]).not.toContain("PowerPlusWaterMarkObject");
      expect(hXmls[4]).not.toContain("PowerPlusWaterMarkObject");
      expect(hXmls[1]).toContain("PowerPlusWaterMarkObject");
      expect(hXmls[1]).toContain('string="社外秘"');
      expect(hXmls[1]).not.toContain("<w:pBdr>");
      expect(hXmls[2]).toContain("PowerPlusWaterMarkObject");
      expect(hXmls[2]).toContain("社外秘 | 2026-12-19");
      expect(hXmls[3]).toContain("PowerPlusWaterMarkObject");
      expect(hXmls[3]).toContain("社外秘 | 2026-12-19");
    });

    it("[composite] combines TOC with chapter cover, badge/math headings, and XML special characters across zones", async () => {
      const md = `---
title: "複合目次テスト"
cover: false
back_cover: false
toc: true
toc_depth: 2
---

<!-- chapter -->
# 第1部 <概要> & "方針"
リード文です。
<!-- /chapter -->

<!-- mainmatter -->

## :Critical: 重大課題 $x^2$

### H3は除外される
`;

      const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      const docXml = getZipText(entries, "word/document.xml");
      const docDom = assertWellFormedXml(docXml, "word/document.xml");

      const sdtXml = docXml.match(/<w:sdt>[\s\S]*?<\/w:sdt>/)?.[0] ?? "";
      expect(sdtXml).toContain("第1部 &lt;概要&gt; &amp; &quot;方針&quot;");
      expect(sdtXml).toContain("重大課題");
      expect(sdtXml).not.toContain("H3は除外される");
      expect(docDom.getElementsByTagName("script")).toHaveLength(0);
      // Chapter cover right after TOC avoids inserting an extra empty page-break paragraph before pageBreakBefore
      expect(docXml).toContain("<w:pageBreakBefore/>");
    });

    it("[boundary] handles mixed H1-H6 headings in TOC and zero-heading documents with toc: true", async () => {
      const mixedMd = `---
title: "見出し1-6混在"
cover: false
back_cover: false
toc: true
toc_depth: 3
---

# Heading Level 1
## Heading Level 2
### Heading Level 3
#### Heading Level 4
##### Heading Level 5
###### Heading Level 6
`;

      const mixedXml = getZipText(
        readZipEntries(await exportMarkdownToDocxBuffer(mixedMd, {}, { locale: "ja" })),
        "word/document.xml"
      );
      assertWellFormedXml(mixedXml, "mixed H1-H6 document.xml");

      const sdtXml = mixedXml.match(/<w:sdt>[\s\S]*?<\/w:sdt>/)?.[0] ?? "";
      expect(sdtXml).toContain("Heading Level 1");
      expect(sdtXml).toContain("Heading Level 2");
      expect(sdtXml).toContain("Heading Level 3");
      expect(sdtXml).not.toContain("Heading Level 4");
      expect(sdtXml).not.toContain("Heading Level 5");
      expect(sdtXml).not.toContain("Heading Level 6");

      for (let level = 1; level <= 6; level++) {
        expect(mixedXml).toContain(`w:val="Heading${level}"`);
      }

      // Zero headings with toc: true still emits a valid dirty TOC field without crashing
      const noHeadingMd = `---
title: "見出しなし"
cover: false
back_cover: false
toc: true
---

見出しのない本文段落のみ。
`;
      const noHeadingXml = getZipText(
        readZipEntries(await exportMarkdownToDocxBuffer(noHeadingMd, {}, { locale: "ja" })),
        "word/document.xml"
      );
      assertWellFormedXml(noHeadingXml, "zero-heading document.xml");
      expect(noHeadingXml).toContain('<w:fldChar w:fldCharType="begin" w:dirty="true"/>');
      expect(noHeadingXml).toContain("見出しのない本文段落のみ。");
    });

    it("[invariant] strictly separates standard header/footer labels from strict VML watermarks across all 5 zone sections", async () => {
      const buildZoneMd = (mode: "standard" | "strict") => `---
title: "モード分離検証"
author: "作成者A"
date: "2026-12-19"
cover: true
back_cover: true
toc: false
confidential_mode: "${mode}"
confidential_label: "CONF_LABEL"
header_right: "{date}"
footer_left: "{author}"
---

まえがき

<!-- mainmatter -->

# 本文

<!-- backmatter -->

# 付録
`;

      const stdEntries = readZipEntries(await exportMarkdownToDocxBuffer(buildZoneMd("standard"), {}, { locale: "ja" }));
      const strictEntries = readZipEntries(await exportMarkdownToDocxBuffer(buildZoneMd("strict"), {}, { locale: "ja" }));

      const sortedParts = (entries: Map<string, Buffer>, prefix: string) =>
        [...entries.entries()]
          .filter(([k]) => new RegExp(`^word\\/${prefix}\\d+\\.xml$`).test(k))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, buf]) => {
            const xml = buf.toString("utf8");
            assertWellFormedXml(xml, name);
            return xml;
          });

      const stdHeaders = sortedParts(stdEntries, "header");
      const stdFooters = sortedParts(stdEntries, "footer");
      expect(stdHeaders).toHaveLength(5);
      // In standard mode: ZERO VML watermarks anywhere; cover/front/back_cover omit header label; main/back include it
      for (const h of stdHeaders) {
        expect(h).not.toContain("<w:pict>");
        expect(h).not.toContain("PowerPlusWaterMarkObject");
      }
      expect(stdHeaders[0]).not.toContain("CONF_LABEL");
      expect(stdHeaders[1]).not.toContain("CONF_LABEL");
      expect(stdHeaders[1]).not.toContain("<w:pBdr>");
      expect(stdHeaders[2]).toContain("CONF_LABEL | 2026-12-19");
      expect(stdHeaders[3]).toContain("CONF_LABEL | 2026-12-19");
      expect(stdHeaders[4]).not.toContain("CONF_LABEL");
      expect(stdFooters[2]).toContain("作成者A | CONF_LABEL");
      expect(stdFooters[3]).toContain("作成者A | CONF_LABEL");

      const strictHeaders = sortedParts(strictEntries, "header");
      const strictFooters = sortedParts(strictEntries, "footer");
      expect(strictHeaders).toHaveLength(5);
      // In strict mode: front/main/back carry VML diagonal watermark; cover/back_cover carry neither watermark nor label
      expect(strictHeaders[0]).not.toContain("PowerPlusWaterMarkObject");
      expect(strictHeaders[0]).not.toContain("CONF_LABEL");
      expect(strictHeaders[1]).toContain("PowerPlusWaterMarkObject");
      expect(strictHeaders[1]).not.toContain("<w:pBdr>");
      expect(strictHeaders[1]).not.toContain("CONF_LABEL | 2026-12-19");
      expect(strictHeaders[2]).toContain("PowerPlusWaterMarkObject");
      expect(strictHeaders[2]).toContain("CONF_LABEL | 2026-12-19");
      expect(strictHeaders[3]).toContain("PowerPlusWaterMarkObject");
      expect(strictHeaders[3]).toContain("CONF_LABEL | 2026-12-19");
      expect(strictHeaders[4]).not.toContain("PowerPlusWaterMarkObject");
      expect(strictHeaders[4]).not.toContain("CONF_LABEL");
      expect(strictFooters[2]).toContain("作成者A | CONF_LABEL");
      expect(strictFooters[3]).toContain("作成者A | CONF_LABEL");
    });
  });

  describe("cover confidential label (#270)", () => {
    const safePng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    it("outputs right-aligned confidential label on cover for standard/strict modes, falls back to CONFIDENTIAL, and omits it when mode is none", async () => {
      const stdMd = `---
title: "表紙機密標準テスト"
author: "作成者"
cover: true
back_cover: false
toc: false
confidential_mode: "standard"
confidential_label: "社外秘"
---

# 本文
`;
      const stdDocXml = getZipText(
        readZipEntries(await exportMarkdownToDocxBuffer(stdMd, {}, { locale: "ja" })),
        "word/document.xml"
      );
      assertWellFormedXml(stdDocXml, "standard cover document.xml");
      const stdCoverXml = stdDocXml.split("<w:sectPr")[0];
      expect(stdCoverXml).toContain("社外秘");
      expect(stdCoverXml).toContain('<w:jc w:val="right"/>');
      expect(stdCoverXml).toContain('<w:spacing w:val="16"/>');
      expect(stdCoverXml).toContain('<w:sz w:val="22"/>');
      const stdConfRun = stdCoverXml.match(/<w:r>(?:(?!<w:r>)[\s\S])*?社外秘[\s\S]*?<\/w:r>/);
      expect(stdConfRun).not.toBeNull();
      expect(stdConfRun![0]).toContain('<w:sz w:val="22"/>');

      const strictBlankMd = `---
title: "表紙機密厳格テスト"
cover: true
back_cover: false
toc: false
confidential_mode: "strict"
confidential_label: "   "
---

# 本文
`;
      const strictDocXml = getZipText(
        readZipEntries(await exportMarkdownToDocxBuffer(strictBlankMd, {}, { locale: "ja" })),
        "word/document.xml"
      );
      assertWellFormedXml(strictDocXml, "strict blank cover document.xml");
      const strictCoverXml = strictDocXml.split("<w:sectPr")[0];
      expect(strictCoverXml).toContain("CONFIDENTIAL");
      expect(strictCoverXml).toContain('<w:jc w:val="right"/>');
      expect(strictCoverXml).toContain('<w:sz w:val="22"/>');

      const noneMd = `---
title: "公開表紙テスト"
cover: true
back_cover: false
toc: false
confidential_mode: "none"
confidential_label: "極秘ラベル"
---

# 本文
`;
      const noneDocXml = getZipText(
        readZipEntries(await exportMarkdownToDocxBuffer(noneMd, {}, { locale: "ja" })),
        "word/document.xml"
      );
      assertWellFormedXml(noneDocXml, "none cover document.xml");
      const noneCoverXml = noneDocXml.split("<w:sectPr")[0];
      expect(noneCoverXml).not.toContain("極秘ラベル");
      expect(noneCoverXml).not.toContain("CONFIDENTIAL");
    });

    it("renders a 2-column borderless table when both cover logo and confidential label exist, and escapes XML without expanding placeholders", async () => {
      const logoMd = `---
title: "秘密の件名"
cover: true
back_cover: false
toc: false
logo: "${safePng}"
logo_position: "cover-only"
confidential_mode: "standard"
confidential_label: "社外秘 <A&B> {title}"
---

# 本文
`;
      const entries = readZipEntries(await exportMarkdownToDocxBuffer(logoMd, {}, { locale: "ja" }));
      const docXml = getZipText(entries, "word/document.xml");
      assertWellFormedXml(docXml, "logo + confidential cover document.xml");
      const coverXml = docXml.split("<w:sectPr")[0];

      // Nested 2-column borderless table inside the outer 1x1 cover frame table
      const tblCount = (coverXml.match(/<w:tbl>/g) ?? []).length;
      expect(tblCount).toBe(2);
      expect(coverXml).toContain("社外秘 &lt;A&amp;B&gt; {title}");
      expect(coverXml).not.toContain("社外秘 &lt;A&amp;B&gt; 秘密の件名");
      expect(coverXml).toContain('<w:jc w:val="right"/>');
      expect(coverXml).toContain('<w:sz w:val="22"/>');
      expect(coverXml).toContain('descr="Logo"');

      // Direct unit check on buildDocxCoverSection for standard vs none
      const theme = resolveDocxTheme(DEFAULT_FRONTMATTER, "ja");
      const sectionWithLabel = buildDocxCoverSection(
        {
          ...DEFAULT_FRONTMATTER,
          cover: true,
          confidential_mode: "standard",
          confidential_label: "CONFIDENTIAL",
        },
        theme
      );
      const sectionWithoutLabel = buildDocxCoverSection(
        {
          ...DEFAULT_FRONTMATTER,
          cover: true,
          confidential_mode: "none",
          confidential_label: "CONFIDENTIAL",
        },
        theme
      );
      expect(sectionWithLabel.children.length).toBeGreaterThan(0);
      expect(sectionWithoutLabel.children.length).toBeGreaterThan(0);
    });
  });
});
