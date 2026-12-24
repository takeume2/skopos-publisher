export interface ZipWriteEntry { path: string; data: Uint8Array; mtime?: Date; }
export interface ZipLimits {
  maxZipBytes: number;
  maxEntries: number;
  maxSingleFileBytes: number;
  maxTotalUncompressedBytes: number;
}
export const DEFAULT_ZIP_LIMITS: Readonly<ZipLimits> = {
  maxZipBytes: 50 * 1024 * 1024,
  maxEntries: 200,
  maxSingleFileBytes: 15 * 1024 * 1024,
  maxTotalUncompressedBytes: 100 * 1024 * 1024,
};
export interface ZipReadEntry { path: string; data: Uint8Array; }
export type ZipSkipReason = "unsafe_path" | "unsupported_compression" | "symlink" | "os_junk";
export interface ZipSkippedEntry { path: string; reason: ZipSkipReason; }
export type ZipErrorCode = "invalid_zip" | "encrypted" | "limit_exceeded" | "corrupted_data" | "unsupported_environment";
export interface ZipReadError { code: ZipErrorCode; message: string; entryPath?: string; }
export interface ZipReadResult {
  ok: boolean;
  entries: ZipReadEntry[];
  skipped: ZipSkippedEntry[];
  error?: ZipReadError;
  strippedRootFolder?: string;
}

const SIG_LOCAL = 0x04034b50, SIG_CENTRAL = 0x02014b50, SIG_EOCD = 0x06054b50;
const FLAG_ENCRYPTED = 0x0001, FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0, METHOD_DEFLATE = 8;
const POSIX_IFMT = 0o170000, POSIX_IFLNK = 0o120000, POSIX_IFDIR = 0o040000;
const POSIX_REG_644 = (0o100644 << 16) >>> 0;
const INFLATE_CHUNK_BYTES = 64 * 1024;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: false });
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = (CRC32_TABLE[(c ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time: ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f),
    date: (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f),
  };
}

function writeCommonHeader(view: DataView, base: number, dos: { time: number; date: number }, crc: number, size: number, nameLen: number): void {
  view.setUint16(base, 20, true);
  view.setUint16(base + 2, FLAG_UTF8, true);
  view.setUint16(base + 4, METHOD_STORE, true);
  view.setUint16(base + 6, dos.time, true);
  view.setUint16(base + 8, dos.date, true);
  view.setUint32(base + 10, crc, true);
  view.setUint32(base + 14, size, true);
  view.setUint32(base + 18, size, true);
  view.setUint16(base + 22, nameLen, true);
}

export function createZipBytes(entries: readonly ZipWriteEntry[]): Uint8Array {
  const now = new Date();
  let localTotal = 0;
  let centralTotal = 0;
  const prepared = entries.map((entry) => {
    const nameBytes = textEncoder.encode(entry.path);
    const dos = toDosDateTime(entry.mtime ?? now);
    const offset = localTotal;
    localTotal += 30 + nameBytes.length + entry.data.byteLength;
    centralTotal += 46 + nameBytes.length;
    return { nameBytes, data: entry.data, crc: crc32(entry.data), dos, offset };
  });

  const out = new Uint8Array(new ArrayBuffer(localTotal + centralTotal + 22));
  const view = new DataView(out.buffer);
  let pos = 0;
  for (const item of prepared) {
    view.setUint32(pos, SIG_LOCAL, true);
    writeCommonHeader(view, pos + 4, item.dos, item.crc, item.data.byteLength, item.nameBytes.length);
    out.set(item.nameBytes, pos + 30);
    pos += 30 + item.nameBytes.length;
    out.set(item.data, pos);
    pos += item.data.byteLength;
  }

  const centralOffset = pos;
  for (const item of prepared) {
    view.setUint32(pos, SIG_CENTRAL, true);
    view.setUint16(pos + 4, 0x0314, true);
    writeCommonHeader(view, pos + 6, item.dos, item.crc, item.data.byteLength, item.nameBytes.length);
    view.setUint32(pos + 38, POSIX_REG_644, true);
    view.setUint32(pos + 42, item.offset, true);
    out.set(item.nameBytes, pos + 46);
    pos += 46 + item.nameBytes.length;
  }

  view.setUint32(pos, SIG_EOCD, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, centralTotal, true);
  view.setUint32(pos + 16, centralOffset, true);
  return out;
}

export function createZipBlob(entries: readonly ZipWriteEntry[]): Blob {
  const bytes = createZipBytes(entries);
  return new Blob([bytes.buffer as ArrayBuffer], { type: "application/zip" });
}

function isUnsafeZipPath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes("\0") || rawPath.includes("\\") || rawPath.startsWith("/")) {
    return true;
  }
  return rawPath.split("/").some((segment) => segment === ".." || /^[A-Za-z]:/.test(segment));
}

function isOsJunkPath(path: string): boolean {
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return false;
  if (parts.some((p) => p === "__MACOSX")) return true;
  const last = (parts[parts.length - 1] ?? "").toLowerCase();
  return last === ".ds_store" || last === "thumbs.db";
}

function stripSingleRootFolder(entries: ZipReadEntry[]): string | undefined {
  if (entries.length === 0) return undefined;
  let root: string | undefined;
  for (const entry of entries) {
    const idx = entry.path.indexOf("/");
    if (idx <= 0 || idx >= entry.path.length - 1) return undefined;
    const first = entry.path.slice(0, idx);
    if (root === undefined) root = first;
    else if (root !== first) return undefined;
    if (isUnsafeZipPath(entry.path.slice(idx + 1))) return undefined;
  }
  if (!root) return undefined;
  for (const entry of entries) entry.path = entry.path.slice(root.length + 1);
  return root;
}

function findEocdOffset(view: DataView, byteLength: number): number {
  const minOffset = Math.max(0, byteLength - 22 - 65535);
  for (let pos = byteLength - 22; pos >= minOffset; pos--) {
    if (view.getUint32(pos, true) === SIG_EOCD && pos + 22 + view.getUint16(pos + 20, true) === byteLength) return pos;
  }
  return -1;
}

async function inflateRawWithLimit(
  compressed: Uint8Array,
  maxBytes: number,
): Promise<{ ok: true; data: Uint8Array } | { ok: false; code: "limit_exceeded" | "corrupted_data" }> {
  let offset = 0;
  const source = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= compressed.byteLength) { controller.close(); return; }
      const end = Math.min(offset + INFLATE_CHUNK_BYTES, compressed.byteLength);
      controller.enqueue(compressed.slice(offset, end));
      offset = end;
    },
  });
  const ds = new DecompressionStream("deflate-raw") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
  const reader = source.pipeThrough(ds).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("limit_exceeded").catch(() => {});
        return { ok: false, code: "limit_exceeded" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, code: "corrupted_data" };
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) { out.set(chunk, pos); pos += chunk.byteLength; }
  return { ok: true, data: out };
}

function fail(code: ZipErrorCode, message: string, skipped: ZipSkippedEntry[], entryPath?: string): ZipReadResult {
  return { ok: false, entries: [], skipped, error: entryPath ? { code, message, entryPath } : { code, message } };
}

export async function readZipEntries(input: Uint8Array, limits?: Partial<ZipLimits>): Promise<ZipReadResult> {
  const cfg: ZipLimits = { ...DEFAULT_ZIP_LIMITS, ...limits };
  const skipped: ZipSkippedEntry[] = [];
  if (input.byteLength > cfg.maxZipBytes) return fail("limit_exceeded", `ZIP exceeds max size (${cfg.maxZipBytes} bytes).`, skipped);
  if (input.byteLength < 22) return fail("invalid_zip", "Input is too small to be a valid ZIP archive.", skipped);

  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const eocdPos = findEocdOffset(view, input.byteLength);
  if (eocdPos < 0) return fail("invalid_zip", "End of central directory record not found.", skipped);

  const cdCountDisk = view.getUint16(eocdPos + 8, true);
  const cdCountTotal = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  const multiOrZip64 = view.getUint16(eocdPos + 4, true) !== 0 || view.getUint16(eocdPos + 6, true) !== 0 ||
    cdCountDisk !== cdCountTotal || cdCountTotal === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff;
  if (multiOrZip64 || cdOffset + cdSize > eocdPos) return fail("invalid_zip", "Unsupported or malformed ZIP central directory.", skipped);
  if (cdCountTotal > cfg.maxEntries) return fail("limit_exceeded", `ZIP exceeds max entries (${cfg.maxEntries}).`, skipped);

  const entries: ZipReadEntry[] = [];
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < cdCountTotal; i++) {
    if (cursor + 46 > cdOffset + cdSize || view.getUint32(cursor, true) !== SIG_CENTRAL) {
      return fail("invalid_zip", "Corrupted central directory header.", skipped);
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const nextCursor = cursor + 46 + nameLen + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
    const extAttr = view.getUint32(cursor + 38, true);
    const localOffset = view.getUint32(cursor + 42, true);
    if (nextCursor > cdOffset + cdSize) return fail("invalid_zip", "Central directory entry out of bounds.", skipped);
    const rawName = textDecoder.decode(input.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor = nextCursor;

    if ((flags & FLAG_ENCRYPTED) !== 0) return fail("encrypted", "Encrypted ZIP entries are not supported.", skipped, rawName);
    if (isUnsafeZipPath(rawName)) { skipped.push({ path: rawName, reason: "unsafe_path" }); continue; }
    const posixType = (extAttr >>> 16) & POSIX_IFMT;
    if (posixType === POSIX_IFLNK) { skipped.push({ path: rawName, reason: "symlink" }); continue; }
    if (isOsJunkPath(rawName)) { skipped.push({ path: rawName, reason: "os_junk" }); continue; }
    if (rawName.endsWith("/") || posixType === POSIX_IFDIR) continue;
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      skipped.push({ path: rawName, reason: "unsupported_compression" });
      continue;
    }
    if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== SIG_LOCAL) {
      return fail("invalid_zip", "Invalid local file header.", skipped, rawName);
    }
    if ((view.getUint16(localOffset + 6, true) & FLAG_ENCRYPTED) !== 0) {
      return fail("encrypted", "Encrypted ZIP entries are not supported.", skipped, rawName);
    }
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const dataEnd = dataStart + compressedSize;
    if (dataStart > cdOffset || dataEnd > cdOffset || dataEnd < dataStart) {
      return fail("invalid_zip", "Entry payload extends past archive bounds.", skipped, rawName);
    }

    const compressed = input.subarray(dataStart, dataEnd);
    const maxAllowed = Math.min(cfg.maxSingleFileBytes, cfg.maxTotalUncompressedBytes - totalUncompressed);
    let data: Uint8Array;
    if (method === METHOD_STORE) {
      if (compressed.byteLength > maxAllowed) return fail("limit_exceeded", "Uncompressed size limit exceeded.", skipped, rawName);
      data = new Uint8Array(compressed);
    } else {
      if (typeof DecompressionStream !== "function") {
        return fail("unsupported_environment", "DecompressionStream is unavailable.", skipped, rawName);
      }
      const inflated = await inflateRawWithLimit(compressed, maxAllowed);
      if (!inflated.ok) {
        return fail(inflated.code, inflated.code === "limit_exceeded" ? "Uncompressed size limit exceeded." : "Failed to decompress DEFLATE entry.", skipped, rawName);
      }
      data = inflated.data;
    }

    if (crc32(data) !== expectedCrc) return fail("corrupted_data", "CRC-32 checksum mismatch.", skipped, rawName);
    totalUncompressed += data.byteLength;
    entries.push({ path: rawName, data });
  }

  const strippedRootFolder = stripSingleRootFolder(entries);
  return strippedRootFolder ? { ok: true, entries, skipped, strippedRootFolder } : { ok: true, entries, skipped };
}
