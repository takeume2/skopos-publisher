import { describe, it, expect } from "vitest";
import { inflateRawSync } from "node:zlib";
import { Paragraph, TextRun } from "docx";
import { Math as DocxMath } from "docx/math";
import { TextWatermark } from "docx/watermarks";
import { exportMarkdownToDocxBuffer } from "@/lib/docx/export-docx";
import {
  buildDisplayMathParagraph,
  buildInlineMathChild,
  convertLatexToMathComponents,
} from "@/lib/docx/convert-math";
import {
  buildStrictWatermark,
  computeWatermarkDimensions,
} from "@/lib/docx/header-footer";
import { resolveDocxPageLayout, resolveDocxTheme } from "@/lib/docx/theme";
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

describe("Word export Phase 3: OMML math conversion (#103)", () => {
  const theme = resolveDocxTheme(DEFAULT_FRONTMATTER, "ja");

  it("converts valid LaTeX into OMML components and returns null on empty or unsupported input", () => {
    expect(convertLatexToMathComponents("E = mc^2")).not.toBeNull();
    expect(
      convertLatexToMathComponents(
        "S = \\sum_{i=1}^{N} \\left( \\alpha \\cdot P_{\\text{orphan}}(i) + \\beta \\cdot \\left| H_{\\text{page}} - \\sum_{j \\in i} h_j \\right| \\right)"
      )
    ).not.toBeNull();

    expect(convertLatexToMathComponents("")).toBeNull();
    expect(convertLatexToMathComponents("   ")).toBeNull();
    expect(convertLatexToMathComponents("{}")).toBeNull();
    expect(convertLatexToMathComponents("\\unknownmacro{x}")).toBeNull();
    expect(convertLatexToMathComponents("\\frac{1}{")).toBeNull();
  });

  it("builds DocxMath for valid inline math and monospace TextRun fallback for invalid LaTeX", () => {
    const valid = buildInlineMathChild(
      "x^2 + y^2",
      { size: theme.bodySizeHalfPt, color: theme.colors.text },
      theme
    );
    expect(valid).toBeInstanceOf(DocxMath);

    const fallback = buildInlineMathChild(
      "\\unsupportedcmd{a}",
      { size: theme.bodySizeHalfPt, color: theme.colors.text },
      theme
    );
    expect(fallback).toBeInstanceOf(TextRun);

    expect(
      buildInlineMathChild("   ", { size: theme.bodySizeHalfPt, color: theme.colors.text }, theme)
    ).toBeNull();
  });

  it("builds display math Paragraph for valid LaTeX and fallback Paragraph for invalid LaTeX", () => {
    const valid = buildDisplayMathParagraph("\\frac{a}{b}", theme);
    expect(valid).toBeInstanceOf(Paragraph);

    const fallback = buildDisplayMathParagraph("\\badcmd{1}\n\\badcmd{2}", theme);
    expect(fallback).toBeInstanceOf(Paragraph);

    expect(buildDisplayMathParagraph("", theme)).toBeNull();
  });

  it("emits OMML m:oMath and m:oMathPara elements in document.xml for inline and display math across blocks", async () => {
    const md = `---
title: "数式テスト"
cover: false
back_cover: false
toc: false
---

# 評価モデル $S$

インライン数式 $E = mc^2$ および $P_{\\text{orphan}}$ を含む本文です。

$$
S = \\sum_{i=1}^{N} \\left( \\alpha \\cdot P_{\\text{orphan}}(i) + \\beta \\cdot \\left| H_{\\text{page}} - \\sum_{j \\in i} h_j \\right| \\right)
$$

- リスト内の数式: $\\frac{a}{b}$

| 指標 | 定義 |
| --- | --- |
| スコア | $\\sqrt{x^2 + y^2}$ |

> 引用内の表示数式:
>
> $$
> \\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
> $$
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = getZipText(readZipEntries(buf), "word/document.xml");

    expect(docXml).toContain("<m:oMath>");
    expect(docXml).toContain("<m:oMathPara>");
    expect(docXml).toContain("<m:sSup>");
    expect(docXml).toContain("<m:sSub>");
    expect(docXml).toContain("<m:nary>");
    expect(docXml).toContain("<m:f>");
    expect(docXml).toContain("<m:rad>");
    expect(docXml).not.toContain("<m:oMath/>");
  });

  it("falls back cleanly without failing export when inline or display LaTeX is invalid", async () => {
    const md = `---
title: "不正数式フォールバック"
cover: false
back_cover: false
toc: false
---

インライン不正数式 $\\unknowncmd{x}$ のテストです。

$$
\\unknownblock{a}
\\frac{1}{
$$
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const docXml = getZipText(readZipEntries(buf), "word/document.xml");

    expect(docXml).toContain("\\unknowncmd{x}");
    expect(docXml).toContain("\\unknownblock{a}");
    expect(docXml).toContain("\\frac{1}{");
    expect(docXml).not.toContain("<m:oMath>");
    expect(docXml).not.toContain("<m:oMathPara>");
  });
});

describe("Word export Phase 3: strict confidential diagonal watermark (#103)", () => {
  it("builds TextWatermark only when confidential_mode is strict", () => {
    const theme = resolveDocxTheme(DEFAULT_FRONTMATTER, "ja");

    expect(
      buildStrictWatermark({ ...DEFAULT_FRONTMATTER, confidential_mode: "none" }, theme)
    ).toBeNull();
    expect(
      buildStrictWatermark({ ...DEFAULT_FRONTMATTER, confidential_mode: "standard" }, theme)
    ).toBeNull();
    expect(
      buildStrictWatermark(
        { ...DEFAULT_FRONTMATTER, confidential_mode: "strict", confidential_label: "社外秘" },
        theme
      )
    ).toBeInstanceOf(TextWatermark);
  });

  it("computes bounded watermark dimensions across label lengths and page sizes", () => {
    const a4Layout = resolveDocxPageLayout("A4", "portrait");
    const b5Layout = resolveDocxPageLayout("B5", "portrait");

    const shortJa = computeWatermarkDimensions("社外秘", a4Layout);
    const standardEn = computeWatermarkDimensions("CONFIDENTIAL", a4Layout);
    const longText = computeWatermarkDimensions(
      "STRICTLY CONFIDENTIAL - DO NOT REDISTRIBUTE OUTSIDE ORGANIZATION",
      a4Layout
    );
    const b5En = computeWatermarkDimensions("CONFIDENTIAL", b5Layout);

    expect(shortJa.heightPt).toBeLessThanOrEqual(96);
    expect(shortJa.widthPt).toBeLessThan(standardEn.widthPt);
    expect(standardEn.heightPt).toBeGreaterThanOrEqual(28);
    expect(standardEn.heightPt).toBeLessThanOrEqual(96);
    expect(longText.heightPt).toBeGreaterThanOrEqual(28);
    expect(b5En.widthPt).toBeLessThan(standardEn.widthPt);

    const fallbackLayout = {
      ...a4Layout,
      size: { width: "210mm" as const, height: "297mm" as const },
    };
    const fallbackDims = computeWatermarkDimensions("CONFIDENTIAL", fallbackLayout);
    expect(fallbackDims).toEqual(standardEn);
  });

  it("embeds a diagonal VML watermark in content headers for strict mode without expanding variables", async () => {
    const md = `---
title: "極秘仕様書"
author: "作成者"
date: "2026-12-19"
cover: false
back_cover: false
toc: false
confidential_mode: "strict"
confidential_label: "社外秘 & {title}"
header_right: "{date}"
footer_left: "{author}"
---

本文です。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const headerXml = getZipText(entries, "word/header1.xml");

    expect(headerXml).toContain("<w:pict>");
    expect(headerXml).toContain("PowerPlusWaterMarkObject");
    expect(headerXml).toContain("rotation:315");
    expect(headerXml).toContain('opacity="0.14"');
    expect(headerXml).toContain('string="社外秘 &amp; {title}"');
    expect(headerXml).not.toContain('string="社外秘 &amp; 極秘仕様書"');
    expect(headerXml).toContain("社外秘 &amp; {title} | 2026-12-19");
  });

  it("omits VML watermark in standard and none confidential modes", async () => {
    for (const mode of ["none", "standard"] as const) {
      const md = `---
title: "通常文書"
cover: false
back_cover: false
toc: false
confidential_mode: "${mode}"
confidential_label: "社外秘"
---

本文です。
`;
      const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
      const headerXml = getZipText(readZipEntries(buf), "word/header1.xml");

      expect(headerXml).not.toContain("<w:pict>");
      expect(headerXml).not.toContain("PowerPlusWaterMarkObject");
    }
  });

  it("places strict watermark on frontmatter/mainmatter/backmatter headers while excluding cover and back_cover", async () => {
    const md = `---
title: "ゾーン別厳格透かし"
cover: true
back_cover: true
toc: false
confidential_mode: "strict"
confidential_label: "STRICT ONLY"
---

<!-- frontmatter -->

まえがきです。

<!-- mainmatter -->

# 本編

本文です。

<!-- backmatter -->

# 付録

付録です。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const headerEntries = [...entries.entries()]
      .filter(([name]) => /^word\/header\d+\.xml$/.test(name))
      .sort(([a], [b]) => a.localeCompare(b));

    // 5 sections: cover, frontmatter, mainmatter, backmatter, back_cover
    expect(headerEntries.length).toBe(5);
    const xmls = headerEntries.map(([, data]) => data.toString("utf8"));

    // Cover (header1) and back_cover (header5) have no watermark
    expect(xmls[0]).not.toContain("PowerPlusWaterMarkObject");
    expect(xmls[4]).not.toContain("PowerPlusWaterMarkObject");

    // Frontmatter (header2) has watermark, no running header border
    expect(xmls[1]).toContain("PowerPlusWaterMarkObject");
    expect(xmls[1]).toContain('string="STRICT ONLY"');
    expect(xmls[1]).not.toContain("<w:pBdr>");

    // Mainmatter (header3) and backmatter (header4) have watermark + running header
    expect(xmls[2]).toContain("PowerPlusWaterMarkObject");
    expect(xmls[2]).toContain("STRICT ONLY");
    expect(xmls[3]).toContain("PowerPlusWaterMarkObject");
    expect(xmls[3]).toContain("STRICT ONLY");
  });
});
