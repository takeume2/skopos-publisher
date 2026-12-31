"use client";

import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Sparkles } from "lucide-react";
import packageJson from "../../package.json";
import {
  detectBadgeCandidates,
  type BadgeCandidate,
} from "@/lib/badge-autoconvert";
import {
  DocumentAssetSummary,
  DocumentSummary,
  LayoutMode,
  replaceAssetIdReferencesInMarkdown,
  SharedAssetSummary,
  useIndexedDbStorage,
  validateDocAssetRename,
} from "@/hooks/useIndexedDbStorage";
import {
  parseMarkdownDocument,
  updateMarkdownFrontmatter,
} from "@/lib/frontmatter";
import {
  buildExportFilename,
  buildExportFilenameBasename,
  DEFAULT_FILENAME_TEMPLATE,
} from "@/lib/export-filename";
import { createMarkdownZipBlob } from "@/lib/zip-export";
import { extractZipPackageFromFile, type ZipImportError } from "@/lib/zip-import";
import {
  formatImageLimitMb,
  MAX_FOLDER_TOTAL_IMAGE_BYTES,
  processUploadedImageFile,
} from "@/lib/image-processing";
import { extractBase64Images } from "@/lib/extract-base64-images";
import {
  formatMessage,
  getDictionary,
  type Locale,
} from "@/lib/i18n";
import {
  resolveHeadingZoneBoundaryIds,
  toggleZoneDirectiveAtHeading,
  type ZoneBoundaryDirective,
} from "@/lib/document-zones";
import {
  canMoveMultipleOutlineSections,
  extractOutlineHeadings,
  findActiveOutlineHeadingId,
  moveMultipleOutlineSections,
  shiftMultipleOutlineHeadingLevels,
  type OutlineHeading,
  type OutlineHeadingLevelDelta,
  type OutlineSectionMoveTarget,
} from "@/lib/outline";
import {
  extractUnresolvedAssetRefs,
  matchDroppedFilesToUnresolvedAssets,
  type UnresolvedAssetRef,
} from "@/lib/unresolved-assets";
import type { PreflightReport } from "@/lib/preflight";
import {
  buildParentWindowName,
  buildPreviewPopoutUrl,
  createPreviewSyncChannel,
  getOrCreatePreviewSessionId,
  parsePreviewSyncMessage,
  type PreviewSyncMessage,
  type SyncedPreviewPrefs,
} from "@/lib/preview-sync";
import { areZonePageNumberingOverridesEqual } from "@/lib/page-numbering";
import type { DocumentFrontmatter } from "@/types/document";
import { DocumentSettingsDrawer } from "./DocumentSettingsDrawer";
import { DocumentSidebar, SharedAssetRole } from "./DocumentSidebar";
import {
  EditorJumpRequest,
  EditorPane,
  EditorTransformRequest,
} from "./EditorPane";
import { I18nProvider } from "./I18nProvider";
import {
  PagedPreviewPane,
  type PagedPreviewPaneHandle,
} from "./PagedPreviewPane";
import {
  evaluatePrintConfirm,
  PrintConfirmDialogContent,
} from "./PrintConfirmDialogContent";
import { TopToolbar, ViewMode } from "./TopToolbar";

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i;
const MARKDOWN_EXTENSIONS = /\.(md|markdown)$/i;
const APP_VERSION = `v${packageJson.version}`;

type ModalState =
  | { kind: "notice"; title: string; message: string }
  | {
      kind: "asset-drop-result";
      restoredCount: number;
      unmatchedFileNames: string[];
      skippedErrors: string[];
      hadUnresolvedPlaceholders: boolean;
    }
  | {
      kind: "print-confirm";
      target?: "pdf" | "docx";
      unresolvedItems: UnresolvedAssetRef[];
      preflightReport: PreflightReport | null;
      showHeaderFooterNotice: boolean;
    }
  | { kind: "reset-sample"; docId: string; title: string }
  | { kind: "delete-doc"; doc: DocumentSummary }
  | { kind: "delete-all-docs"; count: number; totalBytes: number }
  | { kind: "delete-shared-asset"; asset: SharedAssetSummary }
  | { kind: "delete-all-shared-assets"; count: number }
  | { kind: "rename-doc-asset"; asset: DocumentAssetSummary; draftName: string; error: string | null }
  | { kind: "delete-doc-asset"; asset: DocumentAssetSummary }
  | { kind: "badge-autoconvert"; sourceMarkdown: string; candidates: BadgeCandidate[]; excludedIndices: number[] }
  | { kind: "about" }
  | null;

export interface IndexedBadgeCandidate { index: number; candidate: BadgeCandidate }
export interface BadgeCandidateGroup { keyword: string; items: IndexedBadgeCandidate[] }
export interface BadgeReplacementChange { from: number; to: number; insert: string }

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

function getFrontmatterEndOffset(markdown: string): number {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  return match && /^[A-Za-z0-9_-]+[ \t]*:/m.test(match[1]) ? match[0].length : 0;
}

export function detectDocumentBadgeCandidates(markdown: string): BadgeCandidate[] {
  if (typeof markdown !== "string" || markdown.length === 0) return [];
  const offset = getFrontmatterEndOffset(markdown);
  if (offset === 0) return detectBadgeCandidates(markdown);
  return detectBadgeCandidates(markdown.slice(offset)).map((c) => ({
    ...c,
    start: c.start + offset,
    end: c.end + offset,
  }));
}

export function groupBadgeCandidates(candidates: readonly BadgeCandidate[]): BadgeCandidateGroup[] {
  const groups = new Map<string, IndexedBadgeCandidate[]>();
  candidates.forEach((candidate, index) => {
    const { replacement, keyword } = candidate;
    const canonical =
      replacement.startsWith(":") && replacement.endsWith(":") && replacement.length > 2
        ? replacement.slice(1, -1)
        : keyword;
    const list = groups.get(canonical);
    if (list) list.push({ index, candidate });
    else groups.set(canonical, [{ index, candidate }]);
  });
  return Array.from(groups.entries(), ([keyword, items]) => ({ keyword, items }));
}

export function buildBadgeReplacementChanges(
  docText: string,
  candidates: readonly BadgeCandidate[],
  excludedIndices: ReadonlySet<number> = new Set()
): BadgeReplacementChange[] {
  const selected = candidates
    .filter(
      (c, i) =>
        !excludedIndices.has(i) &&
        Number.isInteger(c.start) &&
        Number.isInteger(c.end) &&
        c.start >= 0 &&
        c.start < c.end &&
        c.end <= docText.length
    )
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const changes: BadgeReplacementChange[] = [];
  let prevEnd = -1;
  for (const c of selected) {
    if (c.start < prevEnd) continue;
    changes.push({ from: c.start, to: c.end, insert: c.replacement });
    prevEnd = c.end;
  }
  return changes;
}

function mapNormalizedChangesToDoc(
  docText: string,
  changes: readonly BadgeReplacementChange[]
): BadgeReplacementChange[] {
  let rawIdx = 0;
  let normIdx = 0;
  const advanceTo = (targetNorm: number): number => {
    while (normIdx < targetNorm && rawIdx < docText.length) {
      rawIdx += docText[rawIdx] === "\r" && docText[rawIdx + 1] === "\n" ? 2 : 1;
      normIdx += 1;
    }
    return rawIdx;
  };
  return changes.map(({ from, to, insert }) => ({
    from: advanceTo(from),
    to: advanceTo(to),
    insert,
  }));
}

export function resolveBadgeReplacementChanges(
  docText: string,
  normalizedSource: string,
  changes: readonly BadgeReplacementChange[]
): BadgeReplacementChange[] | null {
  if (docText === normalizedSource) return [...changes];
  if (normalizeLineEndings(docText) !== normalizedSource) return null;
  return mapNormalizedChangesToDoc(docText, changes);
}

export function applyBadgeCandidates(
  markdown: string,
  candidates: readonly BadgeCandidate[],
  excludedIndices: ReadonlySet<number> = new Set()
): string {
  const changes = buildBadgeReplacementChanges(markdown, candidates, excludedIndices);
  if (changes.length === 0) return markdown;
  let result = "";
  let cursor = 0;
  for (const { from, to, insert } of changes) {
    result += markdown.slice(cursor, from) + insert;
    cursor = to;
  }
  return result + markdown.slice(cursor);
}

function getBadgeAutoconvertLabels(locale: Locale) {
  return locale === "en"
    ? {
        triggerLabel: "Auto-Badge",
        title: "Auto-Badge",
        description: "Review detected candidates and uncheck any items to exclude before applying.",
        empty: "No badge candidates found.",
        groupCount: (kw: string, n: number) => `${kw} (${n})`,
        selectedSummary: (sel: number, total: number) => `${sel} / ${total} selected`,
        applyAll: "Apply All",
        applySelected: (n: number) => `Apply Selected (${n})`,
      }
    : {
        triggerLabel: "自動バッジ化",
        title: "自動バッジ化",
        description: "変換候補を確認し、除外したい箇所のチェックを外して適用できます。",
        empty: "変換候補は見つかりませんでした。",
        groupCount: (kw: string, n: number) => `${kw}（${n}箇所）`,
        selectedSummary: (sel: number, total: number) => `${sel} / ${total}件を選択中`,
        applyAll: "すべて適用",
        applySelected: (n: number) => `選択した${n}件を適用`,
      };
}

const BULK_ASSET_RESTORE_CONCURRENCY = 4;

function isFrontmatterEqual(
  a: DocumentFrontmatter,
  b: DocumentFrontmatter
): boolean {
  if (a === b) return true;
  const keysA = Object.keys(a) as Array<keyof DocumentFrontmatter>;
  const keysB = Object.keys(b) as Array<keyof DocumentFrontmatter>;
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (key === "zone_page_numbering") {
      if (!areZonePageNumberingOverridesEqual(a.zone_page_numbering, b.zone_page_numbering)) return false;
      continue;
    }
    if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isDocumentListDisplayEqual(a: DocumentSummary[], b: DocumentSummary[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  let totalA = 0;
  let totalB = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i];
    const db = b[i];
    if (da.id !== db.id || da.title !== db.title || da.assetCount !== db.assetCount || da.assetsBytes !== db.assetsBytes || Math.floor(da.updatedAt / 60000) !== Math.floor(db.updatedAt / 60000) || formatBytes(da.totalBytes) !== formatBytes(db.totalBytes)) return false;
    totalA += da.totalBytes;
    totalB += db.totalBytes;
  }
  return formatBytes(totalA) === formatBytes(totalB);
}

function computeMinimalTextChange(docText: string, nextText: string) {
  if (docText === nextText) return null;
  let start = 0;
  const minLen = Math.min(docText.length, nextText.length);
  while (start < minLen && docText.charCodeAt(start) === nextText.charCodeAt(start)) start++;
  let end = 0;
  while (end < minLen - start && docText.charCodeAt(docText.length - 1 - end) === nextText.charCodeAt(nextText.length - 1 - end)) end++;
  return [{ from: start, to: docText.length - end, insert: nextText.slice(start, nextText.length - end) }];
}

function isOutlineHeadingsEqual(a: OutlineHeading[], b: OutlineHeading[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].level !== b[i].level || a[i].text !== b[i].text || a[i].line !== b[i].line) {
      return false;
    }
  }
  return true;
}

function isUnresolvedAssetsEqual(a: UnresolvedAssetRef[], b: UnresolvedAssetRef[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].assetKey !== b[i].assetKey ||
      a[i].rawName !== b[i].rawName ||
      a[i].displayName !== b[i].displayName ||
      a[i].alt !== b[i].alt ||
      a[i].occurrences !== b[i].occurrences ||
      a[i].source !== b[i].source
    ) {
      return false;
    }
  }
  return true;
}

function downloadMarkdownFile(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadBlobFile(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => {
    if (
      typeof URL !== "undefined" &&
      typeof URL.revokeObjectURL === "function"
    ) {
      URL.revokeObjectURL(url);
    }
  }, 1000);
}

export function Workspace() {
  const {
    markdown,
    setMarkdown,
    flushPendingSave,
    activeDocId,
    documentList,
    sharedAssetList,
    docAssetList,
    assets,
    saveAsset,
    saveAssetsBatch,
    renameAsset,
    removeAsset,
    clearSharedAssets,
    switchDocument,
    createDocument,
    deleteDocument,
    deleteAllDocuments,
    getExpandedMarkdownForDoc,
    prefs,
    updatePrefs,
    resetToSample,
    isLoaded,
    saveStatus,
    storageError,
    clearStorageError,
  } = useIndexedDbStorage();

  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(true);
  const [splitPercent, setSplitPercent] = useState<number>(46);
  const [modalState, setModalState] = useState<ModalState>(null);
  const [importedFilename, setImportedFilename] = useState<string | null>(null);
  const [, bumpOutlineCursor] = useState<number>(0);
  const cursorLineRef = useRef<number>(1);
  const [jumpRequest, setJumpRequest] = useState<EditorJumpRequest | null>(null);
  const [editRequest, setEditRequest] = useState<EditorTransformRequest | null>(null);
  const [restoreProgress, setRestoreProgress] = useState<{
    processed: number;
    total: number;
  } | null>(null);
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);
  const [assetRestoreNonce, setAssetRestoreNonce] = useState<number>(0);
  const [isPreparingPrint, setIsPreparingPrint] = useState<boolean>(false);
  const [isExportingHtml, setIsExportingHtml] = useState<boolean>(false);
  const [isExportingDocx, setIsExportingDocx] = useState<boolean>(false);
  const [skipPrintNoticeNextTime, setSkipPrintNoticeNextTime] =
    useState<boolean>(false);
  const [isPreviewPoppedOut, setIsPreviewPoppedOut] = useState<boolean>(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previewPaneRef = useRef<PagedPreviewPaneHandle>(null);
  const previewWrapperRef = useRef<HTMLDivElement>(null);
  const isResizingRef = useRef<boolean>(false);
  const previousDocumentTitleRef = useRef<string | null>(null);
  const isPreparingPrintRef = useRef<boolean>(false);
  const isExportingHtmlRef = useRef<boolean>(false);
  const isExportingDocxRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const flushPendingSaveRef = useRef(flushPendingSave);
  flushPendingSaveRef.current = flushPendingSave;
  const jumpRequestSeqRef = useRef<number>(0);
  const editRequestSeqRef = useRef<number>(0);
  const restoreNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousViewModeRef = useRef<ViewMode>("split");
  const popupWindowRef = useRef<Window | null>(null);
  const previewSessionIdRef = useRef<string | null>(null);
  const parentWindowNameRef = useRef<string>("");
  const syncChannelRef = useRef<BroadcastChannel | null>(null);
  const assetsVersionRef = useRef<number>(0);
  const lastAssetsRef = useRef<Record<string, string>>(assets);
  const isPreviewPoppedOutRef = useRef<boolean>(isPreviewPoppedOut);
  isPreviewPoppedOutRef.current = isPreviewPoppedOut;

  const isPreviewHidden = viewMode === "editor" || isPreviewPoppedOut;
  const isPreviewHiddenRef = useRef<boolean>(isPreviewHidden);
  isPreviewHiddenRef.current = isPreviewHidden;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const activeLocale: Locale = prefs.locale ?? "ja";
  const dict = useMemo(() => getDictionary(activeLocale), [activeLocale]);
  const md = dict.modals;

  const effectiveModal: ModalState = storageError
    ? {
        kind: "notice",
        title: md.storageQuotaTitle,
        message: storageError,
      }
    : modalState;

  useEffect(() => {
    const dialogEl = dialogRef.current;
    if (!dialogEl) return;
    if (effectiveModal) {
      if (!dialogEl.open) {
        if (typeof dialogEl.showModal === "function") {
          dialogEl.showModal();
        } else {
          dialogEl.setAttribute("open", "");
        }
      }
    } else if (dialogEl.open) {
      if (typeof dialogEl.close === "function") {
        dialogEl.close();
      } else {
        dialogEl.removeAttribute("open");
      }
    }
  }, [effectiveModal]);

  const closeModal = useCallback(() => {
    if (storageError) {
      clearStorageError();
    }
    setModalState(null);
  }, [clearStorageError, storageError]);

  const handleOpenAbout = useCallback(() => {
    setModalState({ kind: "about" });
  }, []);

  const deferredMarkdown = useDeferredValue(markdown);
  const activeLocaleRef = useRef<Locale>(activeLocale);
  activeLocaleRef.current = activeLocale;
  const assetsRef = useRef<Record<string, string>>(assets);
  assetsRef.current = assets;
  const directFrontmatterRef = useRef<{
    markdown: string;
    frontmatter: DocumentFrontmatter;
  } | null>(null);

  const parsed = useMemo(
    () => parseMarkdownDocument(deferredMarkdown, { fallbackLang: activeLocale }),
    [activeLocale, deferredMarkdown]
  );
  const resolvedFrontmatter =
    deferredMarkdown !== markdown &&
    directFrontmatterRef.current?.markdown === markdown
      ? directFrontmatterRef.current.frontmatter
      : parsed.frontmatter;
  const stableFrontmatterRef = useRef<DocumentFrontmatter>(resolvedFrontmatter);
  if (!isFrontmatterEqual(stableFrontmatterRef.current, resolvedFrontmatter)) {
    stableFrontmatterRef.current = resolvedFrontmatter;
  }
  const stableFrontmatter = stableFrontmatterRef.current;
  const activeFrontmatterAssets = useMemo(
    () => ({ logo: stableFrontmatter.logo, cover_image: stableFrontmatter.cover_image, back_cover_image: stableFrontmatter.back_cover_image }),
    [stableFrontmatter.logo, stableFrontmatter.cover_image, stableFrontmatter.back_cover_image]
  );
  const stableDocumentListRef = useRef<DocumentSummary[]>(documentList);
  if (!isDocumentListDisplayEqual(stableDocumentListRef.current, documentList)) stableDocumentListRef.current = documentList;
  const stableDocumentList = stableDocumentListRef.current;
  const markdownRef = useRef<string>(markdown);
  markdownRef.current = markdown;
  const rawOutlineHeadings = useMemo(
    () => extractOutlineHeadings(deferredMarkdown),
    [deferredMarkdown]
  );
  const stableOutlineHeadingsRef = useRef<OutlineHeading[]>(rawOutlineHeadings);
  if (!isOutlineHeadingsEqual(stableOutlineHeadingsRef.current, rawOutlineHeadings)) {
    stableOutlineHeadingsRef.current = rawOutlineHeadings;
  }
  const outlineHeadings = stableOutlineHeadingsRef.current;
  const zoneBoundaryHeadingIds = useMemo(
    () => resolveHeadingZoneBoundaryIds(deferredMarkdown, outlineHeadings),
    [deferredMarkdown, outlineHeadings]
  );
  const activeOutlineHeadingId = findActiveOutlineHeadingId(outlineHeadings, cursorLineRef.current);
  const outlineSyncRef = useRef({ headings: outlineHeadings, activeId: activeOutlineHeadingId });
  outlineSyncRef.current = { headings: outlineHeadings, activeId: activeOutlineHeadingId };
  const setCursorLine = useCallback((line: number) => {
    cursorLineRef.current = line;
    if (findActiveOutlineHeadingId(outlineSyncRef.current.headings, line) !== outlineSyncRef.current.activeId) bumpOutlineCursor((n) => n + 1);
  }, []);
  const rawUnresolvedAssets = useMemo(
    () => extractUnresolvedAssetRefs(deferredMarkdown, assets),
    [deferredMarkdown, assets]
  );
  const stableUnresolvedAssetsRef = useRef<UnresolvedAssetRef[]>(rawUnresolvedAssets);
  if (!isUnresolvedAssetsEqual(stableUnresolvedAssetsRef.current, rawUnresolvedAssets)) {
    stableUnresolvedAssetsRef.current = rawUnresolvedAssets;
  }
  const unresolvedAssets = stableUnresolvedAssetsRef.current;
  const resolvedDocAssets = useMemo<DocumentAssetSummary[]>(() => {
    if (Array.isArray(docAssetList)) return docAssetList;
    const sharedIds = new Set(sharedAssetList.map((a) => a.assetId));
    return Object.entries(assets)
      .filter(([id, url]) => !sharedIds.has(id) && typeof url === "string")
      .map(([assetId, dataUrl]) => ({
        assetId,
        label: assetId.replace(/^(?:asset|rel):/, ""),
        dataUrl,
        bytes: new Blob([dataUrl]).size,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [assets, docAssetList, sharedAssetList]);

  const showRestoreNotice = useCallback((message: string) => {
    if (restoreNoticeTimerRef.current) {
      clearTimeout(restoreNoticeTimerRef.current);
    }
    setRestoreNotice(message);
    restoreNoticeTimerRef.current = setTimeout(() => {
      setRestoreNotice(null);
      restoreNoticeTimerRef.current = null;
    }, 5000);
  }, []);

  useEffect(() => {
    return () => {
      if (restoreNoticeTimerRef.current) {
        clearTimeout(restoreNoticeTimerRef.current);
        restoreNoticeTimerRef.current = null;
      }
    };
  }, []);

  const exportBasename = useMemo(
    () =>
      buildExportFilenameBasename(deferredMarkdown, {
        template: DEFAULT_FILENAME_TEMPLATE,
        fallbackFilename: importedFilename,
      }),
    [deferredMarkdown, importedFilename]
  );

  const exportBasenameSourceRef = useRef({
    deferredMarkdown,
    exportBasename,
    importedFilename,
  });
  exportBasenameSourceRef.current = {
    deferredMarkdown,
    exportBasename,
    importedFilename,
  };

  const getLatestExportBasename = useCallback(() => {
    const src = exportBasenameSourceRef.current;
    if (src.deferredMarkdown === markdownRef.current) {
      return src.exportBasename;
    }
    return buildExportFilenameBasename(markdownRef.current, {
      template: DEFAULT_FILENAME_TEMPLATE,
      fallbackFilename: src.importedFilename,
    });
  }, []);

  const latestSyncPayloadRef = useRef<{
    documentId: string;
    markdown: string;
    prefs: SyncedPreviewPrefs;
  }>({
    documentId: activeDocId,
    markdown,
    prefs: {
      autoUpdate: prefs.autoUpdate,
      showMarginGuides: prefs.showMarginGuides,
      layoutMode: prefs.layoutMode,
      locale: activeLocale,
      skipPrintHeaderFooterNotice: prefs.skipPrintHeaderFooterNotice,
    },
  });
  latestSyncPayloadRef.current = {
    documentId: activeDocId,
    markdown,
    prefs: {
      autoUpdate: prefs.autoUpdate,
      showMarginGuides: prefs.showMarginGuides,
      layoutMode: prefs.layoutMode,
      locale: activeLocale,
      skipPrintHeaderFooterNotice: prefs.skipPrintHeaderFooterNotice,
    },
  };

  const updatePrefsRef = useRef(updatePrefs);
  updatePrefsRef.current = updatePrefs;
  const isSidebarOpenRef = useRef<boolean>(prefs.isSidebarOpen);
  isSidebarOpenRef.current = prefs.isSidebarOpen;
  const getExpandedMarkdownForDocRef = useRef(getExpandedMarkdownForDoc);
  getExpandedMarkdownForDocRef.current = getExpandedMarkdownForDoc;

  const postPreviewMessage = useCallback((message: PreviewSyncMessage) => {
    try {
      syncChannelRef.current?.postMessage(message);
    } catch {
      // Ignore BroadcastChannel posting errors if already closed
    }
  }, []);

  const postCurrentSyncState = useCallback(() => {
    const sessionId = previewSessionIdRef.current;
    if (!sessionId) return;
    const latest = latestSyncPayloadRef.current;
    postPreviewMessage({
      type: "sync-state",
      sessionId,
      documentId: latest.documentId,
      markdown: latest.markdown,
      exportBasename: getLatestExportBasename(),
      prefs: latest.prefs,
      assetsVersion: assetsVersionRef.current,
      ...(parentWindowNameRef.current
        ? { parentWindowName: parentWindowNameRef.current }
        : {}),
    });
  }, [getLatestExportBasename, postPreviewMessage]);

  useEffect(() => {
    if (!isLoaded) return;

    const sessionId = getOrCreatePreviewSessionId();
    previewSessionIdRef.current = sessionId;
    const defaultParentName = buildParentWindowName(sessionId);
    if (typeof window !== "undefined") {
      if (!window.name || window.name.startsWith("skopos_editor_")) {
        window.name = defaultParentName;
      }
      parentWindowNameRef.current = window.name || defaultParentName;
    } else {
      parentWindowNameRef.current = defaultParentName;
    }

    const channel = createPreviewSyncChannel();
    syncChannelRef.current = channel;

    const handleChannelMessage = (event: MessageEvent) => {
      const msg = parsePreviewSyncMessage(event.data, sessionId);
      if (!msg) return;

      if (msg.type === "preview-ready") {
        setIsPreviewPoppedOut(true);
        postCurrentSyncState();
        return;
      }

      if (msg.type === "preview-closed") {
        popupWindowRef.current = null;
        if (isPreviewPoppedOutRef.current) {
          setIsPreviewPoppedOut(false);
          setViewMode(previousViewModeRef.current);
        }
        return;
      }

      if (msg.type === "update-prefs") {
        const currentPrefs = latestSyncPayloadRef.current.prefs;
        const diff: Partial<SyncedPreviewPrefs> = {};
        if (
          typeof msg.patch.autoUpdate === "boolean" &&
          msg.patch.autoUpdate !== currentPrefs.autoUpdate
        ) {
          diff.autoUpdate = msg.patch.autoUpdate;
        }
        if (
          typeof msg.patch.showMarginGuides === "boolean" &&
          msg.patch.showMarginGuides !== currentPrefs.showMarginGuides
        ) {
          diff.showMarginGuides = msg.patch.showMarginGuides;
        }
        if (
          msg.patch.layoutMode &&
          msg.patch.layoutMode !== currentPrefs.layoutMode
        ) {
          diff.layoutMode = msg.patch.layoutMode;
        }
        if (
          typeof msg.patch.skipPrintHeaderFooterNotice === "boolean" &&
          msg.patch.skipPrintHeaderFooterNotice !==
            currentPrefs.skipPrintHeaderFooterNotice
        ) {
          diff.skipPrintHeaderFooterNotice =
            msg.patch.skipPrintHeaderFooterNotice;
        }
        if (Object.keys(diff).length > 0) {
          void updatePrefsRef.current(diff);
        }
        return;
      }

      if (msg.type === "jump-to-line") {
        const requestId = ++jumpRequestSeqRef.current;
        setCursorLine(msg.line);
        setJumpRequest({ line: msg.line, requestId, align: "center" });
        window.focus?.();
      }
    };

    channel?.addEventListener("message", handleChannelMessage);
    postPreviewMessage({ type: "parent-hello", sessionId });

    const notifyParentDisconnected = () => {
      postPreviewMessage({ type: "parent-disconnected", sessionId });
    };
    const handlePageLeave = () => {
      void flushPendingSaveRef.current?.();
      notifyParentDisconnected();
    };
    window.addEventListener("pagehide", handlePageLeave);
    window.addEventListener("beforeunload", handlePageLeave);

    return () => {
      window.removeEventListener("pagehide", handlePageLeave);
      window.removeEventListener("beforeunload", handlePageLeave);
      notifyParentDisconnected();
      channel?.removeEventListener("message", handleChannelMessage);
      channel?.close();
      if (syncChannelRef.current === channel) {
        syncChannelRef.current = null;
      }
    };
  }, [isLoaded, postCurrentSyncState, postPreviewMessage, setCursorLine]);

  useEffect(() => {
    if (!isPreviewPoppedOut) return;
    postCurrentSyncState();
  }, [
    isPreviewPoppedOut,
    activeDocId,
    deferredMarkdown,
    exportBasename,
    prefs.autoUpdate,
    prefs.showMarginGuides,
    prefs.layoutMode,
    activeLocale,
    prefs.skipPrintHeaderFooterNotice,
    postCurrentSyncState,
  ]);

  useEffect(() => {
    if (lastAssetsRef.current === assets) return;
    lastAssetsRef.current = assets;
    assetsVersionRef.current += 1;
    if (!isPreviewPoppedOut) return;
    const sessionId = previewSessionIdRef.current;
    if (!sessionId) return;
    postPreviewMessage({
      type: "assets-updated",
      sessionId,
      documentId: activeDocId,
      assetsVersion: assetsVersionRef.current,
    });
  }, [activeDocId, assets, isPreviewPoppedOut, postPreviewMessage]);

  useEffect(() => {
    if (!isPreviewPoppedOut) return;
    const timer = setInterval(() => {
      const popup = popupWindowRef.current;
      if (popup && popup.closed) {
        popupWindowRef.current = null;
        setIsPreviewPoppedOut(false);
        setViewMode(previousViewModeRef.current);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [isPreviewPoppedOut]);

  const handleOpenPopoutPreview = useCallback(() => {
    const existing = popupWindowRef.current;
    if (existing && !existing.closed) {
      existing.focus?.();
      return;
    }

    const sessionId =
      previewSessionIdRef.current ?? getOrCreatePreviewSessionId();
    previewSessionIdRef.current = sessionId;
    previousViewModeRef.current = viewMode;

    const popup = window.open(
      buildPreviewPopoutUrl(sessionId),
      `skopos_preview_${sessionId}`,
      "popup,width=900,height=1100,resizable=yes,scrollbars=yes"
    );

    if (!popup) {
      setModalState({
        kind: "notice",
        title: md.popupBlockedTitle,
        message: md.popupBlockedMessage,
      });
      return;
    }

    popupWindowRef.current = popup;
    setIsPreviewPoppedOut(true);
    popup.focus?.();
  }, [md.popupBlockedMessage, md.popupBlockedTitle, viewMode]);

  const handleFocusPopoutPreview = useCallback(() => {
    const popup = popupWindowRef.current;
    if (popup && !popup.closed) {
      popup.focus?.();
    }
    const sessionId = previewSessionIdRef.current;
    if (sessionId) {
      postPreviewMessage({ type: "focus-preview", sessionId });
    }
  }, [postPreviewMessage]);

  const handleDockPopoutPreview = useCallback(() => {
    const sessionId = previewSessionIdRef.current;
    if (sessionId) {
      postPreviewMessage({ type: "close-preview", sessionId });
    }
    const popup = popupWindowRef.current;
    if (popup && !popup.closed) {
      popup.close();
    }
    popupWindowRef.current = null;
    setIsPreviewPoppedOut(false);
    setViewMode(previousViewModeRef.current);
  }, [postPreviewMessage]);

  const activeDocIdRef = useRef<string>(activeDocId);
  activeDocIdRef.current = activeDocId;
  const saveAssetsBatchRef = useRef(saveAssetsBatch);
  saveAssetsBatchRef.current = saveAssetsBatch;
  const pendingZipImportRef = useRef<{ docId: string | null; fromDocId: string; filename: string; assets: Record<string, string> } | null>(null);

  useEffect(() => {
    const pending = pendingZipImportRef.current;
    if (pending && ((pending.docId !== null && pending.docId === activeDocId) || (pending.docId === null && activeDocId !== pending.fromDocId))) {
      pendingZipImportRef.current = null;
      setImportedFilename(pending.filename);
      if (Object.keys(pending.assets).length > 0) void saveAssetsBatchRef.current(pending.assets);
    } else {
      setImportedFilename(null);
    }
    cursorLineRef.current = 1; bumpOutlineCursor((n) => n + 1);
    setJumpRequest(null);
    setEditRequest(null);
    setRestoreNotice(null);
    setModalState((prev) => (prev?.kind === "badge-autoconvert" || prev?.kind === "rename-doc-asset" || prev?.kind === "delete-doc-asset" ? null : prev));
  }, [activeDocId]);

  const badgeUi = useMemo(() => getBadgeAutoconvertLabels(activeLocale), [activeLocale]);
  const badgeCandidateGroups = useMemo(
    () => (effectiveModal?.kind === "badge-autoconvert" ? groupBadgeCandidates(effectiveModal.candidates) : []),
    [effectiveModal]
  );

  const handleOpenBadgeAutoconvert = useCallback(() => {
    const sourceMarkdown = normalizeLineEndings(markdownRef.current);
    setModalState({
      kind: "badge-autoconvert",
      sourceMarkdown,
      candidates: detectDocumentBadgeCandidates(sourceMarkdown),
      excludedIndices: [],
    });
  }, []);

  const handleToggleBadgeCandidate = useCallback((index: number) => {
    setModalState((prev) => {
      if (!prev || prev.kind !== "badge-autoconvert") return prev;
      if (!Number.isInteger(index) || index < 0 || index >= prev.candidates.length) return prev;
      const next = new Set(prev.excludedIndices);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return { ...prev, excludedIndices: Array.from(next) };
    });
  }, []);

  const handleApplyBadgeAutoconvert = useCallback(() => {
    if (modalState?.kind !== "badge-autoconvert") return;
    const { sourceMarkdown, candidates, excludedIndices } = modalState;
    const changes = buildBadgeReplacementChanges(sourceMarkdown, candidates, new Set(excludedIndices));
    closeModal();
    if (changes.length === 0) return;
    const requestId = ++editRequestSeqRef.current;
    setEditRequest({
      requestId,
      userEvent: "badge.autoconvert",
      computeChanges: (docText) =>
        resolveBadgeReplacementChanges(docText, sourceMarkdown, changes),
    });
    if (!isPreviewPoppedOut && viewMode === "preview") setViewMode("split");
  }, [closeModal, isPreviewPoppedOut, modalState, viewMode]);

  const handleSelectOutlineHeading = useCallback(
    (heading: OutlineHeading) => {
      const requestId = ++jumpRequestSeqRef.current;
      setCursorLine(heading.line);
      setJumpRequest({ line: heading.line, requestId });
      if (!isPreviewPoppedOut && viewMode === "preview") {
        setViewMode("split");
      }
    },
    [isPreviewPoppedOut, setCursorLine, viewMode]
  );

  const handleToggleOutlineZoneBoundary = useCallback(
    (heading: OutlineHeading, zone: ZoneBoundaryDirective) => {
      const requestId = ++editRequestSeqRef.current;
      setEditRequest({
        requestId,
        userEvent: "outline.toggle-zone-boundary",
        computeChanges: (docText) =>
          computeMinimalTextChange(docText, toggleZoneDirectiveAtHeading(docText, heading.line, zone)),
      });
      if (!isPreviewPoppedOut && viewMode === "preview") setViewMode("split");
    },
    [isPreviewPoppedOut, viewMode]
  );

  const handleShiftOutlineHeadingLevels = useCallback(
    (targetHeadings: OutlineHeading[], delta: OutlineHeadingLevelDelta) => {
      if ((delta !== 1 && delta !== -1) || targetHeadings.length === 0) return;
      const previewResult = shiftMultipleOutlineHeadingLevels(
        markdown,
        targetHeadings,
        delta
      );
      if (
        !previewResult ||
        !previewResult.changed ||
        previewResult.replacements.length === 0
      ) {
        return;
      }

      const sourceSnapshot = markdown;
      const targetsSnapshot = [...targetHeadings];
      const requestId = ++editRequestSeqRef.current;
      setEditRequest({
        requestId,
        userEvent: "outline.shift-level",
        computeChanges: (docText) => {
          const result =
            docText === sourceSnapshot
              ? previewResult
              : shiftMultipleOutlineHeadingLevels(
                  docText,
                  targetsSnapshot,
                  delta
                );
          if (!result || !result.changed || result.replacements.length === 0) {
            return null;
          }
          return result.replacements.map(({ from, to, insert }) => ({
            from,
            to,
            insert,
          }));
        },
      });
      if (!isPreviewPoppedOut && viewMode === "preview") {
        setViewMode("split");
      }
    },
    [isPreviewPoppedOut, markdown, viewMode]
  );

  const handleCanMoveOutlineSections = useCallback(
    (sourceHeadings: OutlineHeading[], target: OutlineSectionMoveTarget) =>
      canMoveMultipleOutlineSections(markdown, sourceHeadings, target),
    [markdown]
  );

  const handleMoveOutlineSections = useCallback(
    (sourceHeadings: OutlineHeading[], target: OutlineSectionMoveTarget) => {
      if (sourceHeadings.length === 0) return;
      const previewResult = moveMultipleOutlineSections(
        markdown,
        sourceHeadings,
        target
      );
      if (!previewResult) return;

      const sourceSnapshot = markdown;
      const sourceHeadingsSnapshot = sourceHeadings.map((heading) => ({
        ...heading,
      }));
      const targetSnapshot: OutlineSectionMoveTarget =
        target.position === "end"
          ? { position: "end" }
          : { position: target.position, heading: { ...target.heading } };
      const requestId = ++editRequestSeqRef.current;
      setEditRequest({
        requestId,
        userEvent: "outline.move-section",
        computeChanges: (docText) => {
          const result =
            docText === sourceSnapshot
              ? previewResult
              : moveMultipleOutlineSections(
                  docText,
                  sourceHeadingsSnapshot,
                  targetSnapshot
                );
          if (!result) return null;
          const { from, to, insert } = result.replacement;
          return [{ from, to, insert }];
        },
      });
      if (!isPreviewPoppedOut && viewMode === "preview") {
        setViewMode("split");
      }
    },
    [isPreviewPoppedOut, markdown, viewMode]
  );

  const handleFrontmatterChange = useCallback(
    (nextFm: DocumentFrontmatter) => {
      const updated = updateMarkdownFrontmatter(markdownRef.current, nextFm);
      directFrontmatterRef.current = { markdown: updated, frontmatter: nextFm };
      markdownRef.current = updated;
      setMarkdown(updated);
    },
    [setMarkdown]
  );

  const handleUploadInlineImage = useCallback(
    async (file: File): Promise<string> => {
      const processed = await processUploadedImageFile(file, "inline", {
        locale: activeLocale,
      });
      const assetId = `asset:img_${Date.now()}`;
      await saveAsset(assetId, processed.dataUrl);
      return assetId;
    },
    [activeLocale, saveAsset]
  );

  const handleExtractBase64Images = useCallback(
    async (sourceMarkdown: string) => {
      const result = await extractBase64Images(sourceMarkdown, { existingAssets: assets, locale: activeLocale });
      if (Object.keys(result.newAssets).length > 0) await saveAssetsBatch(result.newAssets);
      const ed = dict.editor;
      let notice: string | undefined;
      if (result.errors.length > 0) {
        const reason = result.errors.slice(0, 2).join(" / ");
        notice = result.replacedCount > 0
          ? formatMessage(ed.extractBase64PartialError, { replaced: result.replacedCount, failed: result.errors.length, reason })
          : formatMessage(ed.extractBase64Failed, { reason });
      } else if (result.replacedCount > 0) {
        notice = result.deduplicatedCount > 0
          ? formatMessage(ed.extractBase64SuccessDedup, { replaced: result.replacedCount, registered: result.registeredAssetCount, deduplicated: result.deduplicatedCount })
          : formatMessage(ed.extractBase64Success, { replaced: result.replacedCount, registered: result.registeredAssetCount });
      }
      return { replacements: result.replacements, nextMarkdown: result.nextMarkdown, notice };
    },
    [activeLocale, assets, dict.editor, saveAssetsBatch]
  );

  const handleDropFileOnPlaceholder = useCallback(
    async (assetKey: string, file: File) => {
      try {
        const processed = await processUploadedImageFile(file, "inline", {
          locale: activeLocale,
        });
        await saveAsset(assetKey, processed.dataUrl);
        setAssetRestoreNonce((n) => n + 1);
        const keyLabel = assetKey.startsWith("asset:")
          ? assetKey.slice(6)
          : assetKey.startsWith("rel:")
            ? assetKey.slice(4)
            : assetKey;
        showRestoreNotice(
          formatMessage(md.restoreSuccessSingle, {
            file: file.name,
            key: keyLabel,
          })
        );
      } catch (err) {
        setModalState({
          kind: "notice",
          title: md.restoreErrorTitle,
          message:
            err instanceof Error ? err.message : md.restoreErrorFallback,
        });
      }
    },
    [
      activeLocale,
      md.restoreErrorFallback,
      md.restoreErrorTitle,
      md.restoreSuccessSingle,
      saveAsset,
      showRestoreNotice,
    ]
  );

  const handleDropFilesOnPreview = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;

      const latestUnresolvedAssets = extractUnresolvedAssetRefs(
        markdownRef.current,
        assetsRef.current
      );

      if (latestUnresolvedAssets.length === 0) {
        setModalState({
          kind: "asset-drop-result",
          restoredCount: 0,
          unmatchedFileNames: files.map((f) => f.name),
          skippedErrors: [],
          hadUnresolvedPlaceholders: false,
        });
        return;
      }

      const { matched, unmatchedFiles, nonImageFiles } =
        matchDroppedFilesToUnresolvedAssets(files, latestUnresolvedAssets);

      const unmatchedFileNames = unmatchedFiles.map((f) => f.name);
      const skippedErrors = nonImageFiles.map((f) =>
        formatMessage(md.unsupportedFileFormat, { name: f.name })
      );
      const newEntries: Record<string, string> = {};
      let restoredCount = 0;

      if (matched.length > 0) {
        const showProgress = matched.length > 1;
        let processedCount = 0;
        if (showProgress) {
          setRestoreProgress({ processed: 0, total: matched.length });
        }

        try {
          for (
            let i = 0;
            i < matched.length;
            i += BULK_ASSET_RESTORE_CONCURRENCY
          ) {
            const chunk = matched.slice(i, i + BULK_ASSET_RESTORE_CONCURRENCY);
            const results = await Promise.all(
              chunk.map(async (item) => {
                try {
                  const processed = await processUploadedImageFile(
                    item.file,
                    "inline",
                    { locale: activeLocale }
                  );
                  return {
                    ok: true as const,
                    assetKeys: item.assetKeys,
                    dataUrl: processed.dataUrl,
                  };
                } catch (err) {
                  return {
                    ok: false as const,
                    error:
                      err instanceof Error
                        ? err.message
                        : formatMessage(md.fileReadFailed, {
                            name: item.file.name,
                          }),
                  };
                }
              })
            );

            for (const res of results) {
              if (res.ok) {
                for (const key of res.assetKeys) {
                  newEntries[key] = res.dataUrl;
                  restoredCount += 1;
                }
              } else {
                skippedErrors.push(res.error);
              }
            }

            processedCount += chunk.length;
            if (showProgress) {
              setRestoreProgress({
                processed: processedCount,
                total: matched.length,
              });
            }

            if (matched.length > BULK_ASSET_RESTORE_CONCURRENCY) {
              await new Promise<void>((resolve) => setTimeout(resolve, 0));
            }
          }
        } finally {
          setRestoreProgress(null);
        }
      }

      if (Object.keys(newEntries).length > 0) {
        await saveAssetsBatch(newEntries);
        setAssetRestoreNonce((n) => n + 1);
      }

      if (unmatchedFileNames.length > 0 || skippedErrors.length > 0) {
        setModalState({
          kind: "asset-drop-result",
          restoredCount,
          unmatchedFileNames,
          skippedErrors,
          hadUnresolvedPlaceholders: true,
        });
      } else if (restoredCount > 0) {
        showRestoreNotice(
          formatMessage(md.restoreSuccessBulk, { count: restoredCount })
        );
      }
    },
    [
      activeLocale,
      md.fileReadFailed,
      md.restoreSuccessBulk,
      md.unsupportedFileFormat,
      saveAssetsBatch,
      showRestoreNotice,
    ]
  );

  const handleImportFolder = useCallback(
    async (fileList: FileList) => {
      const allFiles = Array.from(fileList);
      if (allFiles.length === 0) return;

      const mdFiles = allFiles
        .filter((f) => MARKDOWN_EXTENSIONS.test(f.name))
        .sort((a, b) => {
          const depthA = (a.webkitRelativePath || a.name).split("/").length;
          const depthB = (b.webkitRelativePath || b.name).split("/").length;
          if (depthA !== depthB) return depthA - depthB;
          const aIsReadme = a.name.toLowerCase() === "readme.md" ? 1 : 0;
          const bIsReadme = b.name.toLowerCase() === "readme.md" ? 1 : 0;
          return aIsReadme - bIsReadme;
        });

      const imageFiles = allFiles.filter(
        (f) => f.type.startsWith("image/") || IMAGE_EXTENSIONS.test(f.name)
      );

      if (mdFiles.length === 0 && imageFiles.length === 0) {
        setModalState({
          kind: "notice",
          title: md.folderImportTitle,
          message: md.folderImportEmpty,
        });
        return;
      }

      const newAssets: Record<string, string> = {};
      const skippedReasons: string[] = [];
      let totalAcceptedBytes = 0;

      for (const imgFile of imageFiles) {
        try {
          const processed = await processUploadedImageFile(imgFile, "inline", {
            locale: activeLocale,
          });
          if (
            totalAcceptedBytes + processed.finalBytes >
            MAX_FOLDER_TOTAL_IMAGE_BYTES
          ) {
            skippedReasons.push(
              formatMessage(md.folderSizeLimitSkipped, {
                name: imgFile.name,
                limit: formatImageLimitMb(MAX_FOLDER_TOTAL_IMAGE_BYTES),
              })
            );
            continue;
          }
          const relRaw = imgFile.webkitRelativePath || imgFile.name;
          const parts = relRaw.split("/");
          const relPath =
            parts.length > 1 ? parts.slice(1).join("/") : relRaw;
          newAssets[`rel:${relPath}`] = processed.dataUrl;
          totalAcceptedBytes += processed.finalBytes;
        } catch (err) {
          skippedReasons.push(
            err instanceof Error
              ? err.message
              : formatMessage(md.fileReadFailed, { name: imgFile.name })
          );
        }
      }

      if (Object.keys(newAssets).length > 0) {
        await saveAssetsBatch(newAssets);
      }

      if (mdFiles.length > 0) {
        const mainMd = await mdFiles[0].text();
        setImportedFilename(mdFiles[0].name);
        setMarkdown(mainMd);
        if (skippedReasons.length > 0) {
          setModalState({
            kind: "notice",
            title: md.folderPartialSkippedTitle,
            message: formatMessage(md.folderPartialSkippedMessage, {
              imported: Object.keys(newAssets).length,
              skipped: skippedReasons.length,
              reasons: skippedReasons.slice(0, 3).join(" / "),
            }),
          });
        }
      } else {
        const skippedNote =
          skippedReasons.length > 0
            ? formatMessage(md.folderImagesSkippedNote, {
                count: skippedReasons.length,
              })
            : "";
        setModalState({
          kind: "notice",
          title: md.folderImagesOnlyTitle,
          message: formatMessage(md.folderImagesOnlyMessage, {
            count: Object.keys(newAssets).length,
            note: skippedNote,
          }),
        });
      }
    },
    [
      activeLocale,
      md.fileReadFailed,
      md.folderImagesOnlyMessage,
      md.folderImagesOnlyTitle,
      md.folderImagesSkippedNote,
      md.folderImportEmpty,
      md.folderImportTitle,
      md.folderPartialSkippedMessage,
      md.folderPartialSkippedTitle,
      md.folderSizeLimitSkipped,
      saveAssetsBatch,
      setMarkdown,
    ]
  );

  const handleExportDocumentById = useCallback(
    async (docId: string) => {
      const exported = await getExpandedMarkdownForDocRef.current(docId);
      if (exported) {
        const filename = buildExportFilename(exported.content, "md", {
          template: DEFAULT_FILENAME_TEMPLATE,
          fallbackFilename: docId === activeDocId ? importedFilename : null,
        });
        downloadMarkdownFile(filename, exported.content);
      }
    },
    [activeDocId, importedFilename]
  );

  const handleExportMarkdown = useCallback(() => {
    if (activeDocId) {
      void handleExportDocumentById(activeDocId);
    }
  }, [activeDocId, handleExportDocumentById]);

  const handleExportZip = useCallback(() => {
    const currentMarkdown = markdownRef.current;
    const filename = buildExportFilename(currentMarkdown, "zip", { template: DEFAULT_FILENAME_TEMPLATE, fallbackFilename: importedFilename });
    const { blob } = createMarkdownZipBlob(currentMarkdown, assetsRef.current, { basename: filename.replace(/\.zip$/i, "") });
    downloadBlobFile(filename, blob);
  }, [importedFilename]);

  const handleExportHtml = useCallback(async () => {
    if (isExportingHtmlRef.current) return;
    isExportingHtmlRef.current = true;
    setIsExportingHtml(true);

    try {
      const currentMarkdown = markdownRef.current;
      const { buildStandaloneHtmlDocument } = await import("@/lib/html-export");
      const { html } = await buildStandaloneHtmlDocument(
        currentMarkdown,
        assetsRef.current,
        { locale: activeLocaleRef.current }
      );
      const filename = buildExportFilename(currentMarkdown, "html", {
        template: DEFAULT_FILENAME_TEMPLATE,
        fallbackFilename: importedFilename,
      });
      downloadBlobFile(
        filename,
        new Blob([html], { type: "text/html;charset=utf-8" })
      );
    } catch (error) {
      if (isMountedRef.current) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : dict.exportHtml.errorFallback;
        setModalState({
          kind: "notice",
          title: dict.exportHtml.errorTitle,
          message,
        });
      }
    } finally {
      isExportingHtmlRef.current = false;
      if (isMountedRef.current) {
        setIsExportingHtml(false);
      }
    }
  }, [
    dict.exportHtml.errorFallback,
    dict.exportHtml.errorTitle,
    importedFilename,
  ]);

  const handleAddSharedAsset = useCallback(
    async (file: File) => {
      try {
        const processed = await processUploadedImageFile(file, "shared", {
          locale: activeLocale,
        });
        const newId = `asset:shared_${Date.now()}_${Math.random()
          .toString(36)
          .slice(2, 5)}`;
        await saveAsset(newId, processed.dataUrl, file.name);
      } catch (err) {
        setModalState({
          kind: "notice",
          title: md.sharedAssetErrorTitle,
          message:
            err instanceof Error ? err.message : md.restoreErrorFallback,
        });
      }
    },
    [activeLocale, md.restoreErrorFallback, md.sharedAssetErrorTitle, saveAsset]
  );

  const handleApplySharedAsset = useCallback(
    (role: SharedAssetRole, assetId: string) => {
      const latestFrontmatter = parseMarkdownDocument(markdownRef.current, {
        fallbackLang: activeLocaleRef.current,
      }).frontmatter;
      const nextFm: DocumentFrontmatter = {
        ...latestFrontmatter,
        [role]: assetId,
      };
      if (role === "cover_image") {
        nextFm.cover = true;
      } else if (role === "back_cover_image") {
        nextFm.back_cover = true;
      }
      handleFrontmatterChange(nextFm);
    },
    [handleFrontmatterChange]
  );

  const setPreviewWrapperPrintAccessibility = useCallback(
    (printing: boolean) => {
      const wrapper = previewWrapperRef.current;
      if (!wrapper) return;
      if (printing) {
        wrapper.removeAttribute("aria-hidden");
        wrapper.removeAttribute("inert");
      } else if (isPreviewHiddenRef.current) {
        wrapper.setAttribute("aria-hidden", "true");
        wrapper.setAttribute("inert", "");
      } else {
        wrapper.removeAttribute("aria-hidden");
        wrapper.removeAttribute("inert");
      }
    },
    []
  );

  const applyPrintTitle = useCallback(() => {
    if (previousDocumentTitleRef.current === null) {
      previousDocumentTitleRef.current = document.title;
    }
    document.title = getLatestExportBasename();
    setPreviewWrapperPrintAccessibility(true);
  }, [getLatestExportBasename, setPreviewWrapperPrintAccessibility]);

  const restorePrintTitle = useCallback(() => {
    if (previousDocumentTitleRef.current !== null) {
      document.title = previousDocumentTitleRef.current;
      previousDocumentTitleRef.current = null;
    }
    setPreviewWrapperPrintAccessibility(false);
  }, [setPreviewWrapperPrintAccessibility]);

  useEffect(() => {
    window.addEventListener("beforeprint", applyPrintTitle);
    window.addEventListener("afterprint", restorePrintTitle);

    const mediaQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("print")
        : null;
    const handlePrintMediaChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        applyPrintTitle();
      } else {
        restorePrintTitle();
      }
    };
    mediaQuery?.addEventListener?.("change", handlePrintMediaChange);

    return () => {
      window.removeEventListener("beforeprint", applyPrintTitle);
      window.removeEventListener("afterprint", restorePrintTitle);
      mediaQuery?.removeEventListener?.("change", handlePrintMediaChange);
      restorePrintTitle();
    };
  }, [applyPrintTitle, restorePrintTitle]);

  const runWindowPrint = useCallback(() => {
    applyPrintTitle();
    try {
      window.print();
    } catch (err) {
      restorePrintTitle();
      console.error("Failed to open print dialog:", err);
    }
  }, [applyPrintTitle, restorePrintTitle]);

  const executePrint = useCallback(() => {
    if (isPreparingPrintRef.current) return;

    const previewHandle = previewPaneRef.current;
    if (previewHandle && !previewHandle.isUpToDate()) {
      isPreparingPrintRef.current = true;
      setIsPreparingPrint(true);
      void previewHandle
        .renderNow()
        .then((result) => {
          if (!isMountedRef.current) return;
          if (result.ok) {
            runWindowPrint();
          } else if (!result.cancelled) {
            setModalState({
              kind: "notice",
              title: md.printErrorTitle,
              message: result.error || md.printErrorFallback,
            });
          }
        })
        .finally(() => {
          isPreparingPrintRef.current = false;
          if (isMountedRef.current) {
            setIsPreparingPrint(false);
          }
        });
      return;
    }

    runWindowPrint();
  }, [md.printErrorFallback, md.printErrorTitle, runWindowPrint]);

  const printEvalInputRef = useRef({
    markdown,
    assets,
    skipPrintHeaderFooterNotice: prefs.skipPrintHeaderFooterNotice,
    importedFilename,
    locale: activeLocale,
  });
  printEvalInputRef.current = {
    markdown,
    assets,
    skipPrintHeaderFooterNotice: prefs.skipPrintHeaderFooterNotice,
    importedFilename,
    locale: activeLocale,
  };

  const executeExportDocx = useCallback(async () => {
    if (isExportingDocxRef.current) return;
    isExportingDocxRef.current = true;
    setIsExportingDocx(true);

    try {
      const input = printEvalInputRef.current;
      const parsedDoc = parseMarkdownDocument(input.markdown, {
        fallbackLang: input.locale,
      });
      const { exportMarkdownToDocxBlob } = await import(
        "@/lib/docx/export-docx"
      );
      const blob = await exportMarkdownToDocxBlob(input.markdown, input.assets, {
        locale: input.locale,
      });
      const filename = buildExportFilename(input.markdown, "docx", {
        template: DEFAULT_FILENAME_TEMPLATE,
        fallbackFilename: input.importedFilename,
      });
      downloadBlobFile(filename, blob);
      if (isMountedRef.current && parsedDoc.frontmatter.toc) {
        setModalState({
          kind: "notice",
          title: dict.exportDocx.completedTitle,
          message: dict.exportDocx.tocUpdateNotice,
        });
      }
    } catch (error) {
      if (isMountedRef.current) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : dict.exportDocx.errorFallback;
        setModalState({
          kind: "notice",
          title: dict.exportDocx.errorTitle,
          message,
        });
      }
    } finally {
      isExportingDocxRef.current = false;
      if (isMountedRef.current) {
        setIsExportingDocx(false);
      }
    }
  }, [
    dict.exportDocx.completedTitle,
    dict.exportDocx.errorFallback,
    dict.exportDocx.errorTitle,
    dict.exportDocx.tocUpdateNotice,
  ]);

  const handleExportDocx = useCallback(() => {
    if (isExportingDocxRef.current) return;
    const input = printEvalInputRef.current;
    const latestUnresolvedAssets = extractUnresolvedAssetRefs(
      input.markdown,
      input.assets
    );
    const evaluation = evaluatePrintConfirm({
      markdown: input.markdown,
      assets: input.assets,
      unresolvedAssets: latestUnresolvedAssets,
      skipPrintHeaderFooterNotice: true,
      locale: input.locale,
    });

    if (evaluation.shouldShowDialog) {
      setModalState({
        kind: "print-confirm",
        target: "docx",
        unresolvedItems: evaluation.unresolvedItems,
        preflightReport: evaluation.preflightReport,
        showHeaderFooterNotice: false,
      });
      return;
    }

    void executeExportDocx();
  }, [executeExportDocx]);

  const handlePrint = useCallback(() => {
    const input = printEvalInputRef.current;
    const latestUnresolvedAssets = extractUnresolvedAssetRefs(
      input.markdown,
      input.assets
    );
    const evaluation = evaluatePrintConfirm({
      ...input,
      unresolvedAssets: latestUnresolvedAssets,
    });

    if (evaluation.shouldShowDialog) {
      setSkipPrintNoticeNextTime(false);
      setModalState({
        kind: "print-confirm",
        target: "pdf",
        unresolvedItems: evaluation.unresolvedItems,
        preflightReport: evaluation.preflightReport,
        showHeaderFooterNotice: evaluation.showHeaderFooterNotice,
      });
      return;
    }
    executePrint();
  }, [executePrint]);

  const handleImportMarkdown = useCallback(
    (content: string, filename?: string) => {
      setImportedFilename(filename ?? null);
      setMarkdown(content);
    },
    [setMarkdown]
  );

  const handleImportZip = useCallback(
    async (file: File) => {
      const errorMessages: Record<ZipImportError["code"], (err: ZipImportError) => string> = {
        nested_zip: () => md.zipErrorNestedZip,
        no_markdown: () => md.zipErrorNoMarkdown,
        multiple_markdown: (err) => formatMessage(md.zipErrorMultipleMarkdown, { count: err.markdownPaths?.length ?? 2 }),
        encrypted: () => md.zipErrorEncrypted,
        limit_exceeded: () => md.zipErrorLimitExceeded,
        corrupted_data: () => md.zipErrorCorrupted,
        unsupported_environment: () => md.zipErrorUnsupportedEnv,
        invalid_zip: () => md.zipErrorInvalid,
      };
      try {
        const result = await extractZipPackageFromFile(file);
        if (!result.ok) {
          setModalState({ kind: "notice", title: md.zipImportErrorTitle, message: errorMessages[result.error.code](result.error) });
          return;
        }
        const newAssets: Record<string, string> = {};
        const skippedReasons = result.skippedEntries.map((entry) => formatMessage(md.unsupportedFileFormat, { name: entry.path }));
        let totalAcceptedBytes = 0;
        for (const img of result.images) {
          try {
            const processed = await processUploadedImageFile(img.file, "inline", { locale: activeLocale });
            if (totalAcceptedBytes + processed.finalBytes > MAX_FOLDER_TOTAL_IMAGE_BYTES) {
              skippedReasons.push(formatMessage(md.folderSizeLimitSkipped, { name: img.relativePath, limit: formatImageLimitMb(MAX_FOLDER_TOTAL_IMAGE_BYTES) }));
              continue;
            }
            newAssets[img.assetKey] = processed.dataUrl;
            totalAcceptedBytes += processed.finalBytes;
          } catch (err) {
            skippedReasons.push(err instanceof Error ? err.message : formatMessage(md.fileReadFailed, { name: img.relativePath }));
          }
        }
        pendingZipImportRef.current = { docId: null, fromDocId: activeDocIdRef.current, filename: result.markdownFilename, assets: newAssets };
        const newDocId = await createDocument(result.markdown);
        if (!newDocId) { pendingZipImportRef.current = null; return; }
        if (pendingZipImportRef.current) pendingZipImportRef.current.docId = newDocId;
        if (skippedReasons.length > 0) {
          setModalState({
            kind: "notice",
            title: md.zipPartialSkippedTitle,
            message: formatMessage(md.zipPartialSkippedMessage, {
              imported: Object.keys(newAssets).length,
              skipped: skippedReasons.length,
              reasons: skippedReasons.slice(0, 3).join(" / "),
            }),
          });
        }
      } catch (err) {
        setModalState({
          kind: "notice",
          title: md.zipImportErrorTitle,
          message: err instanceof Error ? err.message : formatMessage(md.fileReadFailed, { name: file.name }),
        });
      }
    },
    [activeLocale, createDocument, md]
  );

  const handleToggleSidebar = useCallback(() => {
    void updatePrefsRef.current({ isSidebarOpen: !isSidebarOpenRef.current });
  }, []);

  const handleToggleSettings = useCallback(() => {
    setIsSettingsOpen((v) => !v);
  }, []);

  const handleLocaleChange = useCallback((nextLocale: Locale) => {
    void updatePrefsRef.current({ locale: nextLocale });
  }, []);

  const handleCloseSettings = useCallback(() => {
    setIsSettingsOpen(false);
  }, []);

  const handleChangeSkipPrintHeaderFooterNotice = useCallback(
    (skip: boolean) => {
      void updatePrefsRef.current({ skipPrintHeaderFooterNotice: skip });
    },
    []
  );

  const handleSettingsNotice = useCallback((title: string, message: string) => {
    setModalState({ kind: "notice", title, message });
  }, []);

  const sidebarAction = {
    activeDocId,
    docTitle: stableFrontmatter.title.trim() || dict.common.untitledDocument,
    docCount: documentList.length,
    totalDocsBytes: documentList.reduce((sum, d) => sum + d.totalBytes, 0),
    sharedAssetCount: sharedAssetList.length,
    switchDocument, createDocument, handleExportDocumentById, handleAddSharedAsset,
  };
  const sidebarActionRef = useRef(sidebarAction);
  sidebarActionRef.current = sidebarAction;
  const handleSelectDocument = useCallback((docId: string) => { void sidebarActionRef.current.switchDocument(docId); }, []);
  const handleCreateDocument = useCallback(() => { void sidebarActionRef.current.createDocument(); }, []);
  const handleExportDocument = useCallback((docId: string) => { void sidebarActionRef.current.handleExportDocumentById(docId); }, []);
  const handleRequestResetSample = useCallback(() => { setModalState({ kind: "reset-sample", docId: sidebarActionRef.current.activeDocId, title: sidebarActionRef.current.docTitle }); }, []);
  const handleRequestDeleteDocument = useCallback((doc: DocumentSummary) => { setModalState({ kind: "delete-doc", doc }); }, []);
  const handleRequestDeleteAllDocuments = useCallback(() => { setModalState({ kind: "delete-all-docs", count: sidebarActionRef.current.docCount, totalBytes: sidebarActionRef.current.totalDocsBytes }); }, []);
  const handleSidebarAddSharedAsset = useCallback((file: File) => { void sidebarActionRef.current.handleAddSharedAsset(file); }, []);
  const handleRequestDeleteSharedAsset = useCallback((asset: SharedAssetSummary) => { setModalState({ kind: "delete-shared-asset", asset }); }, []);
  const handleRequestDeleteAllSharedAssets = useCallback(() => { setModalState({ kind: "delete-all-shared-assets", count: sidebarActionRef.current.sharedAssetCount }); }, []);
  const handleInsertDocAsset = useCallback((asset: DocumentAssetSummary) => {
    const linkTarget = asset.assetId.startsWith("rel:")
      ? asset.assetId.slice(4)
      : asset.assetId;
    const imageMarkdown = `![${asset.label.replace(/[\r\n]/g, "") || "image"}](${linkTarget})`;
    setEditRequest({
      requestId: ++editRequestSeqRef.current, userEvent: "asset.insert", placeCaretAfterInsert: true,
      computeChanges: (docText, selection) => {
        if (selection) return [{ from: selection.from, to: selection.to, insert: imageMarkdown }];
        const lines = docText.split("\n");
        const pos = lines.slice(0, Math.min(Math.max(1, Math.floor(cursorLineRef.current)), lines.length)).join("\n").length;
        return [{ from: pos, to: pos, insert: imageMarkdown }];
      },
    });
    if (!isPreviewPoppedOut && viewMode === "preview") setViewMode("split");
  }, [isPreviewPoppedOut, viewMode]);
  const handleRequestRenameDocAsset = useCallback((asset: DocumentAssetSummary) => { setModalState({ kind: "rename-doc-asset", asset, draftName: asset.label, error: null }); }, []);
  const handleRequestDeleteDocAsset = useCallback((asset: DocumentAssetSummary) => { setModalState({ kind: "delete-doc-asset", asset }); }, []);
  const handleSubmitRenameDocAsset = useCallback(async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (modalState?.kind !== "rename-doc-asset") return;
    const errorFor = (c: string) => c === "empty" ? md.renameDocAssetErrorEmpty : c === "duplicate" ? md.renameDocAssetErrorDuplicate : c === "invalid" ? md.renameDocAssetErrorInvalid : md.renameDocAssetErrorFailed;
    const validation = validateDocAssetRename(modalState.asset.assetId, modalState.draftName, Object.keys(assetsRef.current));
    if (!validation.ok) {
      if (validation.error === "unchanged") { closeModal(); return; }
      setModalState((p) => p?.kind === "rename-doc-asset" ? { ...p, error: errorFor(validation.error) } : p);
      return;
    }
    const result = await renameAsset(modalState.asset.assetId, validation.newAssetId);
    if (!result.ok) { setModalState((p) => p?.kind === "rename-doc-asset" ? { ...p, error: errorFor(result.error) } : p); return; }
    closeModal();
    const nextMd = replaceAssetIdReferencesInMarkdown(markdownRef.current, result.oldAssetId, result.newAssetId);
    if (nextMd === markdownRef.current) return;
    if (viewMode === "preview" && !isPreviewPoppedOut) { markdownRef.current = nextMd; setMarkdown(nextMd); }
    else setEditRequest({ requestId: ++editRequestSeqRef.current, userEvent: "asset.rename", computeChanges: (docText) => computeMinimalTextChange(docText, replaceAssetIdReferencesInMarkdown(docText, result.oldAssetId, result.newAssetId)) });
  }, [closeModal, isPreviewPoppedOut, md.renameDocAssetErrorDuplicate, md.renameDocAssetErrorEmpty, md.renameDocAssetErrorFailed, md.renameDocAssetErrorInvalid, modalState, renameAsset, setMarkdown, viewMode]);

  const handleToggleAutoUpdate = useCallback((val: boolean) => { void updatePrefsRef.current({ autoUpdate: val }); }, []);
  const handleToggleMarginGuides = useCallback((val: boolean) => { void updatePrefsRef.current({ showMarginGuides: val }); }, []);
  const handleLayoutModeChange = useCallback((mode: LayoutMode) => { void updatePrefsRef.current({ layoutMode: mode }); }, []);
  const handleDismissRestoreNotice = useCallback(() => { setRestoreNotice(null); }, []);
  const previewHeaderRightExtra = useMemo(() => (
    <button type="button" onClick={handleOpenPopoutPreview} title={dict.preview.popoutButtonTitle} aria-label={dict.preview.popoutButtonAria} className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 transition hover:border-sky-500/60 hover:bg-zinc-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400">
      <ExternalLink className="h-3 w-3" /><span className="preview-cq-label">{dict.preview.popoutButtonLabel}</span>
    </button>
  ), [dict.preview.popoutButtonAria, dict.preview.popoutButtonLabel, dict.preview.popoutButtonTitle, handleOpenPopoutPreview]);

  const handleJumpToPreflightLine = useCallback(
    (line: number) => {
      closeModal();
      const requestId = ++jumpRequestSeqRef.current;
      setCursorLine(line);
      setJumpRequest({ line, requestId, align: "center" });
      if (!isPreviewPoppedOut && viewMode === "preview") {
        setViewMode("split");
      }
    },
    [closeModal, isPreviewPoppedOut, setCursorLine, viewMode]
  );

  const startResize = useCallback(() => {
    isResizingRef.current = true;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onPointerMove = (e: PointerEvent) => {
      if (!isResizingRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const rawPercent = ((e.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.min(75, Math.max(25, rawPercent));
      setSplitPercent(clamped);
    };

    const onPointerUp = () => {
      isResizingRef.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  }, []);

  const handleResizeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setSplitPercent((prev) => Math.max(25, prev - 2));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setSplitPercent((prev) => Math.min(75, prev + 2));
      } else if (e.key === "Home") {
        e.preventDefault();
        setSplitPercent(25);
      } else if (e.key === "End") {
        e.preventDefault();
        setSplitPercent(75);
      }
    },
    []
  );

  if (!isLoaded) {
    return (
      <div className="flex h-dvh items-center justify-center bg-slate-950 text-sm text-slate-400">
        {md.loadingWorkspace}
      </div>
    );
  }

  return (
    <I18nProvider locale={activeLocale}>
      <div className="print-workspace-shell flex h-dvh flex-col overflow-hidden bg-slate-950">
        <TopToolbar
          title={stableFrontmatter.title}
          saveStatus={saveStatus}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          isPreviewPoppedOut={isPreviewPoppedOut}
          onOpenPopoutPreview={handleOpenPopoutPreview}
          onFocusPopoutPreview={handleFocusPopoutPreview}
          onDockPopoutPreview={handleDockPopoutPreview}
          onImportMarkdown={handleImportMarkdown}
          onImportZip={handleImportZip}
          onImportFolder={handleImportFolder}
          onExportMarkdown={handleExportMarkdown}
          onExportZip={handleExportZip}
          onExportHtml={handleExportHtml}
          isExportingHtml={isExportingHtml}
          onExportDocx={handleExportDocx}
          isExportingDocx={isExportingDocx}
          onPrint={handlePrint}
          isPreparingPrint={isPreparingPrint}
          isSidebarOpen={prefs.isSidebarOpen}
          onToggleSidebar={handleToggleSidebar}
          isSettingsOpen={isSettingsOpen}
          onToggleSettings={handleToggleSettings}
          onOpenAbout={handleOpenAbout}
          locale={activeLocale}
          onLocaleChange={handleLocaleChange}
        />

      <div className="print-workspace-shell flex min-h-0 flex-1 overflow-hidden">
        <DocumentSidebar
          isOpen={prefs.isSidebarOpen}
          activeDocId={activeDocId}
          activeFrontmatterAssets={activeFrontmatterAssets}
          documents={stableDocumentList}
          sharedAssets={sharedAssetList}
          docAssets={resolvedDocAssets}
          headings={outlineHeadings}
          activeHeadingId={activeOutlineHeadingId}
          zoneBoundaryHeadingIds={zoneBoundaryHeadingIds}
          onSelectHeading={handleSelectOutlineHeading}
          onToggleZoneBoundary={handleToggleOutlineZoneBoundary}
          onShiftHeadingLevels={handleShiftOutlineHeadingLevels}
          canMoveSections={handleCanMoveOutlineSections}
          onMoveSections={handleMoveOutlineSections}
          onSelectDocument={handleSelectDocument}
          onCreateDocument={handleCreateDocument}
          onExportDocument={handleExportDocument}
          onRequestResetSample={handleRequestResetSample}
          onRequestDeleteDocument={handleRequestDeleteDocument}
          onRequestDeleteAllDocuments={handleRequestDeleteAllDocuments}
          onAddSharedAsset={handleSidebarAddSharedAsset}
          onApplySharedAsset={handleApplySharedAsset}
          onRequestDeleteSharedAsset={handleRequestDeleteSharedAsset}
          onRequestDeleteAllSharedAssets={handleRequestDeleteAllSharedAssets}
          onInsertDocAsset={handleInsertDocAsset}
          onRequestRenameDocAsset={handleRequestRenameDocAsset}
          onRequestDeleteDocAsset={handleRequestDeleteDocAsset}
        />

        <div
          ref={containerRef}
          className="print-workspace-shell flex min-w-0 flex-1 overflow-hidden"
        >
          {(viewMode !== "preview" || isPreviewPoppedOut) && (
            <div
              className="no-print flex min-h-0 flex-col overflow-hidden"
              style={{
                width:
                  viewMode === "split" && !isPreviewPoppedOut
                    ? `${splitPercent}%`
                    : "100%",
              }}
            >
              <div className="flex shrink-0 items-center justify-end border-b border-slate-800 bg-slate-900/90 px-2.5 py-1">
                <button
                  type="button"
                  onClick={handleOpenBadgeAutoconvert}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-200 transition hover:border-sky-500/60 hover:bg-slate-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                >
                  <Sparkles className="h-3 w-3 text-sky-400" />
                  <span>{badgeUi.triggerLabel}</span>
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                <EditorPane
                  value={markdown}
                  onChange={setMarkdown}
                  onUploadImage={handleUploadInlineImage}
                  onExtractBase64Images={handleExtractBase64Images}
                  jumpRequest={jumpRequest}
                  editRequest={editRequest}
                  onCursorLineChange={setCursorLine}
                />
              </div>
            </div>
          )}

          {viewMode === "split" && !isPreviewPoppedOut && (
            <div
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label={md.resizeSeparatorAria}
              aria-valuemin={25}
              aria-valuemax={75}
              aria-valuenow={Math.round(splitPercent)}
              onPointerDown={startResize}
              onKeyDown={handleResizeKeyDown}
              title={md.resizeSeparatorTitle}
              className="no-print w-1.5 shrink-0 cursor-col-resize bg-slate-800 transition hover:bg-sky-500 focus:bg-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-400"
            />
          )}

          <div
            ref={previewWrapperRef}
            aria-hidden={isPreviewHidden || undefined}
            inert={isPreviewHidden ? true : undefined}
            className={`print-preview-pane min-h-0 min-w-0 flex-1 overflow-hidden ${
              isPreviewHidden ? "print-preview-pane-screen-hidden" : ""
            }`}
          >
            <PagedPreviewPane
              ref={previewPaneRef}
              documentId={activeDocId}
              markdown={markdown}
              frontmatter={stableFrontmatter}
              assets={assets}
              autoUpdate={prefs.autoUpdate}
              onToggleAutoUpdate={handleToggleAutoUpdate}
              showMarginGuides={prefs.showMarginGuides}
              onToggleMarginGuides={handleToggleMarginGuides}
              layoutMode={prefs.layoutMode}
              onLayoutModeChange={handleLayoutModeChange}
              unresolvedAssets={unresolvedAssets}
              onDropFileOnPlaceholder={handleDropFileOnPlaceholder}
              onDropFilesOnPreview={handleDropFilesOnPreview}
              restoreProgress={restoreProgress}
              restoreNotice={restoreNotice}
              onDismissRestoreNotice={handleDismissRestoreNotice}
              assetRestoreNonce={assetRestoreNonce}
              suspendAutoRender={isPreviewPoppedOut}
              headerRightExtra={previewHeaderRightExtra}
            />
          </div>
        </div>

        {isSettingsOpen && (
          <DocumentSettingsDrawer
            isOpen={isSettingsOpen}
            onClose={handleCloseSettings}
            frontmatter={stableFrontmatter}
            assets={assets}
            sharedAssets={sharedAssetList}
            skipPrintHeaderFooterNotice={prefs.skipPrintHeaderFooterNotice}
            onChangeSkipPrintHeaderFooterNotice={
              handleChangeSkipPrintHeaderFooterNotice
            }
            onChangeFrontmatter={handleFrontmatterChange}
            onSaveAsset={saveAsset}
            onRemoveAsset={removeAsset}
            onNotice={handleSettingsNotice}
          />
        )}
      </div>

      <dialog
        ref={dialogRef}
        {...({ closedby: "any" } as Record<string, string>)}
        onClose={closeModal}
        onClick={(e) => {
          if (e.target === dialogRef.current) {
            closeModal();
          }
        }}
        className="mdpub-dialog no-print"
        aria-labelledby="mdpub-dialog-title"
      >
        {effectiveModal?.kind === "notice" && (
          <div className="p-5">
            <h2
              id="mdpub-dialog-title"
              className="text-sm font-semibold text-white"
            >
              {effectiveModal.title}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-300">
              {effectiveModal.message}
            </p>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={closeModal}
                className="rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-sky-500"
              >
                {dict.common.close}
              </button>
            </div>
          </div>
        )}

        {effectiveModal?.kind === "asset-drop-result" && (
          <div className="p-5">
            <h2
              id="mdpub-dialog-title"
              className="text-sm font-semibold text-white"
            >
              {effectiveModal.restoredCount > 0
                ? formatMessage(md.dropResultRestored, {
                    count: effectiveModal.restoredCount,
                  })
                : effectiveModal.hadUnresolvedPlaceholders
                  ? md.dropResultNoMatch
                  : md.dropResultNoUnresolved}
            </h2>
            {!effectiveModal.hadUnresolvedPlaceholders && (
              <p className="mt-2 text-xs leading-relaxed text-slate-300">
                {md.dropResultNoUnresolvedBodyPrefix}
                <code>asset:</code>
                {md.dropResultNoUnresolvedBodySuffix}
              </p>
            )}
            {effectiveModal.unmatchedFileNames.length > 0 && (
              <div className="mt-3">
                <p className="text-xs font-medium text-amber-300">
                  {formatMessage(md.dropResultUnmatchedTitle, {
                    count: effectiveModal.unmatchedFileNames.length,
                  })}
                </p>
                <ul className="mt-1.5 max-h-40 space-y-1 overflow-y-auto rounded border border-slate-800 bg-slate-950/70 p-2 font-mono text-[11px] text-slate-200">
                  {effectiveModal.unmatchedFileNames.map((name, idx) => (
                    <li key={`${name}-${idx}`} className="truncate" title={name}>
                      {name}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {effectiveModal.skippedErrors.length > 0 && (
              <div className="mt-3">
                <p className="text-xs font-medium text-red-300">
                  {formatMessage(md.dropResultSkippedTitle, {
                    count: effectiveModal.skippedErrors.length,
                  })}
                </p>
                <ul className="mt-1.5 max-h-32 space-y-1 overflow-y-auto rounded border border-slate-800 bg-slate-950/70 p-2 text-[11px] text-red-200">
                  {effectiveModal.skippedErrors.map((errMsg, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {errMsg}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={closeModal}
                className="rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-sky-500"
              >
                {dict.common.close}
              </button>
            </div>
          </div>
        )}

        {effectiveModal?.kind === "print-confirm" && (
          <PrintConfirmDialogContent
            unresolvedItems={effectiveModal.unresolvedItems}
            preflightReport={effectiveModal.preflightReport}
            showHeaderFooterNotice={effectiveModal.showHeaderFooterNotice}
            skipPrintNoticeNextTime={skipPrintNoticeNextTime}
            onChangeSkipPrintNoticeNextTime={setSkipPrintNoticeNextTime}
            onJumpToLine={handleJumpToPreflightLine}
            unresolvedDescription={
              effectiveModal.target === "docx"
                ? dict.exportDocx.unresolvedDescription
                : undefined
            }
            confirmNormalLabel={
              effectiveModal.target === "docx"
                ? dict.exportDocx.confirmNormal
                : undefined
            }
            confirmWithWarningsLabel={
              effectiveModal.target === "docx"
                ? dict.exportDocx.confirmWithWarnings
                : undefined
            }
            onCancel={closeModal}
            onConfirm={() => {
              const target = effectiveModal.target ?? "pdf";
              if (
                target === "pdf" &&
                effectiveModal.showHeaderFooterNotice &&
                skipPrintNoticeNextTime
              ) {
                void updatePrefs({ skipPrintHeaderFooterNotice: true });
              }
              const dialogEl = dialogRef.current;
              if (dialogEl) {
                if (typeof dialogEl.close === "function" && dialogEl.open) {
                  dialogEl.close();
                }
                if (dialogEl.hasAttribute("open")) {
                  dialogEl.removeAttribute("open");
                }
              }
              setModalState(null);
              if (target === "docx") {
                void executeExportDocx();
              } else {
                executePrint();
              }
            }}
          />
        )}

        {effectiveModal?.kind === "reset-sample" && (
          <div className="p-5">
            <h2
              id="mdpub-dialog-title"
              className="text-sm font-semibold text-amber-300"
            >
              {md.resetSampleTitle}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-300">
              {md.resetSampleBodyPrefix}
              <strong className="text-white">{effectiveModal.title}</strong>
              {md.resetSampleBodySuffix}
            </p>
            <p className="mt-1.5 text-[11px] text-slate-400">
              {md.resetSampleNote}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() =>
                  void handleExportDocumentById(effectiveModal.docId)
                }
                className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
              >
                {dict.common.saveMdFirst}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800"
                >
                  {dict.common.cancel}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    closeModal();
                    setImportedFilename(null);
                    void resetToSample();
                  }}
                  className="rounded-md bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-500"
                >
                  {md.resetSampleConfirm}
                </button>
              </div>
            </div>
          </div>
        )}

        {effectiveModal?.kind === "delete-doc" && (
          <div className="p-5">
            <h2
              id="mdpub-dialog-title"
              className="text-sm font-semibold text-red-300"
            >
              {md.deleteDocTitle}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-300">
              {formatMessage(md.deleteDocBody, {
                title: effectiveModal.doc.title,
                count: effectiveModal.doc.assetCount,
                bytes: formatBytes(effectiveModal.doc.assetsBytes),
              })}
            </p>
            <p className="mt-1.5 text-[11px] text-slate-400">
              {md.deleteDocNote}
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void handleExportDocumentById(effectiveModal.doc.id)}
                className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
              >
                {dict.common.saveMdFirst}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800"
                >
                  {dict.common.cancel}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const id = effectiveModal.doc.id;
                    closeModal();
                    await deleteDocument(id);
                  }}
                  className="rounded-md bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-red-500"
                >
                  {md.deleteDocConfirm}
                </button>
              </div>
            </div>
          </div>
        )}

        {effectiveModal?.kind === "delete-all-docs" && (
          <div className="p-5">
            <h2
              id="mdpub-dialog-title"
              className="text-sm font-semibold text-red-300"
            >
              {md.deleteAllDocsTitle}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-300">
              {formatMessage(md.deleteAllDocsBody, {
                count: effectiveModal.count,
                bytes: formatBytes(effectiveModal.totalBytes),
              })}
            </p>
            <p className="mt-1.5 text-[11px] text-slate-400">
              {md.deleteAllDocsNote}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeModal}
                className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800"
              >
                {dict.common.cancel}
              </button>
              <button
                type="button"
                onClick={async () => {
                  closeModal();
                  await deleteAllDocuments();
                }}
                className="rounded-md bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-red-500"
              >
                {md.deleteAllDocsConfirm}
              </button>
            </div>
          </div>
        )}

        {effectiveModal?.kind === "delete-shared-asset" && (
          <div className="p-5">
            <h2
              id="mdpub-dialog-title"
              className="text-sm font-semibold text-red-300"
            >
              {md.deleteSharedAssetTitle}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-300">
              {formatMessage(md.deleteSharedAssetBody, {
                label: effectiveModal.asset.label,
                bytes: formatBytes(effectiveModal.asset.bytes),
              })}
            </p>
            <p className="mt-1.5 text-[11px] text-slate-400">
              {md.deleteSharedAssetNote}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeModal}
                className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800"
              >
                {dict.common.cancel}
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = effectiveModal.asset.assetId;
                  closeModal();
                  await removeAsset(id);
                }}
                className="rounded-md bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-red-500"
              >
                {dict.common.delete}
              </button>
            </div>
          </div>
        )}

        {effectiveModal?.kind === "delete-all-shared-assets" && (
          <div className="p-5">
            <h2
              id="mdpub-dialog-title"
              className="text-sm font-semibold text-red-300"
            >
              {md.deleteAllSharedAssetsTitle}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-300">
              {formatMessage(md.deleteAllSharedAssetsBody, {
                count: effectiveModal.count,
              })}
            </p>
            <p className="mt-1.5 text-[11px] text-slate-400">
              {md.deleteAllSharedAssetsNote}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeModal}
                className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800"
              >
                {dict.common.cancel}
              </button>
              <button
                type="button"
                onClick={async () => {
                  closeModal();
                  await clearSharedAssets();
                }}
                className="rounded-md bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-red-500"
              >
                {md.deleteAllConfirm}
              </button>
            </div>
          </div>
        )}

        {effectiveModal?.kind === "rename-doc-asset" && (
          <form onSubmit={(e) => void handleSubmitRenameDocAsset(e)} className="p-5">
            <h2 id="mdpub-dialog-title" className="text-sm font-semibold text-white">{md.renameDocAssetTitle}</h2>
            <p className="mt-1.5 truncate font-mono text-[11px] text-slate-400" title={effectiveModal.asset.assetId}>{formatMessage(md.renameDocAssetBody, { assetId: effectiveModal.asset.assetId })}</p>
            <label className="mt-3 block text-xs text-slate-200">
              <span>{md.renameDocAssetLabel}</span>
              <input type="text" autoFocus value={effectiveModal.draftName} onChange={(e) => { const v = e.target.value; setModalState((p) => p?.kind === "rename-doc-asset" ? { ...p, draftName: v, error: null } : p); }} aria-invalid={Boolean(effectiveModal.error)} aria-describedby={effectiveModal.error ? "rename-doc-asset-error" : undefined} className="mt-1.5 w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-400" />
            </label>
            {effectiveModal.error && <p id="rename-doc-asset-error" role="alert" className="mt-1.5 text-[11px] text-red-300">{effectiveModal.error}</p>}
            <p className="mt-2 text-[11px] text-slate-400">{md.renameDocAssetNote}</p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={closeModal} className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800">{dict.common.cancel}</button>
              <button type="submit" className="rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500">{md.renameDocAssetConfirm}</button>
            </div>
          </form>
        )}

        {effectiveModal?.kind === "delete-doc-asset" && (
          <div className="p-5">
            <h2 id="mdpub-dialog-title" className="text-sm font-semibold text-red-300">{md.deleteDocAssetTitle}</h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-300">{formatMessage(md.deleteDocAssetBody, { label: effectiveModal.asset.label, bytes: formatBytes(effectiveModal.asset.bytes) })}</p>
            <p className="mt-1.5 text-[11px] text-slate-400">{md.deleteDocAssetNote}</p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={closeModal} className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800">{dict.common.cancel}</button>
              <button type="button" onClick={async () => { const id = effectiveModal.asset.assetId; closeModal(); await removeAsset(id); }} className="rounded-md bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-red-500">{dict.common.delete}</button>
            </div>
          </div>
        )}

        {effectiveModal?.kind === "badge-autoconvert" && (() => {
          const excludedSet = new Set(effectiveModal.excludedIndices);
          const totalCount = effectiveModal.candidates.length;
          const selectedCount = totalCount - excludedSet.size;
          const applyLabel = excludedSet.size === 0 ? badgeUi.applyAll : badgeUi.applySelected(selectedCount);
          return (
            <div className="p-5">
              <h2 id="mdpub-dialog-title" className="text-sm font-semibold text-white">{badgeUi.title}</h2>
              {totalCount === 0 ? (
                <>
                  <p className="mt-2 text-xs leading-relaxed text-slate-300">{badgeUi.empty}</p>
                  <div className="mt-4 flex justify-end">
                    <button type="button" onClick={closeModal} className="rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-sky-500">
                      {dict.common.close}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{badgeUi.description}</p>
                  <div className="mt-3 max-h-72 space-y-3 overflow-y-auto rounded border border-slate-800 bg-slate-950/70 p-3">
                    {badgeCandidateGroups.map((group) => (
                      <section key={group.keyword}>
                        <h3 className="text-xs font-semibold text-sky-300">{badgeUi.groupCount(group.keyword, group.items.length)}</h3>
                        <ul className="mt-1.5 space-y-1">
                          {group.items.map(({ index, candidate }) => (
                            <li key={`${candidate.start}-${candidate.end}`}>
                              <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs text-slate-200 transition hover:bg-slate-800/70">
                                <input
                                  type="checkbox"
                                  checked={!excludedSet.has(index)}
                                  onChange={() => handleToggleBadgeCandidate(index)}
                                  className="h-3.5 w-3.5 shrink-0 rounded border-slate-600 bg-slate-900 text-sky-500 focus:ring-sky-400"
                                />
                                <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={candidate.snippet}>
                                  {candidate.snippet}
                                </span>
                                <span className="shrink-0 font-mono text-[10px] text-sky-300">→ {candidate.replacement}</span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      </section>
                    ))}
                  </div>
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-400">{badgeUi.selectedSummary(selectedCount, totalCount)}</span>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={closeModal} className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-slate-800">
                        {dict.common.cancel}
                      </button>
                      <button
                        type="button"
                        disabled={selectedCount === 0}
                        onClick={handleApplyBadgeAutoconvert}
                        className="rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {applyLabel}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          );
        })()}
        {effectiveModal?.kind === "about" && (() => {
          const commitSha = process.env.NEXT_PUBLIC_COMMIT_SHA?.trim() ?? "";
          return (
          <div className="p-5">
            <h2
              id="mdpub-dialog-title"
              className="text-sm font-semibold text-white"
            >
              {md.aboutTitle}
            </h2>
            <div className="mt-2.5 flex items-baseline gap-2">
              <span className="text-sm font-semibold text-slate-100">
                Skopos Publisher
              </span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-sky-300">
                {APP_VERSION}
                {commitSha && (
                  <>
                    {" ("}
                    <a
                      href={`https://github.com/takeume2/skopos-publisher/commit/${encodeURIComponent(commitSha)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline decoration-sky-400/50 underline-offset-2 transition hover:text-sky-200 hover:decoration-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                    >
                      {commitSha}
                    </a>
                    {")"}
                  </>
                )}
              </span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-300">
              {md.aboutDescription}
            </p>
            <ul className="mt-3 space-y-1.5">
              {[
                {
                  href: "https://publisher.skopos-project.workers.dev/",
                  label: md.aboutOfficialWebsite,
                },
                {
                  href: "https://github.com/takeume2/skopos-publisher",
                  label: md.aboutGithubRepo,
                },
                {
                  href: "https://github.com/takeume2/skopos-publisher/blob/main/docs/markdown-guide.md",
                  label: md.aboutMarkdownGuide,
                },
              ].map((link) => (
                <li key={link.href}>
                  <a
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs text-sky-400 transition hover:text-sky-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    <span>{link.label}</span>
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={closeModal}
                className="rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              >
                {dict.common.close}
              </button>
            </div>
          </div>
          );
        })()}
      </dialog>
      </div>
    </I18nProvider>
  );
}