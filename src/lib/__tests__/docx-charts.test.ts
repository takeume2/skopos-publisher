import { describe, it, expect, vi, afterEach } from "vitest";
import { inflateRawSync } from "node:zlib";
import { exportMarkdownToDocxBuffer } from "@/lib/docx/export-docx";
import { resolveDocxTheme } from "@/lib/docx/theme";
import {
  buildColorBarSvg,
  buildPieOrDonutSvg,
  FALLBACK_TRANSPARENT_PNG_BYTES,
  parseChartDirectivesFromHtml,
  rasterizeSvgToPng,
} from "@/lib/docx/convert-charts";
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
  if (eocdOffset === -1) throw new Error("Invalid ZIP archive: EOCD not found");
  const cdEntries = buffer.readUInt16LE(eocdOffset + 10);
  let offset = buffer.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < cdEntries; i++) {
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

function assertWellFormedXml(xml: string, label: string): Document {
  const parsed = new DOMParser().parseFromString(xml, "application/xml");
  const err = parsed.querySelector("parsererror");
  expect(err, `Invalid XML in ${label}: ${err?.textContent ?? ""}`).toBeNull();
  return parsed;
}

// Distinct valid 1x1 blue PNG for verifying custom rasterized PNG fallback bytes
const CUSTOM_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const CUSTOM_PNG_BYTES = new Uint8Array(
  Buffer.from(CUSTOM_PNG_DATA_URL.split(",")[1], "base64")
);

describe("docx Phase 2 charts SVG embedding (#101)", () => {
  const jaTheme = resolveDocxTheme({ ...DEFAULT_FRONTMATTER, lang: "ja" }, "ja");
  const enTheme = resolveDocxTheme({ ...DEFAULT_FRONTMATTER, lang: "en" }, "en");

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("parseChartDirectivesFromHtml", () => {
    it("parses colorbar, pie, and donut directives including optional titles and multiline specs", () => {
      const html = [
        "<!-- colorbar: Critical=2, High=5 -->",
        "<!-- pie(売上比率): A=30, B=70 -->",
        "<!-- DONUT(案件内訳):\n進行中=4,\n完了=6\n-->",
        "<!-- pie: X=10, Y=20 -->",
      ].join("\n");
      expect(parseChartDirectivesFromHtml(html)).toEqual([
        { kind: "colorbar", spec: "Critical=2, High=5" },
        { kind: "pie", title: "売上比率", spec: "A=30, B=70" },
        { kind: "donut", title: "案件内訳", spec: "進行中=4,\n完了=6" },
        { kind: "pie", title: "", spec: "X=10, Y=20" },
      ]);
    });

    it("ignores unrelated HTML comments", () => {
      expect(
        parseChartDirectivesFromHtml("<!-- pagebreak --><!-- cards: 3 --><!-- hl: high -->")
      ).toEqual([]);
      expect(parseChartDirectivesFromHtml("")).toEqual([]);
    });
  });

  describe("buildColorBarSvg", () => {
    it("builds a valid SVG with segments, labels, legend, and localized totals", () => {
      const ja = buildColorBarSvg("Critical=2, High=5, Low=3 (#0ea5e9)", jaTheme);
      expect(ja).not.toBeNull();
      expect(ja!.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(ja!.svg).toContain('fill="#9f1239"');
      expect(ja!.svg).toContain('fill="#ea580c"');
      expect(ja!.svg).toContain('fill="#0ea5e9"');
      expect(ja!.svg).toContain("50%");
      expect(ja!.svg).toContain("計 10");

      const en = buildColorBarSvg("High=4, Low=6", enTheme);
      expect(en!.svg).toContain("Total 10");
    });

    it("handles zero-total colorbars, legend wrapping, XML escaping, and invalid specs", () => {
      const zero = buildColorBarSvg("A=0, B=0", jaTheme);
      expect(zero).not.toBeNull();
      expect(zero!.svg).toContain(">0</text>");

      const escaped = buildColorBarSvg("A & <B>=5, \"C\"=5", jaTheme);
      expect(escaped!.svg).toContain("A &amp; &lt;B&gt;");
      expect(escaped!.svg).toContain("&quot;C&quot;");

      const shortBar = buildColorBarSvg("A=1, B=1", jaTheme);
      const longBar = buildColorBarSvg(
        "ItemOne=1, ItemTwo=2, ItemThree=3, ItemFour=4, ItemFive=5, ItemSix=6, ItemSeven=7",
        jaTheme
      );
      expect(longBar!.height).toBeGreaterThan(shortBar!.height);
      expect(buildColorBarSvg("not-a-valid-spec", jaTheme)).toBeNull();
    });
  });

  describe("buildPieOrDonutSvg", () => {
    it("builds donut SVG with title, slice paths, center total, and localized labels", () => {
      const donut = buildPieOrDonutSvg("donut", "進行中=4, 完了=6", "案件内訳", jaTheme);
      expect(donut).not.toBeNull();
      expect(donut!.svg).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(donut!.svg).toContain("案件内訳");
      expect(donut!.svg).toContain("<path d=");
      expect(donut!.svg).toContain(">10</text>");
      expect(donut!.svg).toContain(">合計</text>");
      expect(donut!.svg).toContain("60%");
      expect(donut!.altText).toContain("案件内訳:");
    });

    it("builds pie SVG, full-circle single-segment SVG, zero-total SVG, and escapes XML", () => {
      const pie = buildPieOrDonutSvg("pie", "A=30, B=70", "", enTheme);
      expect(pie).not.toBeNull();
      expect(pie!.svg).toContain("<path d=");
      expect(pie!.svg).toContain(">Total</text>");
      expect(pie!.svg).toContain("70%");

      const fullDonut = buildPieOrDonutSvg("donut", "Only=10", "<Title & Co>", enTheme);
      expect(fullDonut!.svg).toContain("<circle ");
      expect(fullDonut!.svg).toContain("&lt;Title &amp; Co&gt;");

      const fullPie = buildPieOrDonutSvg("pie", "Only=10", "", enTheme);
      expect(fullPie!.svg).toContain("<circle ");

      const zeroPie = buildPieOrDonutSvg("pie", "A=0", "", jaTheme);
      expect(zeroPie!.svg).toContain(">0</text>");

      const zeroDonut = buildPieOrDonutSvg("donut", "A=0", "", jaTheme);
      expect(zeroDonut!.svg).toContain('stroke="#e2e8f0"');

      expect(buildPieOrDonutSvg("pie", "invalid", "", jaTheme)).toBeNull();
    });
  });

  describe("rasterizeSvgToPng", () => {
    it("returns fallback PNG bytes when inputs are invalid or browser canvas is unavailable", async () => {
      expect(await rasterizeSvgToPng("", 100, 100)).toEqual(FALLBACK_TRANSPARENT_PNG_BYTES);
      expect(await rasterizeSvgToPng("<svg/>", 0, 100)).toEqual(FALLBACK_TRANSPARENT_PNG_BYTES);
      vi.stubGlobal("document", undefined);
      expect(await rasterizeSvgToPng("<svg/>", 200, 100)).toEqual(FALLBACK_TRANSPARENT_PNG_BYTES);
    });

    it("rasterizes SVG via browser canvas toBlob and revokes object URL", async () => {
      const drawImage = vi.fn();
      const revokeObjectURL = vi.fn();
      const createObjectURL = vi.fn(() => "blob:mock-svg");
      const mockCanvas = {
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({ drawImage })),
        toBlob: vi.fn((cb: (b: Blob | null) => void) =>
          cb({
            arrayBuffer: async () =>
              CUSTOM_PNG_BYTES.buffer.slice(
                CUSTOM_PNG_BYTES.byteOffset,
                CUSTOM_PNG_BYTES.byteOffset + CUSTOM_PNG_BYTES.byteLength
              ),
          } as Blob)
        ),
      };
      vi.stubGlobal("document", { createElement: vi.fn(() => mockCanvas) });
      vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
      vi.stubGlobal(
        "Image",
        class MockImage {
          onload: (() => void) | null = null;
          onerror: (() => void) | null = null;
          set src(_v: string) {
            queueMicrotask(() => this.onload?.());
          }
        }
      );

      const bytes = await rasterizeSvgToPng('<svg xmlns="http://www.w3.org/2000/svg"/>', 300, 120);
      expect(mockCanvas.width).toBe(600);
      expect(mockCanvas.height).toBe(240);
      expect(drawImage).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-svg");
      expect(bytes).toEqual(CUSTOM_PNG_BYTES);
    });

    it("falls back to canvas.toDataURL when toBlob is absent and handles image errors safely", async () => {
      const mockCanvas = {
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({ drawImage: vi.fn() })),
        toDataURL: vi.fn(() => CUSTOM_PNG_DATA_URL),
      };
      vi.stubGlobal("document", { createElement: vi.fn(() => mockCanvas) });
      vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:mock"), revokeObjectURL: vi.fn() });
      vi.stubGlobal(
        "Image",
        class MockImage {
          onload: (() => void) | null = null;
          set src(_v: string) {
            queueMicrotask(() => this.onload?.());
          }
        }
      );
      expect(await rasterizeSvgToPng("<svg/>", 200, 100)).toEqual(CUSTOM_PNG_BYTES);

      vi.stubGlobal(
        "Image",
        class FailingImage {
          onerror: (() => void) | null = null;
          set src(_v: string) {
            queueMicrotask(() => this.onerror?.());
          }
        }
      );
      expect(await rasterizeSvgToPng("<svg/>", 200, 100)).toEqual(FALLBACK_TRANSPARENT_PNG_BYTES);
    });
  });

  describe("DOCX ZIP integration", () => {
    it("embeds colorbar, pie, and donut as SVG with PNG fallbacks inside the .docx archive", async () => {
      const md = [
        "---",
        "cover: false",
        "back_cover: false",
        "---",
        "",
        "# グラフ確認",
        "",
        "<!-- colorbar: Critical=2, High=5, Medium=3 -->",
        "",
        "<!-- donut(案件内訳): 進行中=4, 完了=6 -->",
        "",
        "<!-- pie(区分): A=25, B=75 -->",
      ].join("\n");

      const svgToPng = vi.fn(async () => CUSTOM_PNG_BYTES);
      const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja", svgToPng });
      const entries = readZipEntries(buf);

      const svgFiles = Array.from(entries.keys()).filter(
        (k) => k.startsWith("word/media/") && k.endsWith(".svg")
      );
      const pngFiles = Array.from(entries.keys()).filter(
        (k) => k.startsWith("word/media/") && k.endsWith(".png")
      );

      expect(svgToPng).toHaveBeenCalledTimes(3);
      expect(svgFiles).toHaveLength(3);
      expect(pngFiles.length).toBeGreaterThanOrEqual(1);

      const svgContents = svgFiles.map((f) => entries.get(f)!.toString("utf8"));
      expect(svgContents.some((s) => s.includes("計 10") && s.includes('fill="#9f1239"'))).toBe(true);
      expect(svgContents.some((s) => s.includes("案件内訳") && s.includes(">合計</text>"))).toBe(true);
      expect(svgContents.some((s) => s.includes("区分") && s.includes("75%"))).toBe(true);

      for (const pngFile of pngFiles) {
        expect(new Uint8Array(entries.get(pngFile)!)).toEqual(CUSTOM_PNG_BYTES);
      }

      const docXml = entries.get("word/document.xml")!.toString("utf8");
      const relsXml = entries.get("word/_rels/document.xml.rels")!.toString("utf8");
      const contentTypesXml = entries.get("[Content_Types].xml")!.toString("utf8");
      expect(docXml).toContain("asvg:svgBlip");
      expect(relsXml).toContain(".svg");
      expect(relsXml).toContain(".png");
      expect(contentTypesXml).toContain("image/svg+xml");
      expect(contentTypesXml).toContain("image/png");
    });

    it("skips invalid chart directives, preserves adjacent pagebreak, and works inside zones/blockquotes", async () => {
      const md = [
        "<!-- mainmatter -->",
        "",
        "<!-- colorbar: invalid-spec -->",
        "",
        "> <!-- pie: Alpha=1, Beta=3 -->",
        "",
        "<!-- colorbar: High=2, Low=2 -->",
        "<!-- pagebreak -->",
        "",
        "次ページ",
      ].join("\n");

      const buf = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" });
      const entries = readZipEntries(buf);
      const svgFiles = Array.from(entries.keys()).filter(
        (k) => k.startsWith("word/media/") && k.endsWith(".svg")
      );
      expect(svgFiles).toHaveLength(2);

      const docXml = entries.get("word/document.xml")!.toString("utf8");
      expect(docXml).toContain('w:type="page"');
      expect(docXml).toContain("次ページ");
    });
  });

  describe("adversarial QA (#223)", () => {
    it("[boundary] handles empty, zero, negative, extreme large values, and Japanese + XML special chars in charts", async () => {
      // 0 items / blank spec -> null
      expect(buildColorBarSvg("", jaTheme)).toBeNull();
      expect(buildColorBarSvg("   ", jaTheme)).toBeNull();
      expect(buildPieOrDonutSvg("pie", "", "空", jaTheme)).toBeNull();
      expect(buildPieOrDonutSvg("donut", "  ", "空", jaTheme)).toBeNull();

      // Negative values only -> null; mixed negative + positive -> ignores negative
      expect(buildColorBarSvg("NegA=-5, NegB=-10", jaTheme)).toBeNull();
      expect(buildPieOrDonutSvg("pie", "Neg=-1", "負数", jaTheme)).toBeNull();
      const mixedNeg = buildColorBarSvg("負数=-5, 有効=10", jaTheme);
      expect(mixedNeg).not.toBeNull();
      expect(mixedNeg!.svg).toContain("計 10");
      expect(mixedNeg!.svg).toContain("100%");
      expect(mixedNeg!.svg).not.toContain("負数");

      // Extreme large finite values must not overflow total to Infinity/0
      const hugeBar = buildColorBarSvg("極大=999999999999, 極小=1", jaTheme);
      expect(hugeBar).not.toBeNull();
      assertWellFormedXml(hugeBar!.svg, "hugeBar");
      expect(hugeBar!.svg).toContain("計 1000000000000");
      expect(hugeBar!.svg).not.toContain("NaN");
      expect(hugeBar!.svg).not.toContain("Infinity");

      const overflowNearMax = buildColorBarSvg(`超大=${"9".repeat(306)}`, jaTheme);
      expect(overflowNearMax).not.toBeNull();
      assertWellFormedXml(overflowNearMax!.svg, "overflowNearMax");
      expect(overflowNearMax!.svg).toContain("100%");
      expect(overflowNearMax!.svg).not.toContain("計 0");
      expect(overflowNearMax!.svg).not.toContain("Infinity");

      // Sum overflowing Number.MAX_VALUE to Infinity must safely return null
      expect(buildColorBarSvg(`A=${"9".repeat(308)}, B=${"9".repeat(308)}`, jaTheme)).toBeNull();

      // Japanese + all 5 XML special chars (< > & " ') inside real .docx archive
      const md = [
        "---",
        "cover: false",
        "back_cover: false",
        "toc: false",
        "---",
        "",
        `<!-- colorbar: 日本語<&>"'=5, ゼロ=0 -->`,
        "",
        `<!-- pie(見出し<&>"'): 項目A<&>"'=3, 項目B=7 -->`,
        "",
        "<!-- donut(全ゼロ): X=0, Y=0 -->",
      ].join("\n");

      const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      const svgEntries = [...entries.entries()].filter(([k]) => k.startsWith("word/media/") && k.endsWith(".svg"));
      expect(svgEntries).toHaveLength(3);
      for (const [name, data] of svgEntries) {
        assertWellFormedXml(data.toString("utf8"), name);
      }
      const allSvg = svgEntries.map(([, d]) => d.toString("utf8")).join("\n");
      expect(allSvg).toContain("日本語&lt;&amp;&gt;&quot;&#39;");
      expect(allSvg).toContain("見出し&lt;&amp;&gt;&quot;&#39;");
      assertWellFormedXml(entries.get("word/document.xml")!.toString("utf8"), "word/document.xml");
    });

    it("[error] safely ignores broken chart definitions, non-numeric values, invalid hex colors, and unclosed comments", async () => {
      expect(parseChartDirectivesFromHtml("<!-- colorbar: Unclosed=10, StillUnclosed=20")).toEqual([]);

      const md = [
        "---",
        "cover: false",
        "back_cover: false",
        "toc: false",
        "---",
        "",
        "先行テキストは保持される。",
        "",
        "<!-- colorbar: A=abc, B=NaN, C=Infinity, =10, NoEquals -->",
        "",
        "<!-- pie(壊れた定義): X=not-a-number -->",
        "",
        "<!-- colorbar: Broken, InvalidHex=5 (#zzzzzz), Valid=5 -->",
        "",
        "<!-- colorbar: Unclosed=10, StillUnclosed=20",
      ].join("\n");

      const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      const svgEntries = [...entries.entries()].filter(([k]) => k.startsWith("word/media/") && k.endsWith(".svg"));
      // Only the 3rd directive has valid numeric segments (InvalidHex=5 + Valid=5)
      expect(svgEntries).toHaveLength(1);
      const svg = svgEntries[0][1].toString("utf8");
      assertWellFormedXml(svg, svgEntries[0][0]);
      expect(svg).toContain("InvalidHex");
      expect(svg).toContain("計 10");
      expect(svg).not.toContain("#zzzzzz");

      const docXml = entries.get("word/document.xml")!.toString("utf8");
      assertWellFormedXml(docXml, "word/document.xml");
      expect(docXml).toContain("先行テキストは保持される。");
    });

    it("[security] prevents raw <script> and XML attribute breakouts in chart SVGs and document.xml altText", async () => {
      const labelXss = `"><script>alert(1)</script><rect x="0`;
      const titleXss = `"><script>evil</script><rect x="0`;
      const imgPayload = `Label & '<img src=x onerror=1>'`;
      const md = [
        "---",
        "cover: false",
        "back_cover: false",
        "toc: false",
        "---",
        "",
        `<!-- colorbar: ${labelXss}=4, ${imgPayload}=6 -->`,
        "",
        `<!-- donut(${titleXss}): ${imgPayload}=10 -->`,
      ].join("\n");

      const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      const svgEntries = [...entries.entries()].filter(([k]) => k.startsWith("word/media/") && k.endsWith(".svg"));
      expect(svgEntries).toHaveLength(2);

      for (const [name, data] of svgEntries) {
        const svgStr = data.toString("utf8");
        const svgDoc = assertWellFormedXml(svgStr, name);
        expect(svgDoc.getElementsByTagName("script")).toHaveLength(0);
        expect(svgDoc.getElementsByTagName("img")).toHaveLength(0);
        expect(svgStr).not.toContain("<script>");
        expect(svgStr).not.toContain("<img ");
        expect(svgStr).toContain("&lt;script&gt;");
      }

      const docXml = entries.get("word/document.xml")!.toString("utf8");
      const docDom = assertWellFormedXml(docXml, "word/document.xml");
      expect(docDom.getElementsByTagName("script")).toHaveLength(0);
      expect(docXml).not.toContain("<script>");
      // wp:docPr altText attributes must also be strictly escaped
      expect(docXml).toContain("<wp:docPr");
      expect(docXml).toContain("&lt;script&gt;");
    });

    it("[repetition] embeds multiple distinct and duplicate charts with unique docPr/rId references and deduped rasterization", async () => {
      const md = [
        "---",
        "cover: false",
        "back_cover: false",
        "toc: false",
        "---",
        "",
        "<!-- colorbar: High=2, Low=8 -->",
        "<!-- colorbar: High=2, Low=8 -->",
        "<!-- colorbar: Critical=1, Medium=3 -->",
        "<!-- pie(P1): A=1, B=3 -->",
        "<!-- pie(P2): C=2, D=2 -->",
        "<!-- donut(D1): X=4, Y=6 -->",
        "<!-- donut(D2): M=5, N=5 -->",
      ].join("\n");

      const svgToPng = vi.fn(async () => CUSTOM_PNG_BYTES);
      const buf1 = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja", svgToPng });
      // 7 chart blocks, 6 unique SVGs -> rasterizer called 6 times
      expect(svgToPng).toHaveBeenCalledTimes(6);

      const entries = readZipEntries(buf1);
      const docXml = entries.get("word/document.xml")!.toString("utf8");
      const relsXml = entries.get("word/_rels/document.xml.rels")!.toString("utf8");
      const docDom = assertWellFormedXml(docXml, "word/document.xml");
      const relsDom = assertWellFormedXml(relsXml, "word/_rels/document.xml.rels");

      // All 7 drawings must have unique wp:docPr id values
      const docPrIds = Array.from(docDom.getElementsByTagName("wp:docPr")).map((el) => el.getAttribute("id"));
      expect(docPrIds).toHaveLength(7);
      expect(new Set(docPrIds).size).toBe(7);

      // Relationship IDs must be unique and every r:embed must resolve to an existing ZIP media entry
      const relMap = new Map<string, string>();
      for (const rel of Array.from(relsDom.getElementsByTagName("Relationship"))) {
        const id = rel.getAttribute("Id")!;
        const target = rel.getAttribute("Target")!;
        expect(relMap.has(id)).toBe(false);
        relMap.set(id, target);
      }
      const svgBlips = Array.from(docDom.getElementsByTagName("asvg:svgBlip"));
      expect(svgBlips).toHaveLength(7);
      for (const blip of svgBlips) {
        const rId = blip.getAttribute("r:embed");
        expect(rId && relMap.has(rId)).toBe(true);
        const mediaPath = `word/${relMap.get(rId!)}`;
        expect(entries.has(mediaPath)).toBe(true);
      }

      // Deterministic second run: identical document.xml and SVG payloads
      const buf2 = await exportMarkdownToDocxBuffer(md, {}, { locale: "ja", svgToPng: async () => CUSTOM_PNG_BYTES });
      const entries2 = readZipEntries(buf2);
      expect(entries2.get("word/document.xml")!.toString("utf8")).toBe(docXml);
      const svgs1 = [...entries.entries()].filter(([k]) => k.endsWith(".svg")).map(([k, v]) => [k, v.toString("utf8")]);
      const svgs2 = [...entries2.entries()].filter(([k]) => k.endsWith(".svg")).map(([k, v]) => [k, v.toString("utf8")]);
      expect(svgs2).toEqual(svgs1);
    });

    it("[invariant] guarantees strict XML well-formedness and referential integrity across all ZIP XML/SVG parts on a maximally stressed document", async () => {
      const md = [
        "---",
        'title: "統合 & <検証> \\"文書\\""',
        'author: "監査 <A&B>"',
        "cover: false",
        "back_cover: false",
        "toc: true",
        "toc_depth: 3",
        'confidential_mode: "strict"',
        'confidential_label: "社外秘 & <STRICT> \\"ONLY\\""',
        "---",
        "",
        '# 第1章 :Critical: 検証 & <テスト>',
        "",
        "<!-- cards -->",
        '- リスク <&> | 100% | "要対応" | critical',
        "<!-- /cards -->",
        "",
        '> [!WARNING] 注意 & <確認>',
        '> バッジ ::<TAG>&"X":: と数式 $x < y$ と不正数式 $\\badcmd{<&>}$ です。',
        "",
        '<!-- colorbar: 重大<&>=2, 注意"B"=3 -->',
        '<!-- pie(構成<&>"C"): 甲=4, 乙=6 -->',
      ].join("\n");

      const entries = readZipEntries(await exportMarkdownToDocxBuffer(md, {}, { locale: "ja" }));
      const xmlLikeKeys = [...entries.keys()].filter(
        (k) => k.endsWith(".xml") || k.endsWith(".rels") || k.endsWith(".svg")
      );
      expect(xmlLikeKeys.length).toBeGreaterThanOrEqual(8);

      for (const key of xmlLikeKeys) {
        assertWellFormedXml(entries.get(key)!.toString("utf8"), key);
      }

      // Every image relationship in document.xml.rels resolves to an existing ZIP entry
      const relsDom = assertWellFormedXml(
        entries.get("word/_rels/document.xml.rels")!.toString("utf8"),
        "word/_rels/document.xml.rels"
      );
      for (const rel of Array.from(relsDom.getElementsByTagName("Relationship"))) {
        const target = rel.getAttribute("Target") ?? "";
        if (target.startsWith("media/")) {
          expect(entries.has(`word/${target}`), `Missing media target: word/${target}`).toBe(true);
        }
      }
    });
  });
});
