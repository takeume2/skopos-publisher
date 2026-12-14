import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodeBase64ImageDataUri,
  extractBase64Images,
  findEmbeddedBase64Images,
  type Base64AssetReplacement,
} from "@/lib/extract-base64-images";
import type {
  ProcessedImageResult,
  processUploadedImageFile,
} from "@/lib/image-processing";

// Base64 payloads representing distinct byte sequences
const PNG_PAYLOAD_A = "iVBORw0KGgo="; // 8-byte PNG signature
const PNG_PAYLOAD_B = "SGVsbG8="; // "Hello"
const JPEG_PAYLOAD_A = "/9j/4AAQ"; // JPEG SOI + APP0 prefix
const SVG_PAYLOAD_A = "PHN2Zz48L3N2Zz4="; // "<svg></svg>"

const DATA_URI_PNG_A = `data:image/png;base64,${PNG_PAYLOAD_A}`;
const DATA_URI_PNG_B = `data:image/png;base64,${PNG_PAYLOAD_B}`;
const DATA_URI_JPEG_A = `data:image/jpeg;base64,${JPEG_PAYLOAD_A}`;
const DATA_URI_SVG_A = `data:image/svg+xml;base64,${SVG_PAYLOAD_A}`;

function createMockProcessImage(
  impl?: (
    file: File,
    purpose: Parameters<typeof processUploadedImageFile>[1],
    options?: Parameters<typeof processUploadedImageFile>[2]
  ) => Promise<ProcessedImageResult>
) {
  return vi.fn<typeof processUploadedImageFile>(
    impl ??
      (async (file) => ({
        dataUrl: `data:${file.type};base64,PROCESSED_${file.name}`,
        resized: false,
        originalBytes: file.size,
        finalBytes: file.size,
      }))
  );
}

function readFileBytes(file: File): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(Array.from(new Uint8Array(reader.result)));
      } else {
        reject(new Error("Expected ArrayBuffer from FileReader"));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsArrayBuffer(file);
  });
}

function applyReplacements(
  source: string,
  replacements: readonly Base64AssetReplacement[]
): string {
  const parts: string[] = [];
  let cursor = 0;
  for (const r of replacements) {
    parts.push(source.slice(cursor, r.from), r.insert);
    cursor = r.to;
  }
  parts.push(source.slice(cursor));
  return parts.join("");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("findEmbeddedBase64Images", () => {
  it("returns an empty array for empty input or markdown without base64 images", () => {
    expect(findEmbeddedBase64Images("")).toEqual([]);
    expect(findEmbeddedBase64Images("# Heading\n\nPlain text paragraph.")).toEqual([]);
    expect(
      findEmbeddedBase64Images(
        "![remote](https://example.com/a.png)\n![local](./img/b.jpg)\n![asset](asset:c.png)"
      )
    ).toEqual([]);
    expect(
      findEmbeddedBase64Images(
        "![svg-url](data:image/svg+xml,%3Csvg%3E%3C/svg%3E)\n![text](data:text/plain;base64,SGVsbG8=)"
      )
    ).toEqual([]);
  });

  it("extracts match metadata including exact urlStart/urlEnd offsets", () => {
    const md = `Intro ![Chart Alt](${DATA_URI_PNG_A}) outro`;
    const matches = findEmbeddedBase64Images(md);

    expect(matches).toEqual([
      {
        alt: "Chart Alt",
        dataUri: DATA_URI_PNG_A,
        urlStart: md.indexOf(DATA_URI_PNG_A),
        urlEnd: md.indexOf(DATA_URI_PNG_A) + DATA_URI_PNG_A.length,
      },
    ]);
    expect(md.slice(matches[0].urlStart, matches[0].urlEnd)).toBe(DATA_URI_PNG_A);
  });

  it("handles empty alt, escaped characters in alt, whitespace, angle brackets, and quoted titles", () => {
    const uri1 = DATA_URI_PNG_A;
    const uri2 = DATA_URI_PNG_B;
    const uri3 = DATA_URI_JPEG_A;
    const uri4 = `DATA:IMAGE/SVG+XML;charset=utf-8;BASE64,${SVG_PAYLOAD_A}`;
    const md = [
      `![](${uri1})`,
      `![a\\]b\\\\c](  <${uri2}> "Double \\"quoted\\" title"  )`,
      `![single-title](\t${uri3} 'Single \\'quoted\\' title'\t)`,
      `![upper](${uri4})`,
    ].join("\n");

    const matches = findEmbeddedBase64Images(md);

    expect(matches).toHaveLength(4);
    expect(matches[0]).toEqual({
      alt: "",
      dataUri: uri1,
      urlStart: md.indexOf(uri1),
      urlEnd: md.indexOf(uri1) + uri1.length,
    });
    expect(matches[1]).toEqual({
      alt: "a]b\\c",
      dataUri: uri2,
      urlStart: md.indexOf(uri2),
      urlEnd: md.indexOf(uri2) + uri2.length,
    });
    // Angle brackets remain outside [urlStart, urlEnd]
    expect(md[matches[1].urlStart - 1]).toBe("<");
    expect(md[matches[1].urlEnd]).toBe(">");

    expect(matches[2]).toEqual({
      alt: "single-title",
      dataUri: uri3,
      urlStart: md.indexOf(uri3),
      urlEnd: md.indexOf(uri3) + uri3.length,
    });
    expect(matches[3]).toEqual({
      alt: "upper",
      dataUri: uri4,
      urlStart: md.indexOf(uri4),
      urlEnd: md.indexOf(uri4) + uri4.length,
    });
  });

  it("finds multiple images on the same line and across lines while skipping incomplete image syntax", () => {
    const brokenPayloadUri = "data:image/png;base64,!!!not-valid-base64!!!";
    const md = [
      `![first](${DATA_URI_PNG_A}) and ![second](${DATA_URI_JPEG_A})`,
      `![not-an-image] ![third](${DATA_URI_PNG_B})`,
      `![unclosed](${DATA_URI_PNG_A}`,
      `![corrupted](${brokenPayloadUri})`,
    ].join("\n");

    const matches = findEmbeddedBase64Images(md);

    expect(matches.map((m) => ({ alt: m.alt, dataUri: m.dataUri }))).toEqual([
      { alt: "first", dataUri: DATA_URI_PNG_A },
      { alt: "second", dataUri: DATA_URI_JPEG_A },
      { alt: "third", dataUri: DATA_URI_PNG_B },
      { alt: "corrupted", dataUri: brokenPayloadUri },
    ]);
    for (const m of matches) {
      expect(md.slice(m.urlStart, m.urlEnd)).toBe(m.dataUri);
    }
  });

  it("ignores base64 images inside YAML frontmatter (--- and ... closings, LF and CRLF)", () => {
    const mdDash = [
      "---",
      `cover: "![fm](${DATA_URI_PNG_A})"`,
      "---",
      `![body](${DATA_URI_PNG_B})`,
    ].join("\n");

    const matchesDash = findEmbeddedBase64Images(mdDash);
    expect(matchesDash).toEqual([
      {
        alt: "body",
        dataUri: DATA_URI_PNG_B,
        urlStart: mdDash.indexOf(DATA_URI_PNG_B),
        urlEnd: mdDash.indexOf(DATA_URI_PNG_B) + DATA_URI_PNG_B.length,
      },
    ]);

    const mdDotsCrlf = [
      "---  ",
      `thumb: ![fm](${DATA_URI_PNG_A})`,
      "...",
      `![after](${DATA_URI_JPEG_A})`,
    ].join("\r\n");

    const matchesDots = findEmbeddedBase64Images(mdDotsCrlf);
    expect(matchesDots).toEqual([
      {
        alt: "after",
        dataUri: DATA_URI_JPEG_A,
        urlStart: mdDotsCrlf.indexOf(DATA_URI_JPEG_A),
        urlEnd: mdDotsCrlf.indexOf(DATA_URI_JPEG_A) + DATA_URI_JPEG_A.length,
      },
    ]);
  });

  it("ignores base64 images inside fenced code blocks (backticks, tildes, nested, indented, unclosed)", () => {
    const md = [
      "```markdown",
      `![in-backtick](${DATA_URI_PNG_A})`,
      "```",
      "   ~~~md `info`",
      `![in-tilde](${DATA_URI_PNG_A})`,
      "   ~~~",
      "````",
      "```",
      `![in-nested-fence](${DATA_URI_PNG_A})`,
      "````",
      `![visible](${DATA_URI_PNG_B})`,
      "```",
      `![in-unclosed-fence](${DATA_URI_JPEG_A})`,
    ].join("\n");

    const matches = findEmbeddedBase64Images(md);
    expect(matches).toEqual([
      {
        alt: "visible",
        dataUri: DATA_URI_PNG_B,
        urlStart: md.indexOf(DATA_URI_PNG_B),
        urlEnd: md.indexOf(DATA_URI_PNG_B) + DATA_URI_PNG_B.length,
      },
    ]);
  });

  it("does not treat backtick lines containing backticks in the info string as fenced code blocks", () => {
    const md = [
      "```lang`notfence",
      `![should-match](${DATA_URI_PNG_A})`,
    ].join("\n");

    const matches = findEmbeddedBase64Images(md);
    expect(matches).toHaveLength(1);
    expect(matches[0].alt).toBe("should-match");
    expect(matches[0].dataUri).toBe(DATA_URI_PNG_A);
  });

  it("ignores base64 images inside inline code spans and backslash-escaped syntax", () => {
    const md = [
      `Inline \`![single-tick](${DATA_URI_PNG_A})\` and \`\`![double-tick](${DATA_URI_PNG_A})\`\``,
      `Unclosed \`tick then ![after-unclosed](${DATA_URI_PNG_B})`,
      `\\![escaped](${DATA_URI_PNG_A})`,
      `\\\\![after-escaped-backslash](${DATA_URI_JPEG_A})`,
    ].join("\n");

    const matches = findEmbeddedBase64Images(md);
    expect(matches.map((m) => ({ alt: m.alt, dataUri: m.dataUri }))).toEqual([
      { alt: "after-unclosed", dataUri: DATA_URI_PNG_B },
      { alt: "after-escaped-backslash", dataUri: DATA_URI_JPEG_A },
    ]);
  });
});

describe("decodeBase64ImageDataUri", () => {
  it("decodes all supported image MIME types to their expected extensions and raw bytes", () => {
    const cases: ReadonlyArray<{ mime: string; expectedMime: string; ext: string }> = [
      { mime: "image/png", expectedMime: "image/png", ext: "png" },
      { mime: "image/jpeg", expectedMime: "image/jpeg", ext: "jpg" },
      { mime: "image/jpg", expectedMime: "image/jpg", ext: "jpg" },
      { mime: "image/gif", expectedMime: "image/gif", ext: "gif" },
      { mime: "image/webp", expectedMime: "image/webp", ext: "webp" },
      { mime: "image/svg+xml", expectedMime: "image/svg+xml", ext: "svg" },
      { mime: "image/bmp", expectedMime: "image/bmp", ext: "bmp" },
      { mime: "image/avif", expectedMime: "image/avif", ext: "avif" },
      { mime: "image/x-icon", expectedMime: "image/x-icon", ext: "ico" },
      { mime: "image/vnd.microsoft.icon", expectedMime: "image/vnd.microsoft.icon", ext: "ico" },
    ];

    for (const c of cases) {
      const result = decodeBase64ImageDataUri(`data:${c.mime};base64,SGVsbG8=`);
      expect(result).not.toBeNull();
      expect(result?.mimeType).toBe(c.expectedMime);
      expect(result?.ext).toBe(c.ext);
      expect(result?.bytes).toBeInstanceOf(Uint8Array);
      expect(result?.bytes.buffer).toBeInstanceOf(ArrayBuffer);
      expect(Array.from(result?.bytes ?? [])).toEqual([72, 101, 108, 108, 111]);
    }
  });

  it("handles uppercase prefixes, optional parameters, outer/inner whitespace, URL-safe base64, and missing padding", () => {
    // Uppercase + MIME parameters + outer & inner whitespace
    const withParams = decodeBase64ImageDataUri(
      "  DATA:IMAGE/SVG+XML;charset=utf-8;name=icon.svg;BASE64, PHN2\nZz48\r\nL3N2\tZz4=  "
    );
    expect(withParams).not.toBeNull();
    expect(withParams?.mimeType).toBe("image/svg+xml");
    expect(withParams?.ext).toBe("svg");
    expect(new TextDecoder().decode(withParams?.bytes)).toBe("<svg></svg>");

    // URL-safe base64 ('-' -> '+', '_' -> '/') produces identical bytes to standard base64
    const standard = decodeBase64ImageDataUri("data:image/png;base64,+/+/");
    const urlSafe = decodeBase64ImageDataUri("data:image/png;base64,-_-_");
    expect(standard).not.toBeNull();
    expect(urlSafe).not.toBeNull();
    expect(Array.from(urlSafe?.bytes ?? [])).toEqual(Array.from(standard?.bytes ?? []));
    expect(Array.from(urlSafe?.bytes ?? [])).toEqual([251, 255, 191]);

    // Unpadded base64: mod 4 === 2 ("YQ" -> "a") and mod 4 === 3 ("SGk" -> "Hi")
    const mod2 = decodeBase64ImageDataUri("data:image/png;base64,YQ");
    expect(Array.from(mod2?.bytes ?? [])).toEqual([97]);

    const mod3 = decodeBase64ImageDataUri("data:image/png;base64,SGk");
    expect(Array.from(mod3?.bytes ?? [])).toEqual([72, 105]);
  });

  it("falls back to Buffer decoding when global atob is unavailable", () => {
    vi.stubGlobal("atob", undefined);

    const decoded = decodeBase64ImageDataUri(DATA_URI_PNG_B);
    expect(decoded).not.toBeNull();
    expect(decoded?.mimeType).toBe("image/png");
    expect(decoded?.ext).toBe("png");
    expect(decoded?.bytes.buffer).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(decoded?.bytes ?? [])).toEqual([72, 101, 108, 108, 111]);
  });

  it("returns null for empty, unsupported, non-base64, or malformed data URIs", () => {
    const invalidInputs = [
      "",
      "   ",
      "https://example.com/image.png",
      "asset:image.png",
      "data:text/plain;base64,SGVsbG8=",
      "data:application/pdf;base64,SGVsbG8=",
      "data:image/tiff;base64,SGVsbG8=",
      "data:image/heic;base64,SGVsbG8=",
      "data:image/png,SGVsbG8=",
      "data:image/svg+xml,%3Csvg%3E%3C/svg%3E",
      "data:image/png;base64,",
      "data:image/png;base64,   \n\t  ",
      "data:image/png;base64,A", // length % 4 === 1
      "data:image/png;base64,AAAAA", // length % 4 === 1
      "data:image/png;base64,SGVs!G8=", // invalid character
      "data:image/png;base64,@@@@", // invalid characters
      "data:image/png;base64,SG=VsbG8", // padding in middle
      "data:image/png;base64,A===", // too many padding chars
      "data:image/png;base64,==", // padding only
    ];

    for (const input of invalidInputs) {
      expect(decodeBase64ImageDataUri(input), `expected null for: ${JSON.stringify(input)}`).toBeNull();
    }
  });
});

describe("extractBase64Images", () => {
  it("returns unchanged markdown and zero counts without calling processImage when no base64 images exist", async () => {
    const processImage = createMockProcessImage();

    for (const md of [
      "",
      "# Title\n\nNo images here.",
      "![url](https://example.com/pic.png)\n![asset](asset:logo.png)",
      `\`\`\`md\n![code](${DATA_URI_PNG_A})\n\`\`\``,
      `---\ncover: "![fm](${DATA_URI_PNG_A})"\n---\nBody text`,
    ]) {
      const result = await extractBase64Images(md, { processImage });
      expect(result).toEqual({
        nextMarkdown: md,
        replacements: [],
        newAssets: {},
        replacedCount: 0,
        registeredAssetCount: 0,
        deduplicatedCount: 0,
        errors: [],
      });
    }
    expect(processImage).not.toHaveBeenCalled();
  });

  it("extracts a single image, passes accurate File metadata to processImage, and preserves surrounding syntax", async () => {
    let capturedFile: File | null = null;
    let capturedBytes: number[] = [];
    const processImage = createMockProcessImage(async (file) => {
      capturedFile = file;
      capturedBytes = await readFileBytes(file);
      return {
        dataUrl: "data:image/png;base64,OPTIMIZED",
        resized: false,
        originalBytes: file.size,
        finalBytes: 9,
      };
    });

    const md = `Before ![Sales Chart](<${DATA_URI_PNG_B}> "Q1 Report") after`;
    const result = await extractBase64Images(md, {
      locale: "en",
      processImage,
    });

    expect(processImage).toHaveBeenCalledTimes(1);
    expect(processImage.mock.calls[0][1]).toBe("inline");
    expect(processImage.mock.calls[0][2]).toEqual({ locale: "en" });
    expect(capturedFile).toBeInstanceOf(File);
    expect(capturedFile!.name).toBe("Sales-Chart.png");
    expect(capturedFile!.type).toBe("image/png");
    expect(capturedFile!.size).toBe(5);
    expect(capturedBytes).toEqual([72, 101, 108, 108, 111]);

    expect(result).toEqual({
      nextMarkdown: 'Before ![Sales Chart](<asset:Sales-Chart.png> "Q1 Report") after',
      replacements: [
        {
          from: md.indexOf(DATA_URI_PNG_B),
          to: md.indexOf(DATA_URI_PNG_B) + DATA_URI_PNG_B.length,
          insert: "asset:Sales-Chart.png",
        },
      ],
      newAssets: {
        "asset:Sales-Chart.png": "data:image/png;base64,OPTIMIZED",
      },
      replacedCount: 1,
      registeredAssetCount: 1,
      deduplicatedCount: 0,
      errors: [],
    });
    expect(applyReplacements(md, result.replacements)).toBe(result.nextMarkdown);
  });

  it("extracts multiple distinct images in order across different MIME types", async () => {
    const processImage = createMockProcessImage();
    const md = [
      `![first](${DATA_URI_PNG_A})`,
      `![second](${DATA_URI_JPEG_A})`,
      `![third](${DATA_URI_SVG_A})`,
    ].join("\n\n");

    const result = await extractBase64Images(md, { processImage });

    expect(processImage).toHaveBeenCalledTimes(3);
    expect(result.nextMarkdown).toBe(
      [
        "![first](asset:first.png)",
        "![second](asset:second.jpg)",
        "![third](asset:third.svg)",
      ].join("\n\n")
    );
    expect(result.newAssets).toEqual({
      "asset:first.png": "data:image/png;base64,PROCESSED_first.png",
      "asset:second.jpg": "data:image/jpeg;base64,PROCESSED_second.jpg",
      "asset:third.svg": "data:image/svg+xml;base64,PROCESSED_third.svg",
    });
    expect(result.replacedCount).toBe(3);
    expect(result.registeredAssetCount).toBe(3);
    expect(result.deduplicatedCount).toBe(0);
    expect(result.errors).toEqual([]);
    expect(applyReplacements(md, result.replacements)).toBe(result.nextMarkdown);
  });

  it("sanitizes alt stems, strips image extensions, truncates to 40 chars, and prefixes reserved shared stems", async () => {
    const processImage = createMockProcessImage();
    const longAlt = `${"a".repeat(39)}-tail-that-should-be-trimmed`;
    const payloads = [
      "AQ==",
      "Ag==",
      "Aw==",
      "BA==",
      "BQ==",
      "Bg==",
      "Bw==",
      "CA==",
      "CQ==",
    ];
    const md = [
      `![diagram.JPEG](data:image/png;base64,${payloads[0]})`,
      `![  --Hero__Banner!!  ](data:image/png;base64,${payloads[1]})`,
      `![${longAlt}](data:image/png;base64,${payloads[2]})`,
      `![logo_1](data:image/png;base64,${payloads[3]})`,
      `![cover_bg_1](data:image/png;base64,${payloads[4]})`,
      `![back_cover_bg_1](data:image/png;base64,${payloads[5]})`,
      `![backcover_bg_1](data:image/png;base64,${payloads[6]})`,
      `![SHARED_footer](data:image/png;base64,${payloads[7]})`,
      `![LOGO_1.png](data:image/png;base64,${payloads[8]})`,
    ].join("\n");

    const result = await extractBase64Images(md, { processImage });

    expect(Object.keys(result.newAssets)).toEqual([
      "asset:diagram.png",
      "asset:Hero__Banner.png",
      `asset:${"a".repeat(39)}.png`,
      "asset:img_logo_1.png",
      "asset:img_cover_bg_1.png",
      "asset:img_back_cover_bg_1.png",
      "asset:img_backcover_bg_1.png",
      "asset:img_SHARED_footer.png",
      "asset:img_LOGO_1.png",
    ]);
    expect(result.errors).toEqual([]);
  });

  it("generates sequential fallback keys for empty or non-ASCII alts and avoids existingAssets collisions", async () => {
    const processImage = createMockProcessImage();
    const md = [
      `![](data:image/png;base64,AQ==)`,
      `![   ](data:image/png;base64,Ag==)`,
      `![図表](data:image/jpeg;base64,Aw==)`,
      `![chart](data:image/png;base64,BA==)`,
      `![chart](data:image/png;base64,BQ==)`,
    ].join("\n");

    const result = await extractBase64Images(md, {
      existingAssets: {
        "asset:image_1.png": "data:image/png;base64,EXISTING_1",
        "asset:chart.png": "data:image/png;base64,EXISTING_CHART",
        "asset:chart_2.png": "data:image/png;base64,EXISTING_CHART_2",
      },
      processImage,
    });

    expect(Object.keys(result.newAssets)).toEqual([
      "asset:image_2.png",
      "asset:image_3.png",
      "asset:image_4.jpg",
      "asset:chart_3.png",
      "asset:chart_4.png",
    ]);
    expect(result.replacedCount).toBe(5);
    expect(result.registeredAssetCount).toBe(5);
    expect(result.deduplicatedCount).toBe(0);
  });

  it("deduplicates identical MIME + bytes even with different alt text or base64 encoding variants, but not across different MIME types", async () => {
    const processImage = createMockProcessImage();
    // Standard vs unpadded base64 of the exact same bytes ("Hello")
    const uriStd = "data:image/png;base64,SGVsbG8=";
    const uriUnpadded = "data:image/png;base64,SGVsbG8";
    const uriSameBytesJpeg = "data:image/jpeg;base64,SGVsbG8=";

    const md = [
      `![first-name](${uriStd})`,
      `![second-name](${uriUnpadded})`,
      `![jpeg-version](${uriSameBytesJpeg})`,
    ].join("\n");

    const result = await extractBase64Images(md, { processImage });

    expect(processImage).toHaveBeenCalledTimes(2);
    expect(result.nextMarkdown).toBe(
      [
        "![first-name](asset:first-name.png)",
        "![second-name](asset:first-name.png)",
        "![jpeg-version](asset:jpeg-version.jpg)",
      ].join("\n")
    );
    expect(Object.keys(result.newAssets)).toEqual([
      "asset:first-name.png",
      "asset:jpeg-version.jpg",
    ]);
    expect(result.replacedCount).toBe(3);
    expect(result.registeredAssetCount).toBe(2);
    expect(result.deduplicatedCount).toBe(1);
    expect(result.errors).toEqual([]);
  });

  it("deduplicates using the fallback hash when crypto.subtle.digest is unavailable or throws", async () => {
    const processImage = createMockProcessImage();
    vi.stubGlobal("crypto", {
      subtle: {
        digest: vi.fn().mockRejectedValue(new Error("subtle unavailable")),
      },
    });

    const md = [
      `![dup-1](${DATA_URI_PNG_A})`,
      `![dup-2](${DATA_URI_PNG_A})`,
      `![distinct](${DATA_URI_PNG_B})`,
    ].join("\n");

    const result = await extractBase64Images(md, { processImage });

    expect(processImage).toHaveBeenCalledTimes(2);
    expect(result.nextMarkdown).toBe(
      [
        "![dup-1](asset:dup-1.png)",
        "![dup-2](asset:dup-1.png)",
        "![distinct](asset:distinct.png)",
      ].join("\n")
    );
    expect(result.replacedCount).toBe(3);
    expect(result.registeredAssetCount).toBe(2);
    expect(result.deduplicatedCount).toBe(1);
    expect(result.errors).toEqual([]);
  });

  it("records localized errors for corrupted or unsupported data URIs while still extracting valid images", async () => {
    const processImage = createMockProcessImage();
    const brokenUri = "data:image/png;base64,!!!corrupt!!!";
    const unsupportedUri = "data:image/tiff;base64,SGVsbG8=";
    const md = [
      `![bad-img](${brokenUri})`,
      `![](${unsupportedUri})`,
      `![good-img](${DATA_URI_PNG_B})`,
    ].join("\n");

    // Default locale ("ja")
    const jaResult = await extractBase64Images(md, { processImage });
    expect(processImage).toHaveBeenCalledTimes(1);
    expect(jaResult.nextMarkdown).toBe(
      [
        `![bad-img](${brokenUri})`,
        `![](${unsupportedUri})`,
        "![good-img](asset:good-img.png)",
      ].join("\n")
    );
    expect(jaResult.replacedCount).toBe(1);
    expect(jaResult.registeredAssetCount).toBe(1);
    expect(jaResult.deduplicatedCount).toBe(0);
    expect(jaResult.errors).toEqual([
      "「bad-img」の読み込みに失敗しました。",
      "「base64」の読み込みに失敗しました。",
    ]);

    // English locale ("en")
    const enResult = await extractBase64Images(md, {
      locale: "en",
      processImage: createMockProcessImage(),
    });
    expect(enResult.errors).toEqual([
      'Failed to read "bad-img".',
      'Failed to read "base64".',
    ]);
  });

  it("handles processImage failures (Error and non-Error), releases failed asset keys, and keeps valid images", async () => {
    let callIndex = 0;
    const processImage = createMockProcessImage(async (file) => {
      callIndex += 1;
      if (callIndex === 1) {
        throw new Error("Image exceeds limit");
      }
      if (callIndex === 2) {
        throw "non-error-failure";
      }
      return {
        dataUrl: `data:${file.type};base64,OK_${file.name}`,
        resized: false,
        originalBytes: file.size,
        finalBytes: file.size,
      };
    });

    const md = [
      `![photo](${DATA_URI_PNG_A})`,
      `![other](${DATA_URI_JPEG_A})`,
      `![photo](${DATA_URI_PNG_B})`,
    ].join("\n");

    const result = await extractBase64Images(md, {
      locale: "en",
      processImage,
    });

    // First "photo" failed and released "asset:photo.png", so the third image claims "asset:photo.png"
    expect(result.nextMarkdown).toBe(
      [
        `![photo](${DATA_URI_PNG_A})`,
        `![other](${DATA_URI_JPEG_A})`,
        "![photo](asset:photo.png)",
      ].join("\n")
    );
    expect(result.newAssets).toEqual({
      "asset:photo.png": "data:image/png;base64,OK_photo.png",
    });
    expect(result.replacedCount).toBe(1);
    expect(result.registeredAssetCount).toBe(1);
    expect(result.deduplicatedCount).toBe(0);
    expect(result.errors).toEqual([
      "Image exceeds limit",
      'Failed to read "other.jpg".',
    ]);
  });

  it("works when options parameter is omitted (defaults to ja locale)", async () => {
    const brokenUri = "data:image/png;base64,A";
    const md = `![sample](${brokenUri})`;

    const result = await extractBase64Images(md);

    expect(result).toEqual({
      nextMarkdown: md,
      replacements: [],
      newAssets: {},
      replacedCount: 0,
      registeredAssetCount: 0,
      deduplicatedCount: 0,
      errors: ["「sample」の読み込みに失敗しました。"],
    });
  });
});
