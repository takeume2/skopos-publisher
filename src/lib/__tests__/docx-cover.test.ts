import { describe, it, expect } from "vitest";
import { inflateRawSync, inflateSync } from "node:zlib";
import { exportMarkdownToDocxBuffer } from "@/lib/docx/export-docx";
import {
  encodeRgbaRowPng,
  resolveBackCoverPalette,
  resolveCoverPalette,
} from "@/lib/docx/cover";
import { decodeDocxRasterDataUrl } from "@/lib/docx/assets";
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
  if (eocdOffset === -1) throw new Error("Invalid ZIP archive");
  const cdEntries = buffer.readUInt16LE(eocdOffset + 10);
  let offset = buffer.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < cdEntries; i++) {
    const method = buffer.readUInt16LE(offset + 10);
    const compSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOff = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    const lNameLen = buffer.readUInt16LE(localOff + 26);
    const lExtraLen = buffer.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = buffer.subarray(start, start + compSize);
    entries.set(
      name,
      method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : Buffer.alloc(0)
    );
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function getZipText(entries: Map<string, Buffer>, path: string): string {
  return entries.get(path)?.toString("utf8") ?? "";
}

// Valid 1x1 PNG data URLs (distinct bytes for cover / logo / back cover)
const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SAMPLE_LOGO_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("docx cover & back cover (#99)", () => {
  it("encodes valid RGBA PNG bytes decodable by zlib and decodeDocxRasterDataUrl", () => {
    const png = encodeRgbaRowPng([
      [255, 255, 255, 240],
      [15, 23, 42, 128],
    ]);
    // Verify signature & IHDR width=2, height=1, RGBA
    expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const dataUrl = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
    const decoded = decodeDocxRasterDataUrl(dataUrl);
    expect(decoded).not.toBeNull();
    expect(decoded?.widthPx).toBe(2);
    expect(decoded?.heightPx).toBe(1);

    // Extract IDAT chunk and verify zlib payload inflates to exact RGBA scanline
    const idatStart = 8 + 25; // sig + IHDR
    const idatLen = Buffer.from(png).readUInt32BE(idatStart);
    const idatData = png.subarray(idatStart + 8, idatStart + 8 + idatLen);
    const inflated = inflateSync(idatData);
    expect(Array.from(inflated)).toEqual([0, 255, 255, 255, 240, 15, 23, 42, 128]);
  });

  it("resolves cover and back-cover palettes for themes, overrides, and overlay modes", () => {
    const businessTheme = resolveDocxTheme(
      { ...DEFAULT_FRONTMATTER, theme: "business", primary_color: "#112233", accent_color: "#445566" },
      "ja"
    );
    const busCover = resolveCoverPalette(
      { ...DEFAULT_FRONTMATTER, theme: "business", primary_color: "#112233", accent_color: "#445566" },
      businessTheme,
      false
    );
    expect(busCover.bgColor).toBe("112233");
    expect(busCover.accentColor).toBe("445566");
    expect(busCover.titleColor).toBe("FFFFFF");

    const minTheme = resolveDocxTheme({ ...DEFAULT_FRONTMATTER, theme: "minimal" }, "ja");
    const minCover = resolveCoverPalette({ ...DEFAULT_FRONTMATTER, theme: "minimal" }, minTheme, false);
    expect(minCover.bgColor).toBeNull();
    expect(minCover.leftStripeColor).toBe("18181B");
    expect(minCover.titleColor).toBe("18181B");

    const lightImg = resolveCoverPalette({ ...DEFAULT_FRONTMATTER, cover_overlay: "light-fade" }, businessTheme, true);
    expect(lightImg.bgColor).toBeNull();
    expect(lightImg.titleColor).toBe("112233");

    const darkImg = resolveCoverPalette({ ...DEFAULT_FRONTMATTER, cover_overlay: "dark-fade" }, businessTheme, true);
    expect(darkImg.titleColor).toBe("FFFFFF");

    const backDark = resolveBackCoverPalette({ ...DEFAULT_FRONTMATTER, cover_overlay: "dark-fade" }, businessTheme, true);
    expect(backDark.titleColor).toBe("FFFFFF");
    expect(backDark.bgColor).toBeNull();

    const backPlain = resolveBackCoverPalette({ ...DEFAULT_FRONTMATTER }, businessTheme, false);
    expect(backPlain.bgColor).toBe(businessTheme.colors.bgSubtle);
  });

  it("generates an unnumbered theme-colored cover section with title, subtitle, recipient, author, and date", async () => {
    const md = `---
title: "システム提案書\\n2026年度版"
subtitle: "次世代プラットフォーム構想"
recipient: "株式会社サンプル 御中"
author: "スコポス株式会社"
date: "2026-12-19"
theme: "business"
cover: true
back_cover: false
---

# 第1章 概要

本文テキストです。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    // 2 sections: cover (unnumbered, centered) + body (nextPage, starts at 1)
    const sectPrs = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs.length).toBe(2);
    expect(sectPrs[0]).toContain("<w:pgNumType/>");
    expect(sectPrs[0]).toContain('<w:vAlign w:val="center"/>');
    expect(sectPrs[1]).toContain('<w:type w:val="nextPage"/>');
    expect(sectPrs[1]).toContain('w:start="1"');
    // Cover header/footer (header1/footer1) have no text or page fields
    expect(getZipText(entries, "word/header1.xml")).not.toContain("システム提案書");
    expect(getZipText(entries, "word/footer1.xml")).not.toContain("PAGE");

    // Cover fields & multi-line title break present
    expect(docXml).toContain("システム提案書");
    expect(docXml).toContain("2026年度版");
    expect(docXml).toContain("次世代プラットフォーム構想");
    expect(docXml).toContain("株式会社サンプル 御中");
    expect(docXml).toContain("スコポス株式会社");
    expect(docXml).toContain("2026-12-19");

    // Full-bleed theme color background anchored behind document relative to page
    expect(docXml).toContain('behindDoc="1"');
    expect(docXml).toContain('relativeFrom="page"');
    const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(mediaKeys.length).toBe(1);
  });

  it("places full-page cover_image and approximates light-fade, dark-fade, and none overlays", async () => {
    const buildWithOverlay = async (overlay: "light-fade" | "dark-fade" | "none") => {
      const md = `---
title: "画像表紙テスト"
subtitle: "オーバーレイ検証"
cover: true
back_cover: false
cover_image: "asset:hero.png"
cover_overlay: "${overlay}"
---

本文です。
`;
      const buf = await exportMarkdownToDocxBuffer(
        md,
        { "asset:hero.png": SAMPLE_PNG_DATA_URL },
        { locale: "ja" }
      );
      return readZipEntries(buf);
    };

    const lightEntries = await buildWithOverlay("light-fade");
    const lightDoc = getZipText(lightEntries, "word/document.xml");
    const lightMedia = Array.from(lightEntries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(lightMedia.length).toBe(2); // cover image + light-fade RGBA gradient overlay
    expect(lightDoc).toContain('relativeHeight="1"');
    expect(lightDoc).toContain('relativeHeight="2"');
    expect(lightDoc).toContain('w:val="1E3A5F"'); // dark primary title on light-fade

    const darkEntries = await buildWithOverlay("dark-fade");
    const darkDoc = getZipText(darkEntries, "word/document.xml");
    const darkMedia = Array.from(darkEntries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(darkMedia.length).toBe(2); // cover image + dark-fade RGBA gradient overlay
    expect(darkDoc).toContain('w:val="FFFFFF"'); // white title on dark-fade

    const noneEntries = await buildWithOverlay("none");
    const noneDoc = getZipText(noneEntries, "word/document.xml");
    const noneMedia = Array.from(noneEntries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(noneMedia.length).toBe(1); // cover image only, no overlay PNG
    expect(noneDoc).toContain('w:val="FFFFFF"');
  });

  it("places logo on cover and/or header according to logo_position", async () => {
    const runCase = async (logoPosition: "cover-only" | "cover-and-header" | "header-only") => {
      const md = `---
title: "ロゴ配置テスト"
cover: true
back_cover: false
logo: "asset:brand.png"
logo_position: "${logoPosition}"
---

本文です。
`;
      const buf = await exportMarkdownToDocxBuffer(
        md,
        { "asset:brand.png": SAMPLE_LOGO_PNG_DATA_URL },
        { locale: "ja" }
      );
      const entries = readZipEntries(buf);
      const docXml = getZipText(entries, "word/document.xml");
      const headerXmls = Array.from(entries.keys())
        .filter((k) => /^word\/header\d+\.xml$/.test(k))
        .map((k) => getZipText(entries, k));
      return {
        hasCoverLogo: docXml.includes('name="Logo"'),
        hasHeaderLogo: headerXmls.some((xml) => xml.includes('name="Logo"')),
      };
    };

    expect(await runCase("cover-only")).toEqual({ hasCoverLogo: true, hasHeaderLogo: false });
    expect(await runCase("cover-and-header")).toEqual({ hasCoverLogo: true, hasHeaderLogo: true });
    expect(await runCase("header-only")).toEqual({ hasCoverLogo: false, hasHeaderLogo: true });
  });

  it("generates an unnumbered back cover (colophon) with multiline back_cover_text and back_cover_image", async () => {
    const md = `---
title: "奥付テスト\\n文書"
author: "株式会社テスト"
date: "2026-12-19"
cover: false
back_cover: true
back_cover_image: "asset:back.png"
cover_overlay: "dark-fade"
back_cover_text: |
  発行: 株式会社テスト
  東京都千代田区1-1-1
  Copyright 2026 Test Inc.
---

# 本文

メインコンテンツです。
`;

    const buf = await exportMarkdownToDocxBuffer(
      md,
      { "asset:back.png": SAMPLE_PNG_DATA_URL },
      { locale: "ja" }
    );
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");

    const sectPrs = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs.length).toBe(2); // body + back cover
    expect(sectPrs[0]).toContain('w:start="1"');
    expect(sectPrs[1]).toContain('<w:type w:val="nextPage"/>');
    expect(sectPrs[1]).toContain('<w:vAlign w:val="bottom"/>');
    expect(sectPrs[1]).toContain("<w:pgNumType/>");
    expect(getZipText(entries, "word/footer2.xml")).not.toContain("PAGE");

    // Single-line normalized title + all multiline back_cover_text lines + author/date
    expect(docXml).toContain("奥付テスト文書");
    expect(docXml).toContain("発行: 株式会社テスト");
    expect(docXml).toContain("東京都千代田区1-1-1");
    expect(docXml).toContain("Copyright 2026 Test Inc.");
    expect(docXml).toContain("株式会社テスト");
    expect(docXml).toContain("2026-12-19");

    // Back cover image + dark-fade overlay embedded
    const mediaKeys = Array.from(entries.keys()).filter((k) => k.startsWith("word/media/"));
    expect(mediaKeys.length).toBe(2);
    expect(docXml).toContain('name="Back Cover Background"');
    expect(docXml).toContain('name="Back Cover Overlay"');
  });

  it("falls back safely without fetching external URLs or crashing on missing cover/logo/back_cover assets", async () => {
    const md = `---
title: "フォールバック検証"
cover: true
back_cover: true
cover_image: "https://example.com/blocked.png"
back_cover_image: "asset:missing-back.png"
logo: "asset:missing-logo.png"
logo_position: "cover-and-header"
back_cover_text: "連絡先テスト"
---

本文です。
`;

    const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
    const entries = readZipEntries(buf);
    const docXml = getZipText(entries, "word/document.xml");
    const relsXml = getZipText(entries, "word/_rels/document.xml.rels");

    const sectPrs = docXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sectPrs.length).toBe(3); // cover + body + back cover
    expect(sectPrs[0]).toContain("<w:pgNumType/>");
    expect(sectPrs[1]).toContain('w:start="1"');
    expect(sectPrs[2]).toContain("<w:pgNumType/>");
    expect(relsXml).not.toContain("https://example.com/blocked.png");
    expect(docXml).toContain("フォールバック検証");
    expect(docXml).toContain("連絡先テスト");
  });
});
