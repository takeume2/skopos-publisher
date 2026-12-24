import { DEFAULT_ZIP_LIMITS, readZipEntries, type ZipErrorCode, type ZipLimits, type ZipSkipReason } from "./zip-bundle";
import { normalizeRelativeAssetPath } from "./unresolved-assets";

export type ZipImportErrorCode = ZipErrorCode | "nested_zip" | "no_markdown" | "multiple_markdown";
export interface ZipImportError { code: ZipImportErrorCode; message: string; entryPath?: string; markdownPaths?: string[]; }
export type ZipImportSkipReason = ZipSkipReason | "disallowed_extension" | "invalid_path";
export interface ZipImportSkippedEntry { path: string; reason: ZipImportSkipReason; }
export interface ZipImportedImage {
  relativePath: string; assetKey: string; originalPath: string; filename: string; mimeType: string; data: Uint8Array; file: File;
}
export interface ZipImportSuccess {
  ok: true; markdown: string; markdownPath: string; markdownFilename: string;
  images: ZipImportedImage[]; skippedEntries: ZipImportSkippedEntry[]; skippedCount: number; strippedRootFolder?: string;
}
export interface ZipImportFailure {
  ok: false; error: ZipImportError; skippedEntries: ZipImportSkippedEntry[]; skippedCount: number;
}
export type ZipImportResult = ZipImportSuccess | ZipImportFailure;

export const ALLOWED_ZIP_IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
  gif: "image/gif", svg: "image/svg+xml", bmp: "image/bmp",
};

const MARKDOWN_EXTENSIONS = new Set(["md", "markdown"]);
const ZIP_EXT_RE = /\.zip$/i;
const textDecoder = new TextDecoder("utf-8", { fatal: false });

function getLowerExtension(path: string): string {
  const filename = path.split("/").pop() ?? "";
  const dotIdx = filename.lastIndexOf(".");
  return dotIdx > 0 && dotIdx < filename.length - 1 ? filename.slice(dotIdx + 1).toLowerCase() : "";
}

function createImageFile(data: Uint8Array, filename: string, mimeType: string): File {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return new File([copy.buffer as ArrayBuffer], filename, { type: mimeType });
}

function failImport(error: ZipImportError, skippedEntries: ZipImportSkippedEntry[]): ZipImportFailure {
  return { ok: false, error, skippedEntries, skippedCount: skippedEntries.length };
}

export function isZipFile(file: Pick<File, "name" | "type">): boolean {
  return ZIP_EXT_RE.test(file.name) || file.type === "application/zip" || file.type === "application/x-zip-compressed";
}

export async function extractZipPackage(input: Uint8Array, limits?: Partial<ZipLimits>): Promise<ZipImportResult> {
  const readResult = await readZipEntries(input, limits);
  const skippedEntries: ZipImportSkippedEntry[] = readResult.skipped
    .filter((entry) => entry.reason !== "os_junk")
    .map((entry) => ({ path: entry.path, reason: entry.reason }));

  if (!readResult.ok) {
    return failImport(readResult.error ?? { code: "invalid_zip", message: "Invalid ZIP archive." }, skippedEntries);
  }

  const nestedZip =
    readResult.entries.find((e) => getLowerExtension(e.path) === "zip") ??
    readResult.skipped.find((e) => e.reason === "unsupported_compression" && getLowerExtension(e.path) === "zip");
  if (nestedZip) {
    return failImport({ code: "nested_zip", message: "Nested ZIP archive is not supported.", entryPath: nestedZip.path }, skippedEntries);
  }

  const markdownEntries: typeof readResult.entries = [];
  const rawImageEntries: Array<{ entry: (typeof readResult.entries)[number]; mimeType: string }> = [];
  for (const entry of readResult.entries) {
    const ext = getLowerExtension(entry.path);
    if (MARKDOWN_EXTENSIONS.has(ext)) markdownEntries.push(entry);
    else if (Object.prototype.hasOwnProperty.call(ALLOWED_ZIP_IMAGE_MIME_TYPES, ext)) {
      rawImageEntries.push({ entry, mimeType: ALLOWED_ZIP_IMAGE_MIME_TYPES[ext] });
    } else {
      skippedEntries.push({ path: entry.path, reason: "disallowed_extension" });
    }
  }

  if (markdownEntries.length === 0) {
    return failImport({ code: "no_markdown", message: "No Markdown file found in ZIP archive." }, skippedEntries);
  }
  if (markdownEntries.length > 1) {
    return failImport({
      code: "multiple_markdown",
      message: `Multiple Markdown files (${markdownEntries.length}) found in ZIP archive.`,
      markdownPaths: markdownEntries.map((e) => e.path),
    }, skippedEntries);
  }

  const mdEntry = markdownEntries[0];
  const lastSlash = mdEntry.path.lastIndexOf("/");
  const mdDir = lastSlash >= 0 ? mdEntry.path.slice(0, lastSlash + 1) : "";
  const images: ZipImportedImage[] = [];

  for (const { entry, mimeType } of rawImageEntries) {
    const rawRel = mdDir && entry.path.startsWith(mdDir) ? entry.path.slice(mdDir.length) : entry.path;
    const normalized = normalizeRelativeAssetPath(rawRel);
    if (!normalized || normalized.split("/").some((segment) => segment === "..")) {
      skippedEntries.push({ path: entry.path, reason: "invalid_path" });
      continue;
    }
    const filename = normalized.split("/").pop() || normalized;
    images.push({
      relativePath: normalized, assetKey: `rel:${normalized}`, originalPath: entry.path,
      filename, mimeType, data: entry.data, file: createImageFile(entry.data, filename, mimeType),
    });
  }

  return {
    ok: true,
    markdown: textDecoder.decode(mdEntry.data),
    markdownPath: mdEntry.path,
    markdownFilename: mdEntry.path.split("/").pop() || mdEntry.path,
    images,
    skippedEntries,
    skippedCount: skippedEntries.length,
    ...(readResult.strippedRootFolder ? { strippedRootFolder: readResult.strippedRootFolder } : {}),
  };
}

async function readFileAsUint8Array(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") return new Uint8Array(await file.arrayBuffer());
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file."));
    reader.readAsArrayBuffer(file);
  });
}

export async function extractZipPackageFromFile(file: File, limits?: Partial<ZipLimits>): Promise<ZipImportResult> {
  const maxZipBytes = limits?.maxZipBytes ?? DEFAULT_ZIP_LIMITS.maxZipBytes;
  if (file.size > maxZipBytes) {
    return failImport({ code: "limit_exceeded", message: `ZIP exceeds max size (${maxZipBytes} bytes).` }, []);
  }
  return extractZipPackage(await readFileAsUint8Array(file), limits);
}
