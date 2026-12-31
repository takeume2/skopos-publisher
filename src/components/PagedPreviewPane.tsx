"use client";

import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  Grid,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldAlert,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { isFileDragEvent } from "@/lib/editor-drop";
import { parseMarkdownDocument } from "@/lib/frontmatter";
import {
  compileMarkdownToHtml,
  preCompositeCoverImages,
  resolveAssetSrc,
  type PreCompositedCoverImages,
} from "@/lib/markdown";
import {
  buildPagedMediaCss,
  buildPreviewPageVisibilityCss,
  shouldEnablePageVisibilityCulling,
} from "@/lib/paged-css";
import {
  computeUnifiedPageNumbers,
  type PageNumberingConfig,
  type ZonePageKind,
} from "@/lib/page-numbering";
import {
  capturePreviewScrollSnapshot,
  detectCurrentPage,
  escapeCssId,
  restorePreviewScrollSnapshot,
} from "@/lib/preview-scroll";
import type { UnresolvedAssetRef } from "@/lib/unresolved-assets";
import type { Locale } from "@/lib/i18n";
import type { LayoutMode } from "@/hooks/useIndexedDbStorage";
import type { DocumentFrontmatter } from "@/types/document";
import { useI18n } from "./I18nProvider";

export interface RenderForPrintResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
}

export interface PagedPreviewPaneHandle {
  isUpToDate: () => boolean;
  renderNow: () => Promise<RenderForPrintResult>;
}

interface RenderSnapshot {
  documentId: string | null | undefined;
  markdown: string;
  assets: Record<string, string>;
  assetRestoreNonce: number;
  locale: Locale;
}

function isSameRenderSnapshot(
  a: RenderSnapshot | null,
  b: RenderSnapshot
): boolean {
  if (!a) return false;
  return (
    a.documentId === b.documentId &&
    a.markdown === b.markdown &&
    a.assets === b.assets &&
    a.assetRestoreNonce === b.assetRestoreNonce &&
    a.locale === b.locale
  );
}

interface PagedPreviewPaneProps {
  ref?: React.Ref<PagedPreviewPaneHandle>;
  documentId?: string | null;
  markdown: string;
  frontmatter: DocumentFrontmatter;
  assets: Record<string, string>;
  autoUpdate: boolean;
  onToggleAutoUpdate: (value: boolean) => void;
  showMarginGuides: boolean;
  onToggleMarginGuides: (value: boolean) => void;
  layoutMode: LayoutMode;
  onLayoutModeChange: (mode: LayoutMode) => void;
  unresolvedAssets?: UnresolvedAssetRef[];
  onDropFileOnPlaceholder?: (assetKey: string, file: File) => void | Promise<void>;
  onDropFilesOnPreview?: (files: File[]) => void | Promise<void>;
  restoreProgress?: { processed: number; total: number } | null;
  restoreNotice?: string | null;
  onDismissRestoreNotice?: () => void;
  assetRestoreNonce?: number;
  suspendAutoRender?: boolean;
  headerRightExtra?: React.ReactNode;
}

interface PagedLayoutInstance {
  element?: HTMLElement;
  bounds?: DOMRect;
  parentBounds?: DOMRect;
  gap?: number;
}

interface PagedPageInstance {
  name?: string;
  width?: number;
  height?: number;
  element?: HTMLElement;
  pagebox?: HTMLElement;
  area?: HTMLElement;
  startToken?: PagedBreakTokenLike | null;
  endToken?: PagedBreakTokenLike | null;
}

interface PagedHookLike {
  register?: (...fns: Array<(...args: never[]) => unknown>) => void;
}

interface PagedBreakTokenLike {
  node?: Node | null;
  offset?: number;
}

interface DestroyablePreviewer {
  chunker?: {
    source?: Node | null;
    stop?: () => void;
    destroy?: () => void;
    on?: (event: string, fn: (...args: never[]) => unknown) => void;
    hooks?: {
      beforePageLayout?: PagedHookLike;
      onPageLayout?: PagedHookLike;
      renderNode?: PagedHookLike;
      onOverflow?: PagedHookLike;
      beforeRenderResult?: PagedHookLike;
      afterPageLayout?: PagedHookLike;
    };
  };
  polisher?: {
    destroy?: () => void;
  };
}

const SINGLE_PAGE_NAMED_CLASSES = [
  "pagedjs_cover_page",
  "pagedjs_chapter_page",
  "pagedjs_backcover_page",
] as const;

const GRID_FLUSH_NAMED_PAGE_CLASSES = [
  ...SINGLE_PAGE_NAMED_CLASSES,
  "pagedjs_toc_page",
  "pagedjs_frontmatter_page",
] as const;

const PROGRAMMATIC_SCROLL_IDLE_MS = 150;

export const BASE_PREVIEW_DEBOUNCE_MS = 800;
export const MAX_PREVIEW_DEBOUNCE_MS = 2000;

const LONG_MARKDOWN_THRESHOLDS: ReadonlyArray<{
  minLength: number;
  extraMs: number;
}> = [
  { minLength: 50_000, extraMs: 1200 },
  { minLength: 25_000, extraMs: 800 },
  { minLength: 10_000, extraMs: 400 },
];

const SLOW_RENDER_THRESHOLDS: ReadonlyArray<{
  minDurationMs: number;
  extraMs: number;
}> = [
  { minDurationMs: 1200, extraMs: 1200 },
  { minDurationMs: 700, extraMs: 800 },
  { minDurationMs: 300, extraMs: 400 },
];

export function computePreviewDebounceMs(
  markdownLength: number,
  lastRenderDurationMs: number
): number {
  const safeLength =
    Number.isFinite(markdownLength) && markdownLength > 0 ? markdownLength : 0;
  const safeDuration =
    Number.isFinite(lastRenderDurationMs) && lastRenderDurationMs > 0
      ? lastRenderDurationMs
      : 0;

  let lengthExtraMs = 0;
  for (const tier of LONG_MARKDOWN_THRESHOLDS) {
    if (safeLength >= tier.minLength) {
      lengthExtraMs = tier.extraMs;
      break;
    }
  }

  let durationExtraMs = 0;
  for (const tier of SLOW_RENDER_THRESHOLDS) {
    if (safeDuration >= tier.minDurationMs) {
      durationExtraMs = tier.extraMs;
      break;
    }
  }

  return Math.min(
    MAX_PREVIEW_DEBOUNCE_MS,
    BASE_PREVIEW_DEBOUNCE_MS + lengthExtraMs + durationExtraMs
  );
}

const MANUAL_SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

function parsePageInputValue(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  return Math.trunc(num);
}

function isSinglePageNamedPage(pageEl: Element | null | undefined): boolean {
  if (!pageEl) return false;
  return SINGLE_PAGE_NAMED_CLASSES.some((cls) => pageEl.classList.contains(cls));
}

export function needsNamedPageGridFlush(
  pageEl: Element | null | undefined
): boolean {
  if (!pageEl) return false;
  return GRID_FLUSH_NAMED_PAGE_CLASSES.some((cls) =>
    pageEl.classList.contains(cls)
  );
}

function flushNamedPageGridLayout(
  pageEl: Element | null | undefined,
  pagebox?: HTMLElement | null
) {
  if (!needsNamedPageGridFlush(pageEl)) return;
  const targetPagebox =
    pagebox ?? pageEl?.querySelector<HTMLElement>(".pagedjs_pagebox");
  if (!targetPagebox) return;

  // Blink (Chrome 158 等) で親要素の --pagedjs-margin-* 変更後に .pagedjs_pagebox の
  // CSS Grid トラック（22mm/18mm → 0px）が再計算されないケースを確実に解消する
  const prevDisplay = targetPagebox.style.display;
  targetPagebox.style.display = "none";
  void targetPagebox.offsetHeight;
  targetPagebox.style.display = prevDisplay;
}

function applyInitialNamedPageClass(
  page: PagedPageInstance | undefined,
  content: DocumentFragment | Element | undefined,
  breakToken: unknown
) {
  const pageEl = page?.element;
  if (!pageEl || breakToken || !content) return;
  if (pageEl.classList.contains("pagedjs_named_page")) return;

  // <article class="doc-root"><section class="doc-cover" data-page="cover"> のように
  // ルート要素直下に名前付きページ要素がある場合、Paged.js の beforePageLayout は
  // 1 ページ目で data-page を見落とすため事前にクラスを付与する
  const rootEl = "firstElementChild" in content ? content.firstElementChild : null;
  let candidate: Element | null = rootEl;
  let firstNamedEl: Element | null = null;
  for (let depth = 0; depth < 3 && candidate; depth++) {
    if (candidate.hasAttribute("data-page")) {
      firstNamedEl = candidate;
      break;
    }
    candidate = candidate.firstElementChild;
  }
  const named = firstNamedEl?.getAttribute("data-page")?.trim();
  if (!named) return;

  page.name = named;
  pageEl.classList.add("pagedjs_named_page");
  pageEl.classList.add(`pagedjs_${named}_page`);
  pageEl.classList.add(`pagedjs_${named}_first_page`);
}

function syncNamedPageAreaBeforeLayout(page?: PagedPageInstance) {
  const pageEl = page?.element;
  const area = page?.area;
  if (!pageEl || !area || !needsNamedPageGridFlush(pageEl)) return;

  flushNamedPageGridLayout(pageEl, page.pagebox);

  const size = area.getBoundingClientRect();
  if (size.width <= 0 || size.height <= 0) return;

  const roundedWidth = Math.round(size.width);
  const roundedHeight = Math.round(size.height);
  area.style.columnWidth = `${roundedWidth}px`;
  page.width = roundedWidth;
  page.height = roundedHeight;
}

function syncNamedPageLayoutMetrics(layout?: PagedLayoutInstance) {
  const area = layout?.element;
  if (!area) return;

  const pageEl = area.closest(".pagedjs_page");
  if (!needsNamedPageGridFlush(pageEl)) return;

  flushNamedPageGridLayout(pageEl);

  const size = area.getBoundingClientRect();
  if (size.width <= 0 || size.height <= 0) return;

  area.style.columnWidth = `${Math.round(size.width)}px`;
  layout.bounds = size;

  const offsetParent = area.offsetParent as HTMLElement | null;
  if (offsetParent) {
    const parentBounds = offsetParent.getBoundingClientRect();
    layout.parentBounds = parentBounds;
    const gap = Number.parseFloat(window.getComputedStyle(area).columnGap);
    if (Number.isFinite(gap) && gap > 0) {
      layout.gap = gap - (size.left - parentBounds.left);
    } else {
      layout.gap = 0;
    }
  }
}

function findDirectColgroup(tableEl: Element): Element | null {
  for (const child of Array.from(tableEl.children)) {
    if (child.tagName === "COLGROUP") {
      return child;
    }
  }
  return null;
}

function findDirectThead(tableEl: Element): Element | null {
  for (const child of Array.from(tableEl.children)) {
    if (child.tagName === "THEAD") {
      return child;
    }
  }
  return null;
}

function hasDirectTableRow(sectionEl: Element): boolean {
  for (const child of Array.from(sectionEl.children)) {
    if (child.tagName === "TR") {
      return true;
    }
  }
  return false;
}

function hasDirectNonHeaderRow(tableEl: Element): boolean {
  for (const child of Array.from(tableEl.children)) {
    if (child.tagName === "TBODY" || child.tagName === "TFOOT") {
      if (hasDirectTableRow(child)) {
        return true;
      }
    } else if (child.tagName === "TR") {
      return true;
    }
  }
  return false;
}

function findMatchingSourceTable(
  sourceEl: Element | null,
  splitFromRef: string | null
): Element | null {
  const firstCandidate = sourceEl?.closest("table") ?? null;
  if (!firstCandidate) return null;

  const trimmedRef = splitFromRef?.trim() || "";
  if (!trimmedRef) return firstCandidate;

  let candidate: Element | null = firstCandidate;
  while (candidate) {
    if (candidate.getAttribute("data-ref") === trimmedRef) {
      return candidate;
    }
    candidate = candidate.parentElement?.closest("table") ?? null;
  }

  return firstCandidate.hasAttribute("data-ref") ? null : firstCandidate;
}

const REPEATED_THEAD_STRIP_ATTRS = [
  "data-ref",
  "id",
  "data-split-from",
  "data-split-to",
  "data-split-original",
  "data-break-before",
  "data-break-after",
  "data-previous-break-after",
  "data-next-break-before",
  "data-last-split-element",
] as const;

function stripRepeatedHeaderAttributes(rootEl: Element) {
  for (const attr of REPEATED_THEAD_STRIP_ATTRS) {
    rootEl.removeAttribute(attr);
  }
  rootEl.querySelectorAll("*").forEach((el) => {
    for (const attr of REPEATED_THEAD_STRIP_ATTRS) {
      el.removeAttribute(attr);
    }
  });
}

function insertTheadIntoTable(tableEl: Element, theadEl: Element) {
  let insertBeforeNode: Element | null = null;
  for (const child of Array.from(tableEl.children)) {
    if (child.tagName !== "CAPTION" && child.tagName !== "COLGROUP") {
      insertBeforeNode = child;
      break;
    }
  }
  tableEl.insertBefore(theadEl, insertBeforeNode);
}

function getDirectTableRows(tableEl: Element): Element[] {
  const rows: Element[] = [];
  for (const child of Array.from(tableEl.children)) {
    if (
      child.tagName === "THEAD" ||
      child.tagName === "TBODY" ||
      child.tagName === "TFOOT"
    ) {
      for (const row of Array.from(child.children)) {
        if (row.tagName === "TR") {
          rows.push(row);
        }
      }
    } else if (child.tagName === "TR") {
      rows.push(child);
    }
  }
  return rows;
}

function measureTableColumnWidthsPercent(tableEl: Element): number[] | null {
  const rows = getDirectTableRows(tableEl);
  let targetCells: Element[] | null = null;

  for (const row of rows) {
    const cells = Array.from(row.children).filter(
      (cell) => cell.tagName === "TH" || cell.tagName === "TD"
    );
    if (cells.length === 0) continue;

    const hasColSpan = cells.some((cell) => {
      const span = Number.parseInt(cell.getAttribute("colspan") ?? "1", 10);
      return Number.isFinite(span) && span > 1;
    });
    if (!hasColSpan) {
      targetCells = cells;
      break;
    }
  }

  if (!targetCells) return null;

  const widthsPx = targetCells.map((cell) => cell.getBoundingClientRect().width);
  if (widthsPx.some((w) => !Number.isFinite(w) || w <= 0)) {
    return null;
  }

  const totalWidth = widthsPx.reduce((sum, w) => sum + w, 0);
  if (!Number.isFinite(totalWidth) || totalWidth <= 0) {
    return null;
  }

  let accumulated = 0;
  return widthsPx.map((w, idx) => {
    if (idx === widthsPx.length - 1) {
      return Number(Math.max(0, 100 - accumulated).toFixed(4));
    }
    const pct = Number(((w / totalWidth) * 100).toFixed(4));
    accumulated += pct;
    return pct;
  });
}

function captureSplitTableColumnWidths(
  pageElement: Element | null | undefined,
  breakToken: PagedBreakTokenLike | null | undefined,
  capturedWidths: Map<string, number[]>
) {
  const breakNode = breakToken?.node;
  if (!pageElement || !breakNode) return;

  const breakEl =
    breakNode instanceof Element ? breakNode : breakNode.parentElement;
  let sourceTable: Element | null = breakEl?.closest("table") ?? null;

  while (sourceTable) {
    const tableRef = sourceTable.getAttribute("data-ref");
    if (
      tableRef &&
      !capturedWidths.has(tableRef) &&
      !findDirectColgroup(sourceTable)
    ) {
      const renderedTable = Array.from(pageElement.querySelectorAll("table")).find(
        (table) =>
          table.getAttribute("data-ref") === tableRef ||
          table.getAttribute("data-split-from") === tableRef
      );
      if (renderedTable) {
        const widths = measureTableColumnWidthsPercent(renderedTable);
        if (widths && widths.length > 0) {
          capturedWidths.set(tableRef, widths);
        }
      }
    }
    sourceTable = sourceTable.parentElement?.closest("table") ?? null;
  }
}

function syncSplitTableColgroup(
  clone: Node,
  sourceNode: Node,
  capturedWidths: Map<string, number[]>
) {
  const renderedEl = clone instanceof Element ? clone : clone.parentElement;
  const renderedTable = renderedEl?.closest("table[data-split-from]");
  if (!renderedTable) return;
  if (findDirectColgroup(renderedTable)) return;

  const sourceEl =
    sourceNode instanceof Element ? sourceNode : sourceNode.parentElement;
  const sourceTable = findMatchingSourceTable(
    sourceEl,
    renderedTable.getAttribute("data-split-from")
  );
  const sourceColgroup = sourceTable ? findDirectColgroup(sourceTable) : null;

  if (sourceColgroup) {
    const colgroupClone = sourceColgroup.cloneNode(true) as Element;
    colgroupClone.removeAttribute("data-ref");
    colgroupClone.querySelectorAll("[data-ref]").forEach((el) => {
      el.removeAttribute("data-ref");
    });
    renderedTable.insertBefore(colgroupClone, renderedTable.firstChild);
    return;
  }

  const tableRef =
    renderedTable.getAttribute("data-split-from") ||
    sourceTable?.getAttribute("data-ref");
  const widths = tableRef ? capturedWidths.get(tableRef) : undefined;
  if (!widths || widths.length === 0) return;

  const doc = renderedTable.ownerDocument;
  const colgroup = doc.createElement("colgroup");
  for (const pct of widths) {
    const col = doc.createElement("col");
    col.style.width = `${pct}%`;
    colgroup.appendChild(col);
  }
  renderedTable.insertBefore(colgroup, renderedTable.firstChild);
  renderedTable.classList.add("doc-table-fixed-cols");
  if (renderedTable instanceof HTMLElement) {
    renderedTable.style.tableLayout = "fixed";
  }
}

function syncSplitTableThead(clone: Node, sourceNode: Node) {
  const renderedEl = clone instanceof Element ? clone : clone.parentElement;
  const sourceEl =
    sourceNode instanceof Element ? sourceNode : sourceNode.parentElement;
  if (!renderedEl || !sourceEl) return;

  let cursorEl: Element | null = renderedEl;
  let renderedTable: Element | null = cursorEl.closest(
    "table[data-split-from]"
  );

  while (renderedTable && cursorEl) {
    if (!findDirectThead(renderedTable)) {
      const renderedRow = cursorEl.closest("tr");
      const hasRenderedBodyRow =
        Boolean(renderedRow && renderedRow.closest("table") === renderedTable) ||
        hasDirectNonHeaderRow(renderedTable);

      if (hasRenderedBodyRow) {
        const sourceTable = findMatchingSourceTable(
          sourceEl,
          renderedTable.getAttribute("data-split-from")
        );
        const sourceThead = sourceTable ? findDirectThead(sourceTable) : null;

        if (
          sourceThead &&
          hasDirectTableRow(sourceThead) &&
          !sourceThead.contains(sourceNode)
        ) {
          const theadClone = sourceThead.cloneNode(true) as Element;
          stripRepeatedHeaderAttributes(theadClone);
          theadClone.setAttribute("data-repeated-thead", "true");
          insertTheadIntoTable(renderedTable, theadClone);
        }
      }
    }

    cursorEl = renderedTable.parentElement;
    renderedTable = cursorEl?.closest("table[data-split-from]") ?? null;
  }
}

function cleanupOrphanedRepeatedTableHeaders(
  pageElement: Element | null | undefined
) {
  if (!pageElement) return;
  const repeatedTheads = pageElement.querySelectorAll(
    'table[data-split-from] > thead[data-repeated-thead="true"]'
  );
  repeatedTheads.forEach((thead) => {
    const tableEl = thead.parentElement;
    if (tableEl && !hasDirectNonHeaderRow(tableEl)) {
      thead.remove();
    }
  });
}

const COLUMN_OVERFLOW_TOLERANCE_PX = 1;

function hasMeaningfulContent(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent ?? "").trim().length > 0;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as Element;
  return (
    (el.textContent ?? "").trim().length > 0 ||
    el.matches("img, svg, hr, canvas, video, table") ||
    Boolean(el.querySelector("img, svg, hr, canvas, video, table"))
  );
}

function hasPrecedingSiblingContent(node: Node): boolean {
  for (let prev = node.previousSibling; prev; prev = prev.previousSibling) {
    if (hasMeaningfulContent(prev)) return true;
  }
  return false;
}

function hasPrecedingVisibleContent(container: Element, target: Element): boolean {
  for (let cursor: Node | null = target; cursor && cursor !== container; cursor = cursor.parentNode) {
    if (hasPrecedingSiblingContent(cursor)) return true;
  }
  return false;
}

function isListItemOverflowingColumn(li: Element, contentRect: DOMRect): boolean {
  const rect = li.getBoundingClientRect();
  if (!Number.isFinite(rect.left) || !Number.isFinite(rect.right) || rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  if (rect.left >= contentRect.right - COLUMN_OVERFLOW_TOLERANCE_PX) return true;
  if (
    rect.right > contentRect.right + COLUMN_OVERFLOW_TOLERANCE_PX &&
    !li.querySelector("li") &&
    typeof li.getClientRects === "function"
  ) {
    return Array.from(li.getClientRects()).some(
      (f) => f.width > 0 && f.height > 0 && f.left >= contentRect.right - COLUMN_OVERFLOW_TOLERANCE_PX
    );
  }
  return false;
}

function findSourceNodeByRef(sourceRoot: Node | null | undefined, ref: string): Element | null {
  if (!sourceRoot || !ref) return null;
  if (sourceRoot instanceof Element && sourceRoot.getAttribute("data-ref") === ref) {
    return sourceRoot;
  }
  if ("querySelector" in sourceRoot && typeof (sourceRoot as ParentNode).querySelector === "function") {
    return (sourceRoot as ParentNode).querySelector(`[data-ref="${escapeCssContent(ref)}"]`);
  }
  return null;
}

function isListElement(el: Element | null | undefined): el is Element {
  return el?.tagName === "OL" || el?.tagName === "UL";
}

function findFirstColumnOverflowListItem(container: Element, area: Element): Element | null {
  const contentRect = area.getBoundingClientRect();
  if (!Number.isFinite(contentRect.width) || !Number.isFinite(contentRect.right) || contentRect.width <= 0) {
    return null;
  }
  for (const li of Array.from(container.querySelectorAll("li"))) {
    if (!li.closest("table") && isListItemOverflowingColumn(li, contentRect)) {
      return li;
    }
  }
  return null;
}

function isStartTokenAtOrInside(startNode: Node | null | undefined, candidate: Node): boolean {
  if (!startNode) return false;
  return startNode === candidate || (candidate instanceof Element && candidate.contains(startNode));
}

function matchesStartTokenRef(startNode: Node | null | undefined, renderedEl: Element): boolean {
  const targetRef = renderedEl.getAttribute("data-ref")?.trim();
  if (!startNode || !targetRef) return false;
  let cursor: Element | null = startNode instanceof Element ? startNode : startNode.parentElement;
  while (cursor) {
    if (cursor.getAttribute("data-ref")?.trim() === targetRef) return true;
    cursor = cursor.parentElement;
  }
  return false;
}

function shouldLiftToParentList(firstOverflowLi: Element): boolean {
  const parentList = firstOverflowLi.parentElement;
  return (
    isListElement(parentList) &&
    !hasPrecedingSiblingContent(firstOverflowLi) &&
    !parentList.hasAttribute("data-split-from") &&
    parentList.hasAttribute("data-ref")
  );
}

function createColumnOverflowListRange(
  rendered: HTMLElement | null | undefined,
  layout: PagedLayoutInstance | null | undefined,
  startToken?: PagedBreakTokenLike | null
): Range | undefined {
  const area = layout?.element;
  if (!rendered || !area || !rendered.lastChild) return undefined;
  if (isSinglePageNamedPage(area.closest(".pagedjs_page"))) return undefined;

  const firstOverflowLi = findFirstColumnOverflowListItem(rendered, area);
  if (!firstOverflowLi || !firstOverflowLi.getAttribute("data-ref")?.trim()) return undefined;
  if (!hasPrecedingVisibleContent(area, firstOverflowLi)) return undefined;

  const rangeStartNode = shouldLiftToParentList(firstOverflowLi)
    ? firstOverflowLi.parentElement!
    : firstOverflowLi;
  const startNode = startToken?.node;
  if (matchesStartTokenRef(startNode, firstOverflowLi) || matchesStartTokenRef(startNode, rangeStartNode)) {
    return undefined;
  }

  const range = rendered.ownerDocument.createRange();
  range.setStartBefore(rangeStartNode);
  range.setEndAfter(rendered.lastChild);
  return range;
}

// Paged.js 0.4.3 の改ページ分割後にリスト項目 (<li>) がページ右外の次カラムへ押し出されて
// クリップ消失する不具合 (#327) を防ぐため、Chunker の tokens 登録前 (beforeRenderResult) に
// 溢れた <li> を現在ページから除去し、次ページの breakToken を該当項目へ巻き戻す
export function reclaimColumnOverflowListItems(
  pageElement: Element | null | undefined,
  page: PagedPageInstance | null | undefined,
  breakToken: PagedBreakTokenLike | null | undefined,
  chunker?: { source?: Node | null } | null
): boolean {
  if (!pageElement || !breakToken?.node || isSinglePageNamedPage(pageElement)) return false;
  const area = page?.area ?? pageElement.querySelector<HTMLElement>(".pagedjs_page_content");
  if (!area) return false;

  const firstOverflowLi = findFirstColumnOverflowListItem(area, area);
  const liRef = firstOverflowLi?.getAttribute("data-ref")?.trim();
  if (!firstOverflowLi || !liRef || !hasPrecedingVisibleContent(area, firstOverflowLi)) return false;

  const sourceRoot = breakToken.node.getRootNode?.() ?? chunker?.source ?? null;
  const sourceLi = findSourceNodeByRef(sourceRoot, liRef) ?? findSourceNodeByRef(chunker?.source, liRef);
  if (!sourceLi) return false;

  const startNode = page?.startToken?.node;
  if (isStartTokenAtOrInside(startNode, sourceLi)) return false;

  const breakPos = sourceLi === breakToken.node ? 0 : sourceLi.compareDocumentPosition(breakToken.node);
  const isBeforeOrSameBreak =
    sourceLi === breakToken.node ||
    ((breakPos & Node.DOCUMENT_POSITION_DISCONNECTED) === 0 &&
      (breakPos & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
  if (!isBeforeOrSameBreak) return false;

  const targetBreakNode: Node =
    shouldLiftToParentList(firstOverflowLi) &&
    !sourceLi.previousElementSibling &&
    isListElement(sourceLi.parentElement) &&
    sourceLi.parentElement.hasAttribute("data-ref")
      ? sourceLi.parentElement
      : sourceLi;
  if (isStartTokenAtOrInside(startNode, targetBreakNode)) return false;

  const ancestors: Element[] = [];
  for (let cursor: Node | null = firstOverflowLi; cursor && cursor !== area; ) {
    const parent: Node | null = cursor.parentNode;
    for (let sibling = cursor.nextSibling; sibling; ) {
      const next = sibling.nextSibling;
      sibling.parentNode?.removeChild(sibling);
      sibling = next;
    }
    if (cursor === firstOverflowLi) {
      parent?.removeChild(cursor);
    } else if (cursor instanceof Element) {
      ancestors.push(cursor);
    }
    cursor = parent;
  }

  for (const ancestor of ancestors) {
    if (!Array.from(ancestor.childNodes).some(hasMeaningfulContent)) {
      ancestor.parentNode?.removeChild(ancestor);
      continue;
    }
    const ancestorRef = ancestor.getAttribute("data-ref")?.trim();
    if (ancestorRef && !ancestor.hasAttribute("data-split-to")) {
      ancestor.setAttribute("data-split-to", ancestorRef);
      if (!ancestor.hasAttribute("data-split-from")) {
        ancestor.setAttribute("data-split-original", "true");
      }
    }
  }

  breakToken.node = targetBreakNode;
  breakToken.offset = 0;
  if (page && page.endToken && page.endToken !== breakToken) {
    page.endToken.node = targetBreakNode;
    page.endToken.offset = 0;
  }
  return true;
}

function registerNamedPageMetricsHooks(previewer: DestroyablePreviewer) {
  const chunker = previewer.chunker;
  const hooks = chunker?.hooks;
  if (!chunker || !hooks) return;

  const capturedSplitTableWidths = new Map<string, number[]>();
  const layoutStartTokens = new WeakMap<PagedLayoutInstance, PagedBreakTokenLike | null>();

  hooks.beforePageLayout?.register?.(
    (
      page: PagedPageInstance,
      content: DocumentFragment | Element,
      breakToken: unknown
    ) => {
      applyInitialNamedPageClass(page, content, breakToken);
    }
  );

  // Chunker の "page" イベントは AtPage.beforePageLayout 完了後かつ page.layout() (new Layout) 実行前に発火するため、
  // ここで Grid 再計算と columnWidth 同期を行うことで renderTo の bounds 引数にも正しい全幅・全高が渡る
  chunker.on?.("page", (page: PagedPageInstance) => {
    syncNamedPageAreaBeforeLayout(page);
  });

  hooks.onPageLayout?.register?.(
    (
      _wrapper: HTMLElement,
      breakToken: PagedBreakTokenLike | null | undefined,
      layout: PagedLayoutInstance
    ) => {
      if (layout) layoutStartTokens.set(layout, breakToken ?? null);
      syncNamedPageLayoutMetrics(layout);
    }
  );

  hooks.renderNode?.register?.(
    (clone: Node, sourceNode: Node, layout: PagedLayoutInstance) => {
      syncSplitTableColgroup(clone, sourceNode, capturedSplitTableWidths);
      syncSplitTableThead(clone, sourceNode);
      if (
        sourceNode instanceof Element &&
        sourceNode.hasAttribute("data-page")
      ) {
        syncNamedPageLayoutMetrics(layout);
      }
    }
  );

  // Chunker.layout() が breakToken.toJSON(true) を重複検出配列 tokens へ登録する前に
  // 溢れた <li> を回収して breakToken を巻き戻す (#327)
  hooks.beforeRenderResult?.register?.(
    (
      breakToken: PagedBreakTokenLike | undefined,
      wrapper: HTMLElement | undefined,
      layout: PagedLayoutInstance | undefined
    ) => {
      const area =
        layout?.element ??
        wrapper?.closest<HTMLElement>(".pagedjs_page_content") ??
        (wrapper?.parentElement instanceof HTMLElement
          ? wrapper.parentElement
          : undefined);
      const pageElement = area?.closest(".pagedjs_page") ?? undefined;
      reclaimColumnOverflowListItems(
        pageElement,
        {
          element: pageElement instanceof HTMLElement ? pageElement : undefined,
          area,
          startToken: layout ? layoutStartTokens.get(layout) ?? null : null,
        },
        breakToken,
        chunker
      );
    }
  );

  hooks.afterPageLayout?.register?.(
    (
      pageElement: Element,
      _page: PagedPageInstance,
      breakToken: PagedBreakTokenLike
    ) => {
      cleanupOrphanedRepeatedTableHeaders(pageElement);
      captureSplitTableColumnWidths(
        pageElement,
        breakToken,
        capturedSplitTableWidths
      );
    }
  );

  // 表紙・章扉・裏表紙は単一ページ固定（overflow: hidden）のため、万一ブラウザ固有の
  // サブピクセル／計測ズレで overflow が報告されても複数ページ分割・反復ループを抑止する。
  // 通常ページで Paged.js が溢れた <li> を見落とした場合 (#327) はここで Range を補完する。
  hooks.onOverflow?.register?.(
    (
      overflow: Range | undefined,
      rendered: HTMLElement,
      _bounds: DOMRect,
      layout: PagedLayoutInstance
    ) => {
      const pageEl = layout?.element?.closest(".pagedjs_page");
      if (overflow) {
        if (isSinglePageNamedPage(pageEl)) {
          return null;
        }
        return undefined;
      }
      return createColumnOverflowListRange(
        rendered,
        layout,
        layout ? layoutStartTokens.get(layout) ?? null : null
      );
    }
  );
}

function escapeCssContent(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", " ")
    .replaceAll("\n", " ")
    .replace(/<\/style/gi, "<\\/style");
}

async function yieldToMain(): Promise<void> {
  const globalScheduler = (
    globalThis as typeof globalThis & {
      scheduler?: { yield?: () => Promise<void> };
    }
  ).scheduler;
  if (typeof globalScheduler?.yield === "function") {
    await globalScheduler.yield();
    return;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function classifyPageKind(pageEl: HTMLElement): ZonePageKind {
  if (
    pageEl.classList.contains("pagedjs_cover_page") ||
    pageEl.querySelector(".doc-cover")
  ) {
    return "cover";
  }
  if (
    pageEl.classList.contains("pagedjs_backcover_page") ||
    pageEl.querySelector(".doc-backcover")
  ) {
    return "backcover";
  }
  if (
    pageEl.classList.contains("pagedjs_zone-front_page") ||
    pageEl.classList.contains("pagedjs_toc_page") ||
    pageEl.classList.contains("pagedjs_frontmatter_page") ||
    pageEl.querySelector(
      '.doc-zone-front, .doc-toc, .doc-frontmatter, [data-doc-zone="front"]'
    )
  ) {
    return "front";
  }
  if (
    pageEl.classList.contains("pagedjs_zone-back_page") ||
    pageEl.querySelector('.doc-zone-back, [data-doc-zone="back"]')
  ) {
    return "back";
  }
  return "main";
}

function isChapterCoverPage(pageEl: HTMLElement): boolean {
  return (
    pageEl.classList.contains("pagedjs_chapter_page") ||
    Boolean(pageEl.querySelector(".doc-chapter-cover"))
  );
}

const KATEX_OVERFLOW_TOLERANCE_PX = 0.5;
const KATEX_SCALE_SAFETY_MARGIN = 0.985;
const MIN_KATEX_FONT_SCALE = 0.35;
const MIN_KATEX_TRANSFORM_SCALE = 0.1;
const KATEX_DEFAULT_FONT_SIZE_EM = 1.21;

export function computeKatexDisplayScale(
  availableWidth: number,
  contentWidth: number
): number {
  if (
    !Number.isFinite(availableWidth) ||
    !Number.isFinite(contentWidth) ||
    availableWidth <= 0 ||
    contentWidth <= 0
  ) {
    return 1;
  }
  if (contentWidth <= availableWidth + KATEX_OVERFLOW_TOLERANCE_PX) {
    return 1;
  }
  const rawScale = (availableWidth / contentWidth) * KATEX_SCALE_SAFETY_MARGIN;
  return Math.min(1, Math.max(MIN_KATEX_FONT_SCALE, rawScale));
}

function measureKatexContentWidth(
  displayEl: HTMLElement,
  katexEl: HTMLElement,
  katexHtml: HTMLElement | null
): number {
  const target = katexHtml ?? katexEl;
  let contentWidth = target.scrollWidth;

  if (katexHtml && katexHtml.children.length > 0) {
    const containerRect = displayEl.getBoundingClientRect();
    if (containerRect.width > 0) {
      let minLeft = Infinity;
      let maxRight = -Infinity;
      for (const child of Array.from(katexHtml.children)) {
        if (!(child instanceof HTMLElement)) continue;
        const rect = child.getBoundingClientRect();
        if (rect.width <= 0) continue;
        if (rect.left < minLeft) minLeft = rect.left;
        if (rect.right > maxRight) maxRight = rect.right;
      }
      if (Number.isFinite(minLeft) && Number.isFinite(maxRight)) {
        contentWidth = Math.max(
          contentWidth,
          maxRight - minLeft,
          maxRight - containerRect.left
        );
      }
    }
  }

  return contentWidth;
}

export function fitWideKatexDisplays(rootContainer: ParentNode): void {
  const displayEls = rootContainer.querySelectorAll<HTMLElement>(".katex-display");
  if (!displayEls.length) return;

  displayEls.forEach((displayEl) => {
    const katexEl =
      Array.from(displayEl.children).find(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && child.classList.contains("katex")
      ) ?? displayEl.querySelector<HTMLElement>(".katex");
    if (!katexEl) return;

    const katexHtml =
      Array.from(katexEl.children).find(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && child.classList.contains("katex-html")
      ) ?? null;

    if (displayEl.hasAttribute("data-katex-fitted")) {
      katexEl.style.fontSize = "";
      katexEl.style.display = "";
      katexEl.style.transformOrigin = "";
      katexEl.style.transform = "";
      displayEl.style.textAlign = "";
      displayEl.removeAttribute("data-katex-fitted");
    }

    const availableWidth =
      displayEl.clientWidth || displayEl.getBoundingClientRect().width;
    if (!Number.isFinite(availableWidth) || availableWidth <= 0) return;

    const contentWidth = measureKatexContentWidth(displayEl, katexEl, katexHtml);
    const scale = computeKatexDisplayScale(availableWidth, contentWidth);
    if (scale >= 1) return;

    const parsedFontSize = Number.parseFloat(
      window.getComputedStyle(katexEl).fontSize
    );
    const hasPixelBaseFont =
      Number.isFinite(parsedFontSize) && parsedFontSize > 0;
    const applyFontScale = (nextScale: number) => {
      katexEl.style.fontSize = hasPixelBaseFont
        ? `${(parsedFontSize * nextScale).toFixed(2)}px`
        : `${(KATEX_DEFAULT_FONT_SIZE_EM * nextScale).toFixed(4)}em`;
    };

    applyFontScale(scale);
    displayEl.setAttribute("data-katex-fitted", "true");

    let afterWidth = measureKatexContentWidth(displayEl, katexEl, katexHtml);
    if (
      afterWidth > availableWidth + KATEX_OVERFLOW_TOLERANCE_PX &&
      afterWidth < contentWidth - 1 &&
      scale > MIN_KATEX_FONT_SCALE
    ) {
      const refinedScale = Math.max(
        MIN_KATEX_FONT_SCALE,
        scale * (availableWidth / afterWidth) * KATEX_SCALE_SAFETY_MARGIN
      );
      applyFontScale(refinedScale);
      afterWidth = measureKatexContentWidth(displayEl, katexEl, katexHtml);
    }

    if (afterWidth > availableWidth + KATEX_OVERFLOW_TOLERANCE_PX) {
      const transformScale = Math.min(
        1,
        Math.max(
          MIN_KATEX_TRANSFORM_SCALE,
          (availableWidth / afterWidth) * KATEX_SCALE_SAFETY_MARGIN
        )
      );
      displayEl.style.textAlign = "left";
      katexEl.style.display = "inline-block";
      katexEl.style.transformOrigin = "left center";
      katexEl.style.transform = `scale(${transformScale.toFixed(4)})`;
    }
  });
}

export function applyBodyPageNumbers(
  rootContainer: HTMLElement,
  renderId: number,
  config: PageNumberingConfig
): HTMLStyleElement | null {
  const pages = Array.from(
    rootContainer.querySelectorAll<HTMLElement>(".pagedjs_page")
  );
  if (!pages.length) return null;

  const renderScopeEl =
    rootContainer.querySelector<HTMLElement>(".pagedjs_pages") ??
    (rootContainer.firstElementChild as HTMLElement | null);
  if (renderScopeEl) {
    renderScopeEl.setAttribute("data-paged-render", String(renderId));
  }

  const pageInfoMap = new Map(
    computeUnifiedPageNumbers(pages.map(classifyPageKind), config).map(
      (info, i) => [pages[i], info]
    )
  );

  const tocNumNodes = rootContainer.querySelectorAll<HTMLElement>(
    ".toc-page-num[data-target-id]"
  );
  tocNumNodes.forEach((numEl) => {
    const targetId = numEl.getAttribute("data-target-id");
    if (!targetId) return;
    const targetEl = rootContainer.querySelector<HTMLElement>(
      `#${escapeCssId(targetId)}`
    );
    const targetPage = targetEl?.closest<HTMLElement>(".pagedjs_page");
    const info = targetPage ? pageInfoMap.get(targetPage) : undefined;
    if (info?.label) {
      numEl.textContent = info.label;
    } else if (info) {
      numEl.textContent = "";
    } else if (targetPage) {
      const idx = pages.indexOf(targetPage);
      if (idx >= 0) numEl.textContent = String(idx + 1);
    }
  });

  const overrideRules: string[] = [];
  const scopePrefix = renderScopeEl ? `[data-paged-render="${renderId}"] ` : "";

  pageInfoMap.forEach((info, pageEl) => {
    if (!pageEl.id) return;
    if (isChapterCoverPage(pageEl)) return;
    const shouldClearMainPlaceholder = !info.label && info.kind === "main";
    if (!info.label && !shouldClearMainPlaceholder) return;
    const pageNum = info.label ?? "";
    const totalPages = info.totalLabel ?? "";
    const replaceTokens = (text: string): string => {
      if (shouldClearMainPlaceholder) {
        return text
          .replace(/\s*\/\s*__MD_PAGES__|__MD_PAGES__\s*\/\s*/g, "")
          .replaceAll("__MD_PAGE__", "")
          .replaceAll("__MD_PAGES__", "")
          .replace(/^\s*[-|/·•]+\s*|\s*[-|/·•]+\s*$/g, "")
          .trim();
      }
      return text
        .replaceAll("__MD_PAGE__", pageNum)
        .replaceAll("__MD_PAGES__", totalPages);
    };

    const marginBoxes = pageEl.querySelectorAll<HTMLElement>(
      ".pagedjs_margin-content"
    );

    marginBoxes.forEach((contentEl) => {
      const rawText = contentEl.textContent || "";
      const hasTokenInText =
        rawText.includes("__MD_PAGE__") || rawText.includes("__MD_PAGES__");

      if (hasTokenInText) {
        contentEl.textContent = replaceTokens(rawText);
      }

      const afterContent = window
        .getComputedStyle(contentEl, "::after")
        .getPropertyValue("content");
      const hasTokenInAfter =
        afterContent.includes("__MD_PAGE__") ||
        afterContent.includes("__MD_PAGES__");

      if (hasTokenInAfter) {
        const cleaned = afterContent.replace(/^["']|["']$/g, "");
        const replaced = replaceTokens(cleaned);

        const parentMargin = contentEl.parentElement;
        if (parentMargin) {
          const marginClass = Array.from(parentMargin.classList).find((c) =>
            c.startsWith("pagedjs_margin-")
          );
          if (marginClass) {
            overrideRules.push(
              `${scopePrefix}#${escapeCssId(pageEl.id)} .${marginClass} > .pagedjs_margin-content::after { content: "${escapeCssContent(replaced)}" !important; }`
            );
          }
        }
      }
    });
  });

  if (overrideRules.length > 0) {
    const styleEl = document.createElement("style");
    styleEl.setAttribute("data-pagedjs-inserted-styles", "true");
    styleEl.setAttribute("data-paged-render-override", String(renderId));
    styleEl.textContent = overrideRules.join("\n");
    return styleEl;
  }

  return null;
}

function destroyPreviewerSafely(previewer: DestroyablePreviewer | null) {
  if (!previewer) return;
  try {
    previewer.chunker?.stop?.();
  } catch {
    // ignore stop errors from partially initialized chunker
  }
  try {
    previewer.polisher?.destroy?.();
  } catch {
    // ignore cleanup errors from partially initialized previewer
  }
}

function extractDroppedFiles(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) return [];
  if (dataTransfer.files && dataTransfer.files.length > 0) {
    return Array.from(dataTransfer.files);
  }
  if (dataTransfer.items && dataTransfer.items.length > 0) {
    const out: File[] = [];
    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) out.push(file);
      }
    }
    return out;
  }
  return [];
}

interface CachedCoverComposite {
  src: string;
  overlayMode: string;
  pageSize: string;
  orientation: string;
  dataUrl: string;
}

interface CoverCompositeCache {
  cover: CachedCoverComposite | null;
  backCover: CachedCoverComposite | null;
}

async function resolvePreviewCoverComposites(
  fm: DocumentFrontmatter,
  assets: Record<string, string>,
  cache: CoverCompositeCache
): Promise<PreCompositedCoverImages> {
  const overlayMode =
    fm.cover_overlay === "dark-fade" || fm.cover_overlay === "none" || fm.cover_overlay === "none-dark"
      ? fm.cover_overlay
      : "light-fade";
  if (overlayMode === "none" || overlayMode === "none-dark") return {};

  const pageSize = String(fm.page_size || "A4");
  const orientation = String(fm.orientation || "portrait");
  const coverSrc = fm.cover && fm.cover_image.trim() ? resolveAssetSrc(fm.cover_image, assets) : "";
  const backCoverSrc = fm.back_cover && fm.back_cover_image.trim() ? resolveAssetSrc(fm.back_cover_image, assets) : "";
  const hit = (entry: CachedCoverComposite | null, src: string) =>
    Boolean(entry && src && entry.src === src && entry.overlayMode === overlayMode && entry.pageSize === pageSize && entry.orientation === orientation);

  const result: PreCompositedCoverImages = {};
  const needCover = Boolean(coverSrc) && !hit(cache.cover, coverSrc);
  const needBackCover = Boolean(backCoverSrc) && !hit(cache.backCover, backCoverSrc);
  if (coverSrc && !needCover && cache.cover) result.cover = cache.cover.dataUrl;
  if (backCoverSrc && !needBackCover && cache.backCover) result.backCover = cache.backCover.dataUrl;
  if (!needCover && !needBackCover) return result;

  const rendered = await preCompositeCoverImages({ ...fm, cover: needCover, back_cover: needBackCover }, assets);
  if (needCover && rendered.cover) {
    cache.cover = { src: coverSrc, overlayMode, pageSize, orientation, dataUrl: rendered.cover };
    result.cover = rendered.cover;
  }
  if (needBackCover && rendered.backCover) {
    cache.backCover = { src: backCoverSrc, overlayMode, pageSize, orientation, dataUrl: rendered.backCover };
    result.backCover = rendered.backCover;
  }
  return result;
}

export const PagedPreviewPane = React.memo(function PagedPreviewPane({
  ref,
  documentId,
  markdown,
  frontmatter,
  assets,
  autoUpdate,
  onToggleAutoUpdate,
  showMarginGuides,
  onToggleMarginGuides,
  layoutMode,
  onLayoutModeChange,
  unresolvedAssets = [],
  onDropFileOnPlaceholder,
  onDropFilesOnPreview,
  restoreProgress = null,
  restoreNotice = null,
  onDismissRestoreNotice,
  assetRestoreNonce = 0,
  suspendAutoRender = false,
  headerRightExtra,
}: PagedPreviewPaneProps) {
  const { locale, dict, format } = useI18n();
  const pv = dict.preview;
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const previewHostRef = useRef<HTMLDivElement>(null);
  const measureHostRef = useRef<HTMLDivElement>(null);
  const activePreviewerRef = useRef<DestroyablePreviewer | null>(null);
  const inFlightPreviewerRef = useRef<DestroyablePreviewer | null>(null);
  const activeOverrideStyleRef = useRef<HTMLStyleElement | null>(null);
  const lastCommittedDocIdRef = useRef<string | null | undefined>(documentId);
  const lastRestoreNonceRef = useRef<number>(assetRestoreNonce);
  const committedSnapshotRef = useRef<RenderSnapshot | null>(null);
  const inFlightRenderRef = useRef<{
    renderId: number;
    snapshot: RenderSnapshot;
    promise: Promise<RenderForPrintResult>;
  } | null>(null);
  const currentSnapshotRef = useRef<RenderSnapshot>({
    documentId,
    markdown,
    assets,
    assetRestoreNonce,
    locale,
  });
  currentSnapshotRef.current = {
    documentId,
    markdown,
    assets,
    assetRestoreNonce,
    locale,
  };
  const dragDepthRef = useRef<number>(0);
  const activeDropTargetRef = useRef<HTMLElement | null>(null);
  const placeholderFileInputRef = useRef<HTMLInputElement>(null);
  const pendingPlaceholderAssetKeyRef = useRef<string | null>(null);
  const coverCompositeCacheRef = useRef<CoverCompositeCache>({
    cover: null,
    backCover: null,
  });
  const renderIdRef = useRef(0);

  useEffect(() => {
    const styleEl = document.createElement("style");
    styleEl.setAttribute("data-paged-preview-visibility", "true");
    styleEl.textContent = buildPreviewPageVisibilityCss(
      frontmatter.page_size,
      frontmatter.orientation
    );
    document.head.appendChild(styleEl);
    return () => {
      styleEl.remove();
    };
  }, [frontmatter.page_size, frontmatter.orientation]);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRenderDurationMsRef = useRef<number>(0);
  const programmaticScrollTargetRef = useRef<number | null>(null);
  const programmaticScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const hasMountedRef = useRef<boolean>(false);
  const wasSuspendedRef = useRef<boolean>(suspendAutoRender);

  const clearProgrammaticScroll = useCallback(() => {
    programmaticScrollTargetRef.current = null;
    if (programmaticScrollTimerRef.current) {
      clearTimeout(programmaticScrollTimerRef.current);
      programmaticScrollTimerRef.current = null;
    }
  }, []);

  const scheduleProgrammaticScrollClear = useCallback(() => {
    if (programmaticScrollTimerRef.current) {
      clearTimeout(programmaticScrollTimerRef.current);
    }
    programmaticScrollTimerRef.current = setTimeout(() => {
      programmaticScrollTargetRef.current = null;
      programmaticScrollTimerRef.current = null;
    }, PROGRAMMATIC_SCROLL_IDLE_MS);
  }, []);

  const [zoom, setZoom] = useState<number>(85);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageInput, setPageInput] = useState<string>("1");
  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState<boolean>(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("debug") === "true") {
      document.body.classList.add("debug-layout");
    }
    return () => {
      document.body.classList.remove("debug-layout");
    };
  }, []);

  const cleanupPagedStyles = useCallback(() => {
    committedSnapshotRef.current = null;
    inFlightRenderRef.current = null;
    coverCompositeCacheRef.current = { cover: null, backCover: null };
    lastRenderDurationMsRef.current = 0;
    activeOverrideStyleRef.current?.remove();
    activeOverrideStyleRef.current = null;

    if (inFlightPreviewerRef.current) {
      try {
        inFlightPreviewerRef.current.chunker?.stop?.();
      } catch {
        // ignore stop errors
      }
      inFlightPreviewerRef.current = null;
    }

    destroyPreviewerSafely(activePreviewerRef.current);
    activePreviewerRef.current = null;

    const insertedStyles = document.querySelectorAll(
      "style[data-pagedjs-inserted-styles]"
    );
    insertedStyles.forEach((el) => el.remove());

    if (measureHostRef.current) {
      measureHostRef.current.innerHTML = "";
    }
    if (previewHostRef.current) {
      previewHostRef.current.classList.remove("is-page-visibility-auto");
      previewHostRef.current.innerHTML = "";
    }
  }, []);

  const renderDocument = useCallback(
    (
      sourceMarkdown: string,
      targetDocumentId?: string | null
    ): Promise<RenderForPrintResult> => {
      const host = previewHostRef.current;
      const measureHost = measureHostRef.current;
      if (!host || !measureHost) {
        return Promise.resolve({
          ok: false,
          error: pv.notInitializedError,
        });
      }

      const currentRenderId = ++renderIdRef.current;
      const snapshot: RenderSnapshot = {
        documentId: targetDocumentId,
        markdown: sourceMarkdown,
        assets,
        assetRestoreNonce: currentSnapshotRef.current.assetRestoreNonce,
        locale,
      };
      if (inFlightPreviewerRef.current) {
        try {
          inFlightPreviewerRef.current.chunker?.stop?.();
        } catch {
          // ignore stop errors from superseded chunker
        }
        inFlightPreviewerRef.current = null;
      }
      setIsRendering(true);
      setRenderError(null);

      const run = async (): Promise<RenderForPrintResult> => {
        let stagingEl: HTMLDivElement | null = null;
        let previewer: DestroyablePreviewer | null = null;
        let nextOverrideStyle: HTMLStyleElement | null = null;
        let committed = false;

        const discardStaging = () => {
          nextOverrideStyle?.remove();
          nextOverrideStyle = null;
          if (previewer && inFlightPreviewerRef.current === previewer) {
            inFlightPreviewerRef.current = null;
          }
          destroyPreviewerSafely(previewer);
          previewer = null;
          stagingEl?.remove();
          stagingEl = null;
        };

        try {
          if (document.fonts?.ready) {
            await document.fonts.ready;
          }

          if (currentRenderId !== renderIdRef.current) {
            return { ok: false, cancelled: true };
          }

          const renderStartMs = performance.now();

          const { frontmatter: parsedFm } = parseMarkdownDocument(
            sourceMarkdown,
            { fallbackLang: locale }
          );
          const preCompositedCoverImages = await resolvePreviewCoverComposites(
            parsedFm,
            assets,
            coverCompositeCacheRef.current
          );
          if (currentRenderId !== renderIdRef.current) {
            return { ok: false, cancelled: true };
          }

          const compiled = await compileMarkdownToHtml(sourceMarkdown, assets, {
            locale,
            preCompositedCoverImages,
          });
          await yieldToMain();

          if (currentRenderId !== renderIdRef.current) {
            return { ok: false, cancelled: true };
          }

          const fm = compiled.frontmatter;
          const resolvedLogo = fm.logo ? resolveAssetSrc(fm.logo, assets) : "";
          const resolvedCover =
            preCompositedCoverImages.cover ||
            (fm.cover_image ? resolveAssetSrc(fm.cover_image, assets) : "");
          const resolvedBackCover =
            preCompositedCoverImages.backCover ||
            (fm.back_cover_image
              ? resolveAssetSrc(fm.back_cover_image, assets)
              : "");

          const cssText = buildPagedMediaCss(fm, {
            logoUrl: resolvedLogo || undefined,
            coverImageUrl: resolvedCover || undefined,
            backCoverImageUrl: resolvedBackCover || undefined,
          }, { locale, zones: compiled.zones, zoneNumbering: fm.zone_page_numbering });

          const { Previewer } = await import("pagedjs");

          if (currentRenderId !== renderIdRef.current) {
            return { ok: false, cancelled: true };
          }

          stagingEl = document.createElement("div");
          stagingEl.setAttribute("data-paged-staging", String(currentRenderId));
          measureHost.appendChild(stagingEl);

          const nextPreviewer = new Previewer();
          registerNamedPageMetricsHooks(
            nextPreviewer as unknown as DestroyablePreviewer
          );
          previewer = nextPreviewer;
          inFlightPreviewerRef.current = nextPreviewer;

          const flow = await nextPreviewer.preview(
            compiled.html,
            [{ "paged-media.css": cssText }],
            stagingEl
          );

          if (inFlightPreviewerRef.current === nextPreviewer) {
            inFlightPreviewerRef.current = null;
          }

          if (currentRenderId !== renderIdRef.current) {
            discardStaging();
            return { ok: false, cancelled: true };
          }

          await yieldToMain();
          if (currentRenderId !== renderIdRef.current) {
            discardStaging();
            return { ok: false, cancelled: true };
          }

          fitWideKatexDisplays(stagingEl);
          nextOverrideStyle = applyBodyPageNumbers(stagingEl, currentRenderId, fm);

          const scrollContainer = scrollContainerRef.current;
          const isDocumentChanged =
            targetDocumentId !== undefined &&
            lastCommittedDocIdRef.current !== undefined &&
            lastCommittedDocIdRef.current !== targetDocumentId;

          const scrollSnapshot =
            !isDocumentChanged && scrollContainer
              ? capturePreviewScrollSnapshot(scrollContainer, host)
              : null;

          // 同一同期処理内でスタイル・DOM・スクロール位置を一括差し替え（ちらつき防止）
          activeOverrideStyleRef.current?.remove();
          destroyPreviewerSafely(activePreviewerRef.current);

          if (nextOverrideStyle) {
            document.head.appendChild(nextOverrideStyle);
          }

          activePreviewerRef.current = nextPreviewer;
          activeOverrideStyleRef.current = nextOverrideStyle;
          lastCommittedDocIdRef.current = targetDocumentId;

          const pageCount =
            flow?.total ?? stagingEl.querySelectorAll(".pagedjs_page").length;
          host.classList.toggle(
            "is-page-visibility-auto",
            shouldEnablePageVisibilityCulling(pageCount)
          );

          host.replaceChildren(...Array.from(stagingEl.childNodes));
          stagingEl.remove();
          stagingEl = null;
          committed = true;
          committedSnapshotRef.current = snapshot;
          lastRenderDurationMsRef.current = Math.max(
            0,
            performance.now() - renderStartMs
          );

          setTotalPages(pageCount);

          let restoredPage = 1;
          if (scrollContainer) {
            if (isDocumentChanged) {
              scrollContainer.scrollTop = 0;
              scrollContainer.scrollLeft = 0;
              restoredPage = 1;
            } else if (scrollSnapshot) {
              restoredPage = restorePreviewScrollSnapshot(
                scrollContainer,
                host,
                scrollSnapshot
              );
            }
          }

          const clampedPage = Math.min(
            Math.max(1, restoredPage),
            Math.max(1, pageCount)
          );
          clearProgrammaticScroll();
          setCurrentPage(clampedPage);
          setPageInput(String(clampedPage));
          return { ok: true };
        } catch (err) {
          if (!committed) {
            discardStaging();
          }
          if (currentRenderId !== renderIdRef.current) {
            return { ok: false, cancelled: true };
          }
          console.error("Paged.js rendering error:", err);
          const message =
            err instanceof Error ? err.message : pv.renderErrorFallback;
          setRenderError(message);
          return { ok: false, error: message };
        } finally {
          if (!committed) {
            discardStaging();
          }
          if (inFlightRenderRef.current?.renderId === currentRenderId) {
            inFlightRenderRef.current = null;
          }
          if (currentRenderId === renderIdRef.current) {
            setIsRendering(false);
          }
        }
      };

      const promise = run();
      inFlightRenderRef.current = {
        renderId: currentRenderId,
        snapshot,
        promise,
      };
      return promise;
    },
    [
      assets,
      clearProgrammaticScroll,
      locale,
      pv.notInitializedError,
      pv.renderErrorFallback,
    ]
  );

  useImperativeHandle(
    ref,
    () => ({
      isUpToDate: () => {
        const host = previewHostRef.current;
        if (!host || !host.querySelector(".pagedjs_page")) {
          return false;
        }
        if (inFlightRenderRef.current || debounceTimerRef.current) {
          return false;
        }
        return isSameRenderSnapshot(
          committedSnapshotRef.current,
          currentSnapshotRef.current
        );
      },
      renderNow: () => {
        const current = currentSnapshotRef.current;
        const host = previewHostRef.current;
        if (
          host?.querySelector(".pagedjs_page") &&
          !inFlightRenderRef.current &&
          !debounceTimerRef.current &&
          isSameRenderSnapshot(committedSnapshotRef.current, current)
        ) {
          return Promise.resolve({ ok: true });
        }

        const inFlight = inFlightRenderRef.current;
        if (inFlight && isSameRenderSnapshot(inFlight.snapshot, current)) {
          return inFlight.promise;
        }

        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        return renderDocument(current.markdown, current.documentId);
      },
    }),
    [renderDocument]
  );

  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    if (suspendAutoRender) {
      wasSuspendedRef.current = true;
      return;
    }

    const resumedFromSuspend = wasSuspendedRef.current;
    wasSuspendedRef.current = false;

    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      void renderDocument(markdown, documentId);
      return;
    }

    if (resumedFromSuspend) {
      if (
        !isSameRenderSnapshot(
          committedSnapshotRef.current,
          currentSnapshotRef.current
        )
      ) {
        void renderDocument(markdown, documentId);
      }
      return;
    }

    if (!autoUpdate) return;

    const effectiveLastDurationMs =
      documentId === lastCommittedDocIdRef.current
        ? lastRenderDurationMsRef.current
        : 0;
    const debounceMs = computePreviewDebounceMs(
      markdown.length,
      effectiveLastDurationMs
    );

    debounceTimerRef.current = setTimeout(() => {
      void renderDocument(markdown, documentId);
    }, debounceMs);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [
    documentId,
    markdown,
    assets,
    autoUpdate,
    suspendAutoRender,
    frontmatter.confidential_mode,
    frontmatter.confidential_label,
    frontmatter.recipient,
    frontmatter.cover_image,
    frontmatter.cover_overlay,
    frontmatter.back_cover_image,
    frontmatter.frontmatter_page_number,
    frontmatter.page_number_mode,
    frontmatter.body_page_start,
    frontmatter.zone_page_numbering,
    renderDocument,
  ]);

  useEffect(() => {
    if (
      !suspendAutoRender &&
      assetRestoreNonce > 0 &&
      assetRestoreNonce !== lastRestoreNonceRef.current
    ) {
      lastRestoreNonceRef.current = assetRestoreNonce;
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      void renderDocument(markdown, documentId);
    }
  }, [assetRestoreNonce, documentId, markdown, renderDocument, suspendAutoRender]);

  useEffect(() => {
    return () => {
      hasMountedRef.current = false;
      renderIdRef.current++;
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      cleanupPagedStyles();
    };
  }, [cleanupPagedStyles]);

  const clearPlaceholderHighlight = useCallback(() => {
    if (activeDropTargetRef.current) {
      activeDropTargetRef.current.classList.remove("is-drop-target");
      activeDropTargetRef.current = null;
    }
  }, []);

  const handlePreviewDragEnter = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!isFileDragEvent(e.dataTransfer)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsDraggingFiles(true);
    },
    []
  );

  const handlePreviewDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!isFileDragEvent(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";

      const itemCount =
        e.dataTransfer.items?.length || e.dataTransfer.files?.length || 0;
      const targetEl = e.target as HTMLElement | null;
      const placeholderEl =
        itemCount <= 1
          ? targetEl?.closest<HTMLElement>("[data-asset-key]") ?? null
          : null;

      if (activeDropTargetRef.current !== placeholderEl) {
        clearPlaceholderHighlight();
        if (placeholderEl) {
          placeholderEl.classList.add("is-drop-target");
          activeDropTargetRef.current = placeholderEl;
        }
      }
    },
    [clearPlaceholderHighlight]
  );

  const handlePreviewDragLeave = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!isFileDragEvent(e.dataTransfer)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDraggingFiles(false);
        clearPlaceholderHighlight();
      }
    },
    [clearPlaceholderHighlight]
  );

  const handlePreviewDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!isFileDragEvent(e.dataTransfer)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
      clearPlaceholderHighlight();

      const files = extractDroppedFiles(e.dataTransfer);
      if (files.length === 0) return;

      const targetEl = e.target as HTMLElement | null;
      const placeholderEl = targetEl?.closest<HTMLElement>("[data-asset-key]");
      const targetAssetKey =
        placeholderEl?.getAttribute("data-asset-key")?.trim() || "";

      if (targetAssetKey && files.length === 1 && onDropFileOnPlaceholder) {
        void onDropFileOnPlaceholder(targetAssetKey, files[0]);
        return;
      }

      if (onDropFilesOnPreview) {
        void onDropFilesOnPreview(files);
      }
    },
    [
      clearPlaceholderHighlight,
      onDropFileOnPlaceholder,
      onDropFilesOnPreview,
    ]
  );

  const handlePreviewClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!onDropFileOnPlaceholder) return;
      const targetEl =
        e.target instanceof Element
          ? e.target
          : e.target instanceof Node
            ? e.target.parentElement
            : null;
      const placeholderEl = targetEl?.closest<HTMLElement>("[data-asset-key]");
      const targetAssetKey =
        placeholderEl?.getAttribute("data-asset-key")?.trim() || "";
      if (!targetAssetKey) return;

      const input = placeholderFileInputRef.current;
      if (!input) return;

      pendingPlaceholderAssetKeyRef.current = targetAssetKey;
      input.value = "";
      input.click();
    },
    [onDropFileOnPlaceholder]
  );

  const handlePlaceholderFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      const assetKey = pendingPlaceholderAssetKeyRef.current;
      pendingPlaceholderAssetKeyRef.current = null;
      e.target.value = "";
      if (!file || !assetKey || !onDropFileOnPlaceholder) return;
      void onDropFileOnPlaceholder(assetKey, file);
    },
    [onDropFileOnPlaceholder]
  );

  const handleManualRender = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    renderDocument(markdown, documentId);
  }, [documentId, markdown, renderDocument]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const handleScrollEnd = () => {
      clearProgrammaticScroll();
    };

    const handleUserScrollIntent = () => {
      if (programmaticScrollTargetRef.current !== null) {
        clearProgrammaticScroll();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        programmaticScrollTargetRef.current !== null &&
        MANUAL_SCROLL_KEYS.has(e.key)
      ) {
        clearProgrammaticScroll();
      }
    };

    container.addEventListener("scrollend", handleScrollEnd);
    container.addEventListener("wheel", handleUserScrollIntent, {
      passive: true,
    });
    container.addEventListener("touchstart", handleUserScrollIntent, {
      passive: true,
    });
    container.addEventListener("pointerdown", handleUserScrollIntent, {
      passive: true,
    });
    container.addEventListener("keydown", handleKeyDown);

    return () => {
      container.removeEventListener("scrollend", handleScrollEnd);
      container.removeEventListener("wheel", handleUserScrollIntent);
      container.removeEventListener("touchstart", handleUserScrollIntent);
      container.removeEventListener("pointerdown", handleUserScrollIntent);
      container.removeEventListener("keydown", handleKeyDown);
      clearProgrammaticScroll();
    };
  }, [clearProgrammaticScroll]);

  const scrollToPage = useCallback(
    (targetPage: number) => {
      if (!Number.isFinite(targetPage)) return;
      const host = previewHostRef.current;
      if (!host) return;
      const pages = host.querySelectorAll<HTMLElement>(".pagedjs_page");
      if (!pages.length) return;

      const clamped = Math.min(Math.max(1, Math.trunc(targetPage)), pages.length);
      const targetEl = pages[clamped - 1];
      if (targetEl) {
        programmaticScrollTargetRef.current = clamped;
        scheduleProgrammaticScrollClear();
        if (typeof targetEl.scrollIntoView === "function") {
          targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        setCurrentPage(clamped);
        setPageInput(String(clamped));
      }
    },
    [scheduleProgrammaticScrollClear]
  );

  const handleScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    const host = previewHostRef.current;
    if (!container || !host) return;

    const pages = host.querySelectorAll<HTMLElement>(".pagedjs_page");
    if (!pages.length) return;

    const detected = detectCurrentPage(container, host);
    const pendingTarget = programmaticScrollTargetRef.current;
    if (pendingTarget !== null) {
      const targetEl = pages[pendingTarget - 1];
      const containerHeight = container.getBoundingClientRect().height;
      const targetHeight = targetEl ? targetEl.getBoundingClientRect().height : 0;
      const canSettleOnTarget =
        detected === pendingTarget &&
        (containerHeight <= 0 || targetHeight >= containerHeight / 3);

      if (canSettleOnTarget) {
        clearProgrammaticScroll();
      } else {
        scheduleProgrammaticScrollClear();
        return;
      }
    }

    setCurrentPage(detected);
    setPageInput(String(detected));
  }, [clearProgrammaticScroll, scheduleProgrammaticScrollClear]);

  const handleFitWidth = useCallback(() => {
    const container = scrollContainerRef.current;
    const host = previewHostRef.current;
    if (!container || !host) return;

    const firstPage = host.querySelector<HTMLElement>(".pagedjs_page");
    if (!firstPage) return;

    const pageWidth = firstPage.offsetWidth;
    if (!pageWidth) return;

    const availableWidth = container.clientWidth - 64;
    const divisor = layoutMode === "spread" ? pageWidth * 2 + 14 : pageWidth;
    const ratio = Math.floor((availableWidth / divisor) * 100);
    setZoom(Math.min(200, Math.max(50, ratio)));
  }, [layoutMode]);

  const handleFitPage = useCallback(() => {
    const container = scrollContainerRef.current;
    const host = previewHostRef.current;
    if (!container || !host) return;

    const firstPage = host.querySelector<HTMLElement>(".pagedjs_page");
    if (!firstPage) return;

    const pageWidth = firstPage.offsetWidth;
    const pageHeight = firstPage.offsetHeight;
    if (!pageWidth || !pageHeight) return;

    const availW = container.clientWidth - 64;
    const availH = container.clientHeight - 64;
    const targetW = layoutMode === "spread" ? pageWidth * 2 + 14 : pageWidth;

    const ratioW = availW / targetW;
    const ratioH = availH / pageHeight;
    const ratio = Math.floor(Math.min(ratioW, ratioH) * 100);
    setZoom(Math.min(200, Math.max(50, ratio)));
  }, [layoutMode]);

  const handlePageInputSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const num = parsePageInputValue(pageInput);
    if (num !== null) {
      scrollToPage(num);
    } else {
      setPageInput(String(currentPage));
    }
  };

  return (
    <div className="print-preview-pane preview-pane-container flex h-full min-h-0 flex-col bg-zinc-800">
      <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(50, z - 10))}
            title={pv.zoomOutTitle}
            aria-label={pv.zoomOutAria}
            className="rounded p-1 text-zinc-300 hover:bg-zinc-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>

          <input
            type="range"
            aria-label={pv.zoomRangeAria}
            min={50}
            max={200}
            step={5}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            className="h-1.5 w-20 cursor-pointer accent-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          />

          <button
            type="button"
            onClick={() => setZoom(100)}
            title={pv.zoomResetTitle}
            className="min-w-[44px] rounded bg-zinc-800 px-1.5 py-0.5 text-center font-mono tabular-nums text-[11px] hover:bg-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            {zoom}%
          </button>

          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(200, z + 10))}
            title={pv.zoomInTitle}
            aria-label={pv.zoomInAria}
            className="rounded p-1 text-zinc-300 hover:bg-zinc-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>

          <div className="mx-1 h-4 w-px bg-zinc-700" />

          <button
            type="button"
            onClick={handleFitWidth}
            title={pv.fitWidthTitle}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <Maximize2 className="h-3 w-3" />
            <span className="preview-cq-label">{pv.fitWidth}</span>
          </button>

          <button
            type="button"
            onClick={handleFitPage}
            title={pv.fitPageTitle}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <Minimize2 className="h-3 w-3" />
            <span className="preview-cq-label">{pv.fitPage}</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label={pv.layoutGroupAria}
            className="flex items-center rounded border border-zinc-700 bg-zinc-950 p-0.5"
          >
            <button
              type="button"
              aria-pressed={layoutMode === "single"}
              onClick={() => onLayoutModeChange("single")}
              title={pv.layoutSingleTitle}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                layoutMode === "single"
                  ? "bg-zinc-800 text-white"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <FileText className="h-3 w-3" />
              <span>{pv.layoutSingle}</span>
            </button>
            <button
              type="button"
              aria-pressed={layoutMode === "spread"}
              onClick={() => onLayoutModeChange("spread")}
              title={pv.layoutSpreadTitle}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                layoutMode === "spread"
                  ? "bg-zinc-800 text-white"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <BookOpen className="h-3 w-3" />
              <span>{pv.layoutSpread}</span>
            </button>
          </div>

          <form
            onSubmit={handlePageInputSubmit}
            className="flex items-center gap-1"
          >
            <button
              type="button"
              disabled={currentPage <= 1}
              aria-label={pv.prevPageAria}
              onClick={() => scrollToPage(currentPage - 1)}
              className="rounded p-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <input
              type="text"
              inputMode="numeric"
              aria-label={pv.pageNumberAria}
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={() => {
                const num = parsePageInputValue(pageInput);
                if (num !== null && num >= 1) {
                  if (num !== currentPage) {
                    scrollToPage(num);
                  } else {
                    setPageInput(String(currentPage));
                  }
                } else {
                  setPageInput(String(currentPage));
                }
              }}
              className="w-10 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5 text-center font-mono tabular-nums text-[11px] text-white focus-visible:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            />
            <span className="tabular-nums text-[11px] text-zinc-400">
              {format(pv.totalPagesSuffix, { total: totalPages })}
            </span>
            <button
              type="button"
              disabled={currentPage >= totalPages}
              aria-label={pv.nextPageAria}
              onClick={() => scrollToPage(currentPage + 1)}
              className="rounded p-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>

        <div className="flex items-center gap-2">
          {frontmatter.confidential_mode === "strict" && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
              <ShieldAlert className="h-3 w-3" />
              <span>
                {format(pv.watermarkPrefix, {
                  label: frontmatter.confidential_label || "CONFIDENTIAL",
                })}
              </span>
            </span>
          )}

          <button
            type="button"
            aria-pressed={showMarginGuides}
            onClick={() => onToggleMarginGuides(!showMarginGuides)}
            title={pv.marginGuidesTitle}
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
              showMarginGuides
                ? "border-sky-500/60 bg-sky-500/15 text-sky-300"
                : "border-zinc-700 bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
            }`}
          >
            <Grid className="h-3 w-3" />
            <span className="preview-cq-label">{pv.marginGuides}</span>
          </button>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-300">
            <input
              type="checkbox"
              checked={autoUpdate}
              onChange={(e) => onToggleAutoUpdate(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-zinc-600 bg-zinc-900 accent-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            />
            <span>{pv.autoUpdate}</span>
          </label>

          <button
            type="button"
            onClick={handleManualRender}
            disabled={isRendering}
            className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-700 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            {isRendering ? (
              <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none text-sky-400" />
            ) : (
              <RefreshCw className="h-3 w-3" />
            )}
            <span>{pv.rerender}</span>
          </button>

          {headerRightExtra}
        </div>
      </div>

      {unresolvedAssets.length > 0 && (
        <div
          role="status"
          className="no-print flex items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-950/75 px-3 py-1.5 text-[11px] text-amber-200"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span className="truncate">
              {onDropFilesOnPreview || onDropFileOnPlaceholder
                ? format(pv.unresolvedBannerInteractive, {
                    count: unresolvedAssets.length,
                  })
                : format(pv.unresolvedBannerReadonly, {
                    count: unresolvedAssets.length,
                  })}
            </span>
          </div>
        </div>
      )}

      {restoreNotice && (
        <div
          role="status"
          aria-live="polite"
          className="no-print flex items-center justify-between gap-2 border-b border-emerald-600/40 bg-emerald-950/75 px-3 py-1.5 text-[11px] text-emerald-200"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span className="truncate">{restoreNotice}</span>
          </div>
          {onDismissRestoreNotice && (
            <button
              type="button"
              onClick={onDismissRestoreNotice}
              aria-label={pv.dismissRestoreNoticeAria}
              className="rounded px-1.5 py-0.5 text-emerald-300 hover:bg-emerald-900/60 hover:text-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              ×
            </button>
          )}
        </div>
      )}

      {renderError && (
        <div
          role="alert"
          className="no-print border-b border-red-800 bg-red-950/80 px-4 py-2 text-xs text-red-200"
        >
          {format(pv.renderErrorPrefix, { error: renderError })}
        </div>
      )}

      <div
        ref={measureHostRef}
        aria-hidden="true"
        inert={true}
        className="paged-measure-host pointer-events-none fixed left-[-99999px] top-0 opacity-0"
        style={{ zoom: 1 }}
      />

      <input
        ref={placeholderFileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={handlePlaceholderFileChange}
      />

      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        onClick={handlePreviewClick}
        onDragEnter={handlePreviewDragEnter}
        onDragOver={handlePreviewDragOver}
        onDragLeave={handlePreviewDragLeave}
        onDrop={handlePreviewDrop}
        className={`print-scroll-container relative min-h-0 flex-1 overflow-auto [scrollbar-gutter:stable] bg-zinc-800 ${
          isDraggingFiles ? "ring-2 ring-inset ring-sky-400/80" : ""
        }`}
      >
        {isDraggingFiles && (
          <div className="no-print pointer-events-none sticky top-3 z-20 flex justify-center px-4">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/70 bg-slate-900/95 px-3.5 py-1.5 text-xs font-medium text-sky-200 shadow-lg">
              <Upload className="h-3.5 w-3.5 text-sky-400" />
              <span>
                {unresolvedAssets.length > 0
                  ? format(pv.dropToRestoreCount, {
                      count: unresolvedAssets.length,
                    })
                  : pv.dropToMatch}
              </span>
            </div>
          </div>
        )}

        {restoreProgress && (
          <div className="no-print pointer-events-none sticky top-3 z-20 flex justify-end px-4">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/60 bg-slate-900/95 px-3 py-1 text-[11px] tabular-nums text-sky-200 shadow">
              <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none text-sky-400" />
              <span>
                {format(pv.restoringProgress, {
                  processed: restoreProgress.processed,
                  total: restoreProgress.total,
                })}
              </span>
            </div>
          </div>
        )}

        {isRendering && (
          <div className="no-print pointer-events-none sticky top-3 z-10 flex justify-end px-4">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-900/90 px-3 py-1 text-[11px] text-sky-300 shadow">
              <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" />
              <span>{pv.calculatingPagination}</span>
            </div>
          </div>
        )}

        <div className="print-zoom-wrapper" style={{ zoom: zoom / 100 }}>
          <div
            ref={previewHostRef}
            className={`paged-preview-canvas ${
              layoutMode === "spread" ? "layout-spread" : ""
            } ${frontmatter.cover ? "has-cover" : ""} ${
              showMarginGuides ? "show-margin-guides" : ""
            } ${
              shouldEnablePageVisibilityCulling(totalPages)
                ? "is-page-visibility-auto"
                : ""
            }`}
          />
        </div>
      </div>
    </div>
  );
});
