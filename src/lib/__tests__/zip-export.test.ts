import { describe, expect, it } from "vitest";
import { readZipEntries } from "../zip-bundle";
import { buildMarkdownZipPackage, createMarkdownZipBlob } from "../zip-export";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03]);
const JPG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>';

function toDataUrl(mime: string, bytes: Uint8Array): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

const PNG_DATA_URL = toDataUrl("image/png", PNG_BYTES);
const JPG_DATA_URL = toDataUrl("image/jpeg", JPG_BYTES);
const WEBP_DATA_URL = toDataUrl("image/webp", WEBP_BYTES);
const SVG_DATA_URL = toDataUrl("image/svg+xml", new TextEncoder().encode(SVG_TEXT));

describe("buildMarkdownZipPackage", () => {
  it("rewrites frontmatter (logo, cover_image, back_cover_image) and body asset:/rel:/relative refs and packs binary entries in ZIP", async () => {
    const markdown = [
      "---",
      "title: Security Report",
      "logo: asset:shared_logo_1",
      'cover_image: "rel:covers/hero.jpg"',
      "back_cover_image: 'images/back.webp'",
      "---",
      "",
      "# Overview",
      "",
      "![Diagram](asset:img_1001 \"System Diagram\")",
      "![Chart](rel:chapters/01/chart.png)",
      "![Photo](./media/sub/photo.jpg)",
      '<img src="asset:shared_logo_1" alt="Inline Logo" width="120" />',
      "",
      "[ref-img]: rel:chapters/02/diagram.svg",
    ].join("\n");

    const assets: Record<string, string> = {
      "asset:shared_logo_1": SVG_DATA_URL,
      "rel:covers/hero.jpg": JPG_DATA_URL,
      "rel:images/back.webp": WEBP_DATA_URL,
      "asset:img_1001": PNG_DATA_URL,
      "rel:chapters/01/chart.png": PNG_DATA_URL,
      "rel:media/sub/photo.jpg": JPG_DATA_URL,
      "rel:chapters/02/diagram.svg": SVG_DATA_URL,
      "asset:unused_img": PNG_DATA_URL,
    };

    const pkg = buildMarkdownZipPackage(markdown, assets, {
      basename: "2026-12-24_Security_Report",
      mtime: new Date(2026, 11, 24, 10, 0, 0),
    });

    expect(pkg.markdownPath).toBe("2026-12-24_Security_Report.md");
    expect(pkg.markdown).toContain("logo: images/shared_logo_1.svg");
    expect(pkg.markdown).toContain('cover_image: "images/hero.jpg"');
    expect(pkg.markdown).toContain("back_cover_image: 'images/back.webp'");
    expect(pkg.markdown).toContain('![Diagram](images/img_1001.png "System Diagram")');
    expect(pkg.markdown).toContain("![Chart](images/chart.png)");
    expect(pkg.markdown).toContain("![Photo](images/photo.jpg)");
    expect(pkg.markdown).toContain('<img src="images/shared_logo_1.svg" alt="Inline Logo" width="120" />');
    expect(pkg.markdown).toContain("[ref-img]: images/diagram.svg");
    // Unused asset must not be included, and repeated asset:shared_logo_1 must be deduplicated
    expect(pkg.images.map((img) => img.zipPath)).toEqual([
      "images/shared_logo_1.svg",
      "images/hero.jpg",
      "images/back.webp",
      "images/img_1001.png",
      "images/chart.png",
      "images/photo.jpg",
      "images/diagram.svg",
    ]);

    const parsed = await readZipEntries(pkg.zipBytes);
    expect(parsed.ok).toBe(true);
    expect(parsed.strippedRootFolder).toBeUndefined();
    const byPath = new Map(parsed.entries.map((e) => [e.path, e.data]));
    expect(Array.from(byPath.keys())).toEqual([
      "2026-12-24_Security_Report.md",
      "images/shared_logo_1.svg",
      "images/hero.jpg",
      "images/back.webp",
      "images/img_1001.png",
      "images/chart.png",
      "images/photo.jpg",
      "images/diagram.svg",
    ]);
    expect(new TextDecoder().decode(byPath.get("2026-12-24_Security_Report.md"))).toBe(pkg.markdown);
    expect(byPath.get("images/img_1001.png")).toEqual(PNG_BYTES);
    expect(byPath.get("images/hero.jpg")).toEqual(JPG_BYTES);
    expect(byPath.get("images/back.webp")).toEqual(WEBP_BYTES);
    expect(new TextDecoder().decode(byPath.get("images/shared_logo_1.svg"))).toBe(SVG_TEXT);
  });

  it("avoids filename collisions with _2, _3 suffixes (including case-insensitive conflicts)", async () => {
    const img1 = new Uint8Array([1, 2, 3]);
    const img2 = new Uint8Array([4, 5, 6]);
    const img3 = new Uint8Array([7, 8, 9]);
    const markdown = [
      "![First](rel:ch1/fig.png)",
      "![Second](rel:ch2/fig.png)",
      "![Third](rel:ch3/Fig.png)",
      "![AgainFirst](./ch1/fig.png)",
    ].join("\n");

    const assets = {
      "rel:ch1/fig.png": toDataUrl("image/png", img1),
      "rel:ch2/fig.png": toDataUrl("image/png", img2),
      "rel:ch3/Fig.png": toDataUrl("image/png", img3),
    };

    const pkg = buildMarkdownZipPackage(markdown, assets, { basename: "collision" });
    expect(pkg.markdown).toBe([
      "![First](images/fig.png)",
      "![Second](images/fig_2.png)",
      "![Third](images/Fig_3.png)",
      "![AgainFirst](images/fig.png)",
    ].join("\n"));

    const parsed = await readZipEntries(pkg.zipBytes);
    expect(parsed.ok).toBe(true);
    const byPath = new Map(parsed.entries.map((e) => [e.path, e.data]));
    expect(byPath.get("images/fig.png")).toEqual(img1);
    expect(byPath.get("images/fig_2.png")).toEqual(img2);
    expect(byPath.get("images/Fig_3.png")).toEqual(img3);
  });

  it("sanitizes control characters, path separators, URL special characters, and unsafe basenames", async () => {
    const markdown = [
      "![Unsafe](rel:../dir/a\x00b\x1fc?x=1&y=2#frag.png)",
      "![Spaces](<./sub/my photo (1).png>)",
      "![Reserved](rel:win/CON.png)",
      "![Percent](rel:encoded/foo%2Fbar%3Fbaz.jpg)",
      "![VersionDot](asset:v1.2_arch)",
    ].join("\n");

    const assets = {
      "rel:../dir/a\x00b\x1fc?x=1&y=2#frag.png": PNG_DATA_URL,
      "rel:sub/my photo (1).png": PNG_DATA_URL,
      "rel:win/CON.png": PNG_DATA_URL,
      "rel:encoded/foo%2Fbar%3Fbaz.jpg": JPG_DATA_URL,
      "asset:v1.2_arch": PNG_DATA_URL,
    };

    const pkg = buildMarkdownZipPackage(markdown, assets, {
      basename: "../../evil/report\x00.md",
    });

    expect(pkg.markdownPath).toBe("report.md");
    expect(pkg.images.map((i) => i.zipPath)).toEqual([
      "images/abc_x_1_y_2_frag.png",
      "images/my_photo_1.png",
      "images/CON_.png",
      "images/bar_baz.jpg",
      "images/v1.2_arch.png",
    ]);
    for (const img of pkg.images) {
      expect(img.zipPath).not.toMatch(/[\u0000-\u001f?#%&=\s\\]|\.\./);
    }

    const parsed = await readZipEntries(pkg.zipBytes);
    expect(parsed.ok).toBe(true);
    expect(parsed.skipped).toEqual([]);
  });

  it("preserves external URLs, unresolved references, and code blocks unchanged", () => {
    const markdown = [
      "---",
      "title: asset:img_1",
      "logo: https://example.com/logo.png",
      "cover_image: asset:missing_cover",
      "---",
      "",
      "![HTTPS](https://example.com/pic.png)",
      "![HTTP](http://example.com/pic.jpg)",
      "![ProtoRel](//cdn.example.com/pic.webp)",
      "![DataUrl](data:image/png;base64,iVBORw0KGgo=)",
      "![MissingAsset](asset:not_found)",
      "![MissingRel](rel:missing/fig.png)",
      "![MissingPath](./does-not-exist.png)",
      "Inline code: `![InCode](asset:img_1)`",
      "",
      "```markdown",
      "![InFence](asset:img_1)",
      "```",
      "",
      "![Resolved](asset:img_1)",
    ].join("\n");

    const assets = { "asset:img_1": PNG_DATA_URL };
    const pkg = buildMarkdownZipPackage(markdown, assets, { basename: "keep-refs" });

    expect(pkg.markdown).toContain("title: asset:img_1");
    expect(pkg.markdown).toContain("logo: https://example.com/logo.png");
    expect(pkg.markdown).toContain("cover_image: asset:missing_cover");
    expect(pkg.markdown).toContain("![HTTPS](https://example.com/pic.png)");
    expect(pkg.markdown).toContain("![HTTP](http://example.com/pic.jpg)");
    expect(pkg.markdown).toContain("![ProtoRel](//cdn.example.com/pic.webp)");
    expect(pkg.markdown).toContain("![DataUrl](data:image/png;base64,iVBORw0KGgo=)");
    expect(pkg.markdown).toContain("![MissingAsset](asset:not_found)");
    expect(pkg.markdown).toContain("![MissingRel](rel:missing/fig.png)");
    expect(pkg.markdown).toContain("![MissingPath](./does-not-exist.png)");
    expect(pkg.markdown).toContain("Inline code: `![InCode](asset:img_1)`");
    expect(pkg.markdown).toContain("```markdown\n![InFence](asset:img_1)\n```");
    expect(pkg.markdown).toContain("![Resolved](images/img_1.png)");
    expect(pkg.images).toHaveLength(1);
  });

  it("does not mutate the source assets object and supports non-base64 SVG data URLs", async () => {
    const urlEncodedSvg = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(SVG_TEXT)}`;
    const assets: Record<string, string> = Object.freeze({
      "asset:vec_1": urlEncodedSvg,
      "rel:extra.png": PNG_DATA_URL,
    });
    const snapshot = { ...assets };
    const markdown = "![Vector](asset:vec_1)";

    const { blob, result } = createMarkdownZipBlob(markdown, assets, { basename: "   " });

    expect(assets).toEqual(snapshot);
    expect(result.markdownPath).toBe("document.md");
    expect(result.markdown).toBe("![Vector](images/vec_1.svg)");
    expect(blob.type).toBe("application/zip");
    expect(blob.size).toBe(result.zipBytes.byteLength);

    const parsed = await readZipEntries(result.zipBytes);
    expect(parsed.ok).toBe(true);
    const svgEntry = parsed.entries.find((e) => e.path === "images/vec_1.svg");
    expect(svgEntry).toBeDefined();
    expect(new TextDecoder().decode(svgEntry!.data)).toBe(SVG_TEXT);
  });

  it("sanitizes Windows drive-relative basenames and forbidden filename characters so ZIP round-trip accepts them", async () => {
    const cases: Array<[string, string]> = [
      ["C:report", "C_report.md"],
      ["C:report.md", "C_report.md"],
      ['a:b*c?d"e<f>g|h', "a_b_c_d_e_f_g_h.md"],
      [":*?\"<>|", "document.md"],
      ["CON.backup", "document.md"],
    ];

    for (const [basename, expectedPath] of cases) {
      const pkg = buildMarkdownZipPackage("# Title", {}, { basename });
      expect(pkg.markdownPath).toBe(expectedPath);
      expect(pkg.markdownPath).not.toMatch(/[:*?"<>|\\]/);

      const parsed = await readZipEntries(pkg.zipBytes);
      expect(parsed.ok).toBe(true);
      expect(parsed.skipped).toEqual([]);
      expect(parsed.entries.map((e) => e.path)).toEqual([expectedPath]);
    }
  });

  it("rewrites only the real src attribute in <img> tags even when preceded by data-src or quoted src text", async () => {
    const markdown = [
      '<img data-src="https://example.com/a.png" src="asset:photo">',
      '<img data-src="asset:ignored" src="asset:photo" alt="second">',
      `<img alt='preview src="asset:ignored"' data-src="https://example.com/a.png" SRC = 'asset:photo' />`,
      '<img ismap src=asset:photo alt="unquoted">',
    ].join("\n");

    const assets = {
      "asset:photo": PNG_DATA_URL,
      "asset:ignored": JPG_DATA_URL,
    };

    const pkg = buildMarkdownZipPackage(markdown, assets, { basename: "img-attrs" });

    expect(pkg.markdown).toBe([
      '<img data-src="https://example.com/a.png" src="images/photo.png">',
      '<img data-src="asset:ignored" src="images/photo.png" alt="second">',
      `<img alt='preview src="asset:ignored"' data-src="https://example.com/a.png" SRC = 'images/photo.png' />`,
      '<img ismap src=images/photo.png alt="unquoted">',
    ].join("\n"));
    expect(pkg.images.map((i) => i.assetKey)).toEqual(["asset:photo"]);

    const parsed = await readZipEntries(pkg.zipBytes);
    expect(parsed.ok).toBe(true);
    expect(parsed.entries.map((e) => e.path)).toEqual(["img-attrs.md", "images/photo.png"]);
  });
});
