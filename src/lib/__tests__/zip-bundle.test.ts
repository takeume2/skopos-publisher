import { describe, it, expect } from "vitest";
import { deflateRawSync } from "node:zlib";
import {
  DEFAULT_ZIP_LIMITS,
  createZipBlob,
  createZipBytes,
  readZipEntries,
} from "../zip-bundle";

interface CustomZipEntry {
  path: string;
  rawData: Uint8Array;
  uncompressedData?: Uint8Array;
  method?: number;
  cdFlags?: number;
  localFlags?: number;
  extAttr?: number;
  claimedUncompressedSize?: number;
  crcOverride?: number;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function testCrc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = (CRC_TABLE[(c ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildCustomZip(entries: CustomZipEntry[], comment = ""): Uint8Array {
  const commentBytes = enc.encode(comment);
  const items = entries.map((e) => {
    const nameBytes = enc.encode(e.path);
    const plain = e.uncompressedData ?? e.rawData;
    return {
      nameBytes,
      rawData: e.rawData,
      method: e.method ?? 0,
      cdFlags: e.cdFlags ?? 0x0800,
      localFlags: e.localFlags ?? e.cdFlags ?? 0x0800,
      extAttr: e.extAttr ?? ((0o100644 << 16) >>> 0),
      crc: e.crcOverride ?? testCrc32(plain),
      claimedSize: e.claimedUncompressedSize ?? plain.byteLength,
      offset: 0,
    };
  });

  let localTotal = 0;
  let centralTotal = 0;
  for (const item of items) {
    item.offset = localTotal;
    localTotal += 30 + item.nameBytes.length + item.rawData.byteLength;
    centralTotal += 46 + item.nameBytes.length;
  }

  const out = new Uint8Array(localTotal + centralTotal + 22 + commentBytes.length);
  const view = new DataView(out.buffer);
  let pos = 0;

  for (const item of items) {
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, item.localFlags, true);
    view.setUint16(pos + 8, item.method, true);
    view.setUint32(pos + 14, item.crc, true);
    view.setUint32(pos + 18, item.rawData.byteLength, true);
    view.setUint32(pos + 22, item.claimedSize, true);
    view.setUint16(pos + 26, item.nameBytes.length, true);
    out.set(item.nameBytes, pos + 30);
    pos += 30 + item.nameBytes.length;
    out.set(item.rawData, pos);
    pos += item.rawData.byteLength;
  }

  const cdOffset = pos;
  for (const item of items) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 0x0314, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, item.cdFlags, true);
    view.setUint16(pos + 10, item.method, true);
    view.setUint32(pos + 16, item.crc, true);
    view.setUint32(pos + 20, item.rawData.byteLength, true);
    view.setUint32(pos + 24, item.claimedSize, true);
    view.setUint16(pos + 28, item.nameBytes.length, true);
    view.setUint32(pos + 38, item.extAttr, true);
    view.setUint32(pos + 42, item.offset, true);
    out.set(item.nameBytes, pos + 46);
    pos += 46 + item.nameBytes.length;
  }

  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 8, items.length, true);
  view.setUint16(pos + 10, items.length, true);
  view.setUint32(pos + 12, centralTotal, true);
  view.setUint32(pos + 16, cdOffset, true);
  view.setUint16(pos + 20, commentBytes.length, true);
  out.set(commentBytes, pos + 22);
  return out;
}

describe("zip-bundle", () => {
  it("round-trips Japanese filenames, Markdown, and binary images byte-for-byte", async () => {
    const markdown = enc.encode("---\ntitle: 日本語ドキュメント\n---\n\n![図](images/図表_01.png)\n");
    const pngBytes = new Uint8Array(256);
    for (let i = 0; i < 256; i++) pngBytes[i] = i;

    const zipBytes = createZipBytes([
      { path: "ドキュメント.md", data: markdown, mtime: new Date(2025, 4, 10, 12, 30, 0) },
      { path: "images/図表_01.png", data: pngBytes },
      { path: "empty.txt", data: new Uint8Array(0) },
    ]);

    const blob = createZipBlob([{ path: "ドキュメント.md", data: markdown }]);
    expect(blob.type).toBe("application/zip");
    expect(blob.size).toBeGreaterThan(30);

    const result = await readZipEntries(zipBytes);
    expect(result.ok).toBe(true);
    expect(result.skipped).toEqual([]);
    expect(result.strippedRootFolder).toBeUndefined();
    expect(result.entries).toHaveLength(3);
    expect(result.entries[0]?.path).toBe("ドキュメント.md");
    expect(Array.from(result.entries[0]?.data ?? [])).toEqual(Array.from(markdown));
    expect(result.entries[1]?.path).toBe("images/図表_01.png");
    expect(Array.from(result.entries[1]?.data ?? [])).toEqual(Array.from(pngBytes));
    expect(result.entries[2]?.path).toBe("empty.txt");
    expect(result.entries[2]?.data.byteLength).toBe(0);
  });

  it("decompresses DEFLATE entries and handles trailing EOCD comments", async () => {
    const plain = enc.encode("Hello Skopos Publisher! ".repeat(200));
    const compressed = new Uint8Array(deflateRawSync(plain));
    const zip = buildCustomZip(
      [{ path: "guide.md", rawData: compressed, uncompressedData: plain, method: 8 }],
      "skopos bundle",
    );

    const result = await readZipEntries(zip);
    expect(result.ok).toBe(true);
    expect(result.entries).toHaveLength(1);
    expect(dec.decode(result.entries[0]?.data)).toBe(dec.decode(plain));
  });

  it("strips a single top-level wrapper folder and skips OS junk files", async () => {
    const md = enc.encode("# Title");
    const img = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const zip = buildCustomZip([
      { path: "my-bundle/", rawData: new Uint8Array(0), extAttr: (0o040755 << 16) >>> 0 },
      { path: "my-bundle/index.md", rawData: md },
      { path: "my-bundle/images/pic.png", rawData: img },
      { path: "my-bundle/.DS_Store", rawData: enc.encode("junk") },
      { path: "my-bundle/images/Thumbs.db", rawData: enc.encode("junk") },
      { path: "__MACOSX/", rawData: new Uint8Array(0), extAttr: (0o040755 << 16) >>> 0 },
      { path: "__MACOSX/my-bundle/._index.md", rawData: enc.encode("junk") },
    ]);

    const result = await readZipEntries(zip);
    expect(result.ok).toBe(true);
    expect(result.strippedRootFolder).toBe("my-bundle");
    expect(result.entries.map((e) => e.path)).toEqual(["index.md", "images/pic.png"]);
    expect(result.skipped).toEqual([
      { path: "my-bundle/.DS_Store", reason: "os_junk" },
      { path: "my-bundle/images/Thumbs.db", reason: "os_junk" },
      { path: "__MACOSX/", reason: "os_junk" },
      { path: "__MACOSX/my-bundle/._index.md", reason: "os_junk" },
    ]);
  });

  it("strips only one wrapper folder level and keeps paths when multiple roots exist", async () => {
    const nested = createZipBytes([
      { path: "outer/inner/doc.md", data: enc.encode("nested") },
      { path: "outer/inner/a.png", data: new Uint8Array([1, 2]) },
    ]);
    const nestedRes = await readZipEntries(nested);
    expect(nestedRes.ok).toBe(true);
    expect(nestedRes.strippedRootFolder).toBe("outer");
    expect(nestedRes.entries.map((e) => e.path)).toEqual(["inner/doc.md", "inner/a.png"]);

    const multiRoot = createZipBytes([
      { path: "dirA/a.md", data: enc.encode("a") },
      { path: "dirB/b.md", data: enc.encode("b") },
    ]);
    const multiRes = await readZipEntries(multiRoot);
    expect(multiRes.ok).toBe(true);
    expect(multiRes.strippedRootFolder).toBeUndefined();
    expect(multiRes.entries.map((e) => e.path)).toEqual(["dirA/a.md", "dirB/b.md"]);
  });

  it("skips Zip Slip paths, symlinks, and unsupported compression methods", async () => {
    const zip = buildCustomZip([
      { path: "../evil.png", rawData: enc.encode("bad") },
      { path: "sub/../../escape.md", rawData: enc.encode("bad") },
      { path: "/etc/passwd", rawData: enc.encode("bad") },
      { path: "C:\\a.png", rawData: enc.encode("bad") },
      { path: "C:/drive.md", rawData: enc.encode("bad") },
      { path: "bundle/C:/evil.md", rawData: enc.encode("bad") },
      { path: "bundle/C:evil.md", rawData: enc.encode("bad") },
      { path: "nul\0byte.md", rawData: enc.encode("bad") },
      { path: "link.md", rawData: enc.encode("/etc/hosts"), extAttr: (0o120777 << 16) >>> 0 },
      { path: "bzip.md", rawData: enc.encode("bz"), method: 12 },
      { path: "safe.md", rawData: enc.encode("ok") },
    ]);

    const result = await readZipEntries(zip);
    expect(result.ok).toBe(true);
    expect(result.entries.map((e) => e.path)).toEqual(["safe.md"]);
    expect(result.skipped).toEqual([
      { path: "../evil.png", reason: "unsafe_path" },
      { path: "sub/../../escape.md", reason: "unsafe_path" },
      { path: "/etc/passwd", reason: "unsafe_path" },
      { path: "C:\\a.png", reason: "unsafe_path" },
      { path: "C:/drive.md", reason: "unsafe_path" },
      { path: "bundle/C:/evil.md", reason: "unsafe_path" },
      { path: "bundle/C:evil.md", reason: "unsafe_path" },
      { path: "nul\0byte.md", reason: "unsafe_path" },
      { path: "link.md", reason: "symlink" },
      { path: "bzip.md", reason: "unsupported_compression" },
    ]);
  });

  it("blocks drive-letter and leading-slash Zip Slip bypasses through single-root folder stripping", async () => {
    const driveBypass = buildCustomZip([
      { path: "bundle/C:/evil.md", rawData: enc.encode("bad") },
      { path: "bundle/C:evil.md", rawData: enc.encode("bad") },
      { path: "bundle/sub/d:escape.png", rawData: enc.encode("bad") },
      { path: "bundle/safe.md", rawData: enc.encode("ok") },
    ]);
    const driveRes = await readZipEntries(driveBypass);
    expect(driveRes.ok).toBe(true);
    expect(driveRes.strippedRootFolder).toBe("bundle");
    expect(driveRes.entries.map((e) => e.path)).toEqual(["safe.md"]);
    expect(driveRes.skipped).toEqual([
      { path: "bundle/C:/evil.md", reason: "unsafe_path" },
      { path: "bundle/C:evil.md", reason: "unsafe_path" },
      { path: "bundle/sub/d:escape.png", reason: "unsafe_path" },
    ]);

    const onlyDriveBypass = buildCustomZip([
      { path: "bundle/C:/evil.md", rawData: enc.encode("bad") },
      { path: "bundle/C:evil.md", rawData: enc.encode("bad") },
    ]);
    const onlyRes = await readZipEntries(onlyDriveBypass);
    expect(onlyRes.ok).toBe(true);
    expect(onlyRes.strippedRootFolder).toBeUndefined();
    expect(onlyRes.entries).toEqual([]);
    expect(onlyRes.skipped).toEqual([
      { path: "bundle/C:/evil.md", reason: "unsafe_path" },
      { path: "bundle/C:evil.md", reason: "unsafe_path" },
    ]);

    const doubleSlash = buildCustomZip([
      { path: "bundle//evil.md", rawData: enc.encode("data") },
    ]);
    const doubleSlashRes = await readZipEntries(doubleSlash);
    expect(doubleSlashRes.ok).toBe(true);
    expect(doubleSlashRes.strippedRootFolder).toBeUndefined();
    expect(doubleSlashRes.entries.map((e) => e.path)).toEqual(["bundle//evil.md"]);
  });

  it("rejects encrypted entries in either central directory or local header", async () => {
    const cdEncrypted = buildCustomZip([
      { path: "secret.md", rawData: enc.encode("data"), cdFlags: 0x0801 },
    ]);
    const res1 = await readZipEntries(cdEncrypted);
    expect(res1.ok).toBe(false);
    expect(res1.error?.code).toBe("encrypted");

    const localEncrypted = buildCustomZip([
      { path: "secret2.md", rawData: enc.encode("data"), cdFlags: 0x0800, localFlags: 0x0801 },
    ]);
    const res2 = await readZipEntries(localEncrypted);
    expect(res2.ok).toBe(false);
    expect(res2.error?.code).toBe("encrypted");
  });

  it("rejects Zip Bombs with forged uncompressed size headers and enforces all limits", async () => {
    expect(DEFAULT_ZIP_LIMITS).toEqual({
      maxZipBytes: 50 * 1024 * 1024,
      maxEntries: 200,
      maxSingleFileBytes: 15 * 1024 * 1024,
      maxTotalUncompressedBytes: 100 * 1024 * 1024,
    });

    // Forged-size DEFLATE Zip Bomb: claims 10 bytes, actually expands to 512 KB
    const bombPlain = new Uint8Array(512 * 1024);
    const bombCompressed = new Uint8Array(deflateRawSync(bombPlain));
    expect(bombCompressed.byteLength).toBeLessThan(2048);
    const bombZip = buildCustomZip([
      {
        path: "bomb.md",
        rawData: bombCompressed,
        uncompressedData: bombPlain,
        method: 8,
        claimedUncompressedSize: 10,
      },
    ]);
    const bombRes = await readZipEntries(bombZip, { maxSingleFileBytes: 64 * 1024 });
    expect(bombRes.ok).toBe(false);
    expect(bombRes.error?.code).toBe("limit_exceeded");

    // Total uncompressed limit across multiple DEFLATE entries with forged sizes
    const partPlain = new Uint8Array(40 * 1024);
    const partCompressed = new Uint8Array(deflateRawSync(partPlain));
    const multiBomb = buildCustomZip([
      { path: "a.bin", rawData: partCompressed, uncompressedData: partPlain, method: 8, claimedUncompressedSize: 1 },
      { path: "b.bin", rawData: partCompressed, uncompressedData: partPlain, method: 8, claimedUncompressedSize: 1 },
    ]);
    const totalRes = await readZipEntries(multiBomb, {
      maxSingleFileBytes: 50 * 1024,
      maxTotalUncompressedBytes: 60 * 1024,
    });
    expect(totalRes.ok).toBe(false);
    expect(totalRes.error?.code).toBe("limit_exceeded");

    // Max ZIP input bytes
    const sample = createZipBytes([{ path: "a.md", data: enc.encode("hello") }]);
    const zipLimitRes = await readZipEntries(sample, { maxZipBytes: 10 });
    expect(zipLimitRes.ok).toBe(false);
    expect(zipLimitRes.error?.code).toBe("limit_exceeded");

    // Max entry count
    const many = createZipBytes([
      { path: "1.md", data: enc.encode("1") },
      { path: "2.md", data: enc.encode("2") },
      { path: "3.md", data: enc.encode("3") },
    ]);
    const entryLimitRes = await readZipEntries(many, { maxEntries: 2 });
    expect(entryLimitRes.ok).toBe(false);
    expect(entryLimitRes.error?.code).toBe("limit_exceeded");
  });

  it("rejects invalid ZIPs and CRC-corrupted entries", async () => {
    const invalidRes = await readZipEntries(enc.encode("not a zip file at all"));
    expect(invalidRes.ok).toBe(false);
    expect(invalidRes.error?.code).toBe("invalid_zip");

    const badCrcZip = buildCustomZip([
      { path: "doc.md", rawData: enc.encode("hello"), crcOverride: 0xdeadbeef },
    ]);
    const crcRes = await readZipEntries(badCrcZip);
    expect(crcRes.ok).toBe(false);
    expect(crcRes.error?.code).toBe("corrupted_data");

    const badDeflateZip = buildCustomZip([
      { path: "broken.md", rawData: new Uint8Array([0xff, 0xff, 0xff]), method: 8 },
    ]);
    const deflateRes = await readZipEntries(badDeflateZip);
    expect(deflateRes.ok).toBe(false);
    expect(deflateRes.error?.code).toBe("corrupted_data");
  });
});
