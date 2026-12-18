import { describe, it, expect } from "vitest";
import { inflateRawSync } from "node:zlib";
import { exportMarkdownToDocxBuffer } from "@/lib/docx/export-docx";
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

  it("inserts a page break after TOC for normal body headings, but avoids double page break before a chapter cover", async () => {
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
    expect(normalXml).toContain('<w:br w:type="page"/>');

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
});
