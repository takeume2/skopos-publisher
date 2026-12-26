"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  ListTree,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type {
  DocumentAssetSummary,
  DocumentSummary,
  SharedAssetSummary,
} from "@/hooks/useIndexedDbStorage";
import type {
  HeadingZoneBoundaryIds,
  ZoneBoundaryDirective,
} from "@/lib/document-zones";
import type { OutlineHeading, OutlineHeadingLevelDelta, OutlineSectionMoveTarget } from "@/lib/outline";
import { useI18n } from "./I18nProvider";

export type SharedAssetRole = "logo" | "cover_image" | "back_cover_image";

type SidebarTab = "docs" | "outline" | "assets";
type AssetScope = "shared" | "doc";

const SIDEBAR_TABS: readonly SidebarTab[] = ["docs", "outline", "assets"] as const;
const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/[a-zA-Z0-9.+-]+(?:;[a-zA-Z0-9._-]+=[a-zA-Z0-9._-]+)*(?:;base64)?,/i;
const isSafeImageDataUrl = (value: string): boolean =>
  typeof value === "string" && SAFE_IMAGE_DATA_URL_RE.test(value.trim());

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400";

const OUTLINE_DRAG_MIME = "application/x-skopos-outline-heading";
const ZONE_BOUNDARY_DRAG_MIME = "application/x-skopos-zone-boundary";
const EMPTY_DOC_ASSETS: DocumentAssetSummary[] = [];
const EMPTY_HEADINGS: OutlineHeading[] = [];

type OutlineDropPreview =
  | { position: "before"; headingId: string }
  | { position: "after"; headingId: string }
  | { position: "end" };
type ZoneBoundaryDropTarget = { kind: "heading"; headingId: string } | { kind: "top" } | { kind: "bottom" };

interface DocumentSidebarProps {
  isOpen: boolean;
  activeDocId: string;
  activeFrontmatterAssets: {
    logo: string;
    cover_image: string;
    back_cover_image: string;
  };
  documents: DocumentSummary[];
  sharedAssets: SharedAssetSummary[];
  docAssets?: DocumentAssetSummary[];
  headings?: OutlineHeading[];
  activeHeadingId?: string | null;
  zoneBoundaryHeadingIds?: HeadingZoneBoundaryIds;
  onSelectHeading?: (heading: OutlineHeading) => void;
  onToggleZoneBoundary?: (
    heading: OutlineHeading,
    zone: ZoneBoundaryDirective
  ) => void;
  onShiftHeadingLevel?: (
    heading: OutlineHeading,
    delta: OutlineHeadingLevelDelta
  ) => void;
  onShiftHeadingLevels?: (
    headings: OutlineHeading[],
    delta: OutlineHeadingLevelDelta
  ) => void;
  canMoveSection?: (sourceHeading: OutlineHeading, target: OutlineSectionMoveTarget) => boolean;
  canMoveSections?: (sourceHeadings: OutlineHeading[], target: OutlineSectionMoveTarget) => boolean;
  onMoveSection?: (sourceHeading: OutlineHeading, target: OutlineSectionMoveTarget) => void;
  onMoveSections?: (sourceHeadings: OutlineHeading[], target: OutlineSectionMoveTarget) => void;
  onSelectDocument: (docId: string) => void;
  onCreateDocument: () => void;
  onExportDocument: (docId: string) => void;
  onRequestResetSample?: () => void;
  onRequestDeleteDocument: (doc: DocumentSummary) => void;
  onRequestDeleteAllDocuments: () => void;
  onAddSharedAsset: (file: File) => void;
  onApplySharedAsset: (role: SharedAssetRole, assetId: string) => void;
  onRequestDeleteSharedAsset: (asset: SharedAssetSummary) => void;
  onRequestDeleteAllSharedAssets: () => void;
  onInsertDocAsset?: (asset: DocumentAssetSummary) => void;
  onRequestRenameDocAsset?: (asset: DocumentAssetSummary) => void;
  onRequestDeleteDocAsset?: (asset: DocumentAssetSummary) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function usePreviewDialog(previewDialogRef: React.RefObject<HTMLDialogElement | null>, previewAsset: DocumentAssetSummary | null) {
  useEffect(() => {
    const el = previewDialogRef.current;
    if (!el) return;
    if (previewAsset && !el.open) {
      if (typeof el.showModal === "function") el.showModal();
      else el.setAttribute("open", "");
    } else if (!previewAsset && el.open) {
      if (typeof el.close === "function") el.close();
      else el.removeAttribute("open");
    }
  }, [previewDialogRef, previewAsset]);
}
const createTabKeyDownHandler = (setActiveTab: (tab: SidebarTab) => void, tabRefs: React.RefObject<Record<SidebarTab, HTMLButtonElement | null>>) => (
    e: React.KeyboardEvent<HTMLButtonElement>,
    currentIndex: number
  ) => {
    let nextIndex: number | null = null;
    if (e.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % SIDEBAR_TABS.length;
    } else if (e.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + SIDEBAR_TABS.length) % SIDEBAR_TABS.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = SIDEBAR_TABS.length - 1;
    }
    if (nextIndex === null) return;

    e.preventDefault();
    const nextTab = SIDEBAR_TABS[nextIndex];
    setActiveTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };
function AssetThumbnailButton({ asset, openAssetPreview }: { asset: DocumentAssetSummary; openAssetPreview: (asset: DocumentAssetSummary) => void }) {
  const { dict, format } = useI18n();
  const sb = dict.sidebar;
  return (
    <button
      type="button"
      onClick={() => openAssetPreview(asset)}
      title={sb.previewAssetTitle}
      aria-label={format(sb.previewAssetAria, { label: asset.label })}
      className={`group/thumb relative flex h-10 w-12 shrink-0 items-center justify-center overflow-hidden rounded border border-slate-800 bg-white p-0.5 transition hover:border-sky-500/80 ${FOCUS_RING}`}
    >
      {isSafeImageDataUrl(asset.dataUrl) ? (
        <img src={asset.dataUrl} alt={asset.label} className="h-full w-full object-contain" />
      ) : (
        <ImageIcon className="h-4 w-4 text-slate-400" aria-hidden="true" />
      )}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/55 text-white opacity-0 transition group-hover/thumb:opacity-100"
      >
        <Eye className="h-3.5 w-3.5" />
      </span>
    </button>
  );
}
function useSidebarOutline({ activeDocId, headings = EMPTY_HEADINGS, activeHeadingId = null, zoneBoundaryHeadingIds, onSelectHeading, onToggleZoneBoundary, onShiftHeadingLevel, onShiftHeadingLevels, canMoveSection, canMoveSections, onMoveSection, onMoveSections }: DocumentSidebarProps) {
  const { dict, format } = useI18n();
  const sb = dict.sidebar;
  const [selectedHeadingIds, setSelectedHeadingIds] = useState<string[]>([]);
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null);
  const [draggedHeadingId, setDraggedHeadingId] = useState<string | null>(null);
  const [draggedHeadingIds, setDraggedHeadingIds] = useState<string[]>([]);
  const [dropPreview, setDropPreview] = useState<OutlineDropPreview | null>(null);
  const [draggedZoneBoundary, setDraggedZoneBoundary] = useState<ZoneBoundaryDirective | null>(null);
  const [zoneDropTarget, setZoneDropTarget] = useState<ZoneBoundaryDropTarget | null>(null);
  useEffect(() => { setSelectedHeadingIds([]); setSelectionAnchorId(null); setDraggedHeadingId(null); setDraggedHeadingIds([]); setDropPreview(null); setDraggedZoneBoundary(null); setZoneDropTarget(null); }, [activeDocId]);
  const headingIdSet = new Set(headings.map((h) => h.id));
  const validSelectedHeadingIds = selectedHeadingIds.filter((id) => headingIdSet.has(id));
  const validSelectedIdSet = new Set(validSelectedHeadingIds);
  const hasMultiSelection = validSelectedHeadingIds.length > 0;
  const activeHeading =
    activeHeadingId !== null
      ? headings.find((h) => h.id === activeHeadingId) ?? null
      : null;
  const targetHeadings = hasMultiSelection
    ? headings.filter((h) => validSelectedIdSet.has(h.id))
    : activeHeading ? [activeHeading] : [];
  const canShiftHeadingLevel = Boolean(
    targetHeadings.length > 0 &&
      (onShiftHeadingLevels || (targetHeadings.length === 1 && onShiftHeadingLevel))
  );

  const handleShiftLevel = (delta: OutlineHeadingLevelDelta) => {
    if (targetHeadings.length === 0) return;
    if (onShiftHeadingLevels) onShiftHeadingLevels(targetHeadings, delta);
    else if (targetHeadings.length === 1 && onShiftHeadingLevel) onShiftHeadingLevel(targetHeadings[0], delta);
  };

  const getShiftButtonTitle = (delta: OutlineHeadingLevelDelta) => {
    if (targetHeadings.length === 0) return sb.outlineLevelDisabledTitle;
    if (targetHeadings.length > 1) {
      return format(delta === -1 ? sb.outlineLevelDecreaseMultiTitle : sb.outlineLevelIncreaseMultiTitle, {
        count: targetHeadings.length,
      });
    }
    return format(delta === -1 ? sb.outlineLevelDecreaseTitle : sb.outlineLevelIncreaseTitle, {
      text: targetHeadings[0].text,
    });
  };

  const handleHeadingClick = (
    e: React.MouseEvent<HTMLButtonElement>,
    heading: OutlineHeading
  ) => {
    const isToggle = e.ctrlKey || e.metaKey;
    const isRange = e.shiftKey;
    if (!isToggle && !isRange) {
      setSelectedHeadingIds([]);
      setSelectionAnchorId(heading.id);
      onSelectHeading?.(heading);
      return;
    }

    e.preventDefault();
    const baseIds = hasMultiSelection
      ? validSelectedHeadingIds
      : activeHeading ? [activeHeading.id] : [];

    if (isRange) {
      const anchorId =
        selectionAnchorId && headingIdSet.has(selectionAnchorId)
          ? selectionAnchorId
          : activeHeading?.id ?? null;
      const targetIndex = headings.findIndex((h) => h.id === heading.id);
      const anchorIndex = anchorId ? headings.findIndex((h) => h.id === anchorId) : -1;
      if (targetIndex === -1) return;
      if (anchorIndex === -1) {
        setSelectedHeadingIds([heading.id]);
        setSelectionAnchorId(heading.id);
        return;
      }
      const rangeIds = headings
        .slice(Math.min(anchorIndex, targetIndex), Math.max(anchorIndex, targetIndex) + 1)
        .map((h) => h.id);
      const nextSet = isToggle ? new Set([...baseIds, ...rangeIds]) : new Set(rangeIds);
      setSelectedHeadingIds(headings.filter((h) => nextSet.has(h.id)).map((h) => h.id));
      if (!selectionAnchorId || !headingIdSet.has(selectionAnchorId)) {
        setSelectionAnchorId(anchorId);
      }
      return;
    }

    const nextSet = new Set(baseIds);
    if (nextSet.has(heading.id)) nextSet.delete(heading.id);
    else nextSet.add(heading.id);
    setSelectedHeadingIds(headings.filter((h) => nextSet.has(h.id)).map((h) => h.id));
    setSelectionAnchorId(heading.id);
  };

  const canDragSections = Boolean(onMoveSections || onMoveSection);
  const draggedHeading = draggedHeadingId !== null ? headings.find((h) => h.id === draggedHeadingId) ?? null : null;
  const draggedHeadingIdSet = new Set(draggedHeadingIds);
  const draggedHeadings = draggedHeadingIds.length > 0 ? headings.filter((h) => draggedHeadingIdSet.has(h.id)) : [];

  const isMoveAllowed = (sources: OutlineHeading[], target: OutlineSectionMoveTarget): boolean => {
    if (sources.length === 0) return false;
    if (sources.length > 1) {
      if (!onMoveSections) return false;
      if (canMoveSections) return canMoveSections(sources, target);
      return target.position === "end" || !sources.some((source) => source.id === target.heading.id);
    }
    const [source] = sources;
    if (!onMoveSections && !onMoveSection) return false;
    if (canMoveSections) return canMoveSections(sources, target);
    if (canMoveSection) return canMoveSection(source, target);
    return target.position === "end" || target.heading.id !== source.id;
  };

  const resolveHeadingDropPosition = (e: React.DragEvent<HTMLElement>): "before" | "after" => {
    const rect = e.currentTarget.getBoundingClientRect();
    return rect.height > 0 ? (e.clientY >= rect.top + rect.height / 2 ? "after" : "before") : e.clientY > rect.top ? "after" : "before";
  };

  const handleHeadingDragStart = (e: React.DragEvent<HTMLElement>, heading: OutlineHeading) => {
    if (!canDragSections) return;
    const nextDraggedIds =
      onMoveSections && hasMultiSelection && validSelectedIdSet.has(heading.id)
        ? validSelectedHeadingIds
        : [heading.id];
    setDraggedZoneBoundary(null);
    setZoneDropTarget(null);
    setDraggedHeadingId(heading.id);
    setDraggedHeadingIds(nextDraggedIds);
    setDropPreview(null);
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData?.(
        OUTLINE_DRAG_MIME,
        nextDraggedIds.length > 1 ? JSON.stringify(nextDraggedIds) : heading.id
      );
    }
  };

  const resetDragState = () => {
    setDraggedHeadingId(null);
    setDraggedHeadingIds([]);
    setDropPreview(null);
    setDraggedZoneBoundary(null);
    setZoneDropTarget(null);
  };

  const currentMainIndex = zoneBoundaryHeadingIds?.main ? headings.findIndex((h) => h.id === zoneBoundaryHeadingIds.main) : -1;
  const currentBackIndex = zoneBoundaryHeadingIds?.back ? headings.findIndex((h) => h.id === zoneBoundaryHeadingIds.back) : -1;
  const currentMainHeading = currentMainIndex !== -1 ? headings[currentMainIndex] : null;
  const currentBackHeading = currentBackIndex !== -1 ? headings[currentBackIndex] : null;

  const readDraggedZone = (e: React.DragEvent<HTMLElement>): ZoneBoundaryDirective | null => {
    if (draggedZoneBoundary) return draggedZoneBoundary;
    const raw = e.dataTransfer?.getData?.(ZONE_BOUNDARY_DRAG_MIME);
    return raw === "main" || raw === "back" ? raw : null;
  };

  const isZoneBoundaryDropAllowed = (zone: ZoneBoundaryDirective, target: ZoneBoundaryDropTarget): boolean => {
    if (!onToggleZoneBoundary) return false;
    if (target.kind === "top") return zone === "main" && currentMainHeading !== null;
    if (target.kind === "bottom") return zone === "back" && currentBackHeading !== null;
    const idx = headings.findIndex((h) => h.id === target.headingId);
    if (idx === -1) return false;
    return zone === "main"
      ? (currentBackIndex === -1 || idx < currentBackIndex) && currentMainHeading?.id !== target.headingId
      : (currentMainIndex === -1 || idx > currentMainIndex) && currentBackHeading?.id !== target.headingId;
  };

  const handleZoneBoundaryDragStart = (e: React.DragEvent<HTMLElement>, zone: ZoneBoundaryDirective) => {
    e.stopPropagation();
    if (!onToggleZoneBoundary) return;
    resetDragState();
    setDraggedZoneBoundary(zone);
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData?.(ZONE_BOUNDARY_DRAG_MIME, zone);
    }
  };

  const applyZoneDragOver = (e: React.DragEvent<HTMLElement>, target: ZoneBoundaryDropTarget) => {
    if (!draggedZoneBoundary) return;
    e.stopPropagation();
    if (!isZoneBoundaryDropAllowed(draggedZoneBoundary, target)) {
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
      setZoneDropTarget((prev) => (prev !== null ? null : prev));
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    setZoneDropTarget((prev) =>
      prev && prev.kind === target.kind && (prev.kind !== "heading" || (target.kind === "heading" && prev.headingId === target.headingId))
        ? prev
        : target
    );
  };

  const applyZoneDrop = (e: React.DragEvent<HTMLElement>, target: ZoneBoundaryDropTarget): boolean => {
    const zone = readDraggedZone(e);
    if (!zone) return false;
    e.stopPropagation();
    resetDragState();
    if (!onToggleZoneBoundary || !isZoneBoundaryDropAllowed(zone, target)) return true;
    e.preventDefault();
    if (target.kind === "top") {
      if (currentMainHeading) onToggleZoneBoundary(currentMainHeading, "main");
    } else if (target.kind === "bottom") {
      if (currentBackHeading) onToggleZoneBoundary(currentBackHeading, "back");
    } else {
      const targetHeading = headings.find((h) => h.id === target.headingId);
      if (targetHeading) onToggleZoneBoundary(targetHeading, zone);
    }
    return true;
  };

  const applyDragOverTarget = (e: React.DragEvent<HTMLElement>, target: OutlineSectionMoveTarget) => {
    if (draggedHeadings.length === 0) return;
    if (!isMoveAllowed(draggedHeadings, target)) {
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
      setDropPreview((prev) => (prev !== null ? null : prev));
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const next: OutlineDropPreview =
      target.position === "end" ? { position: "end" } : { position: target.position, headingId: target.heading.id };
    setDropPreview((prev) =>
      prev &&
      prev.position === next.position &&
      (prev.position === "end" || (next.position !== "end" && prev.headingId === next.headingId))
        ? prev
        : next
    );
  };

  const applyDropTarget = (e: React.DragEvent<HTMLElement>, target: OutlineSectionMoveTarget) => {
    const sources = draggedHeadings;
    resetDragState();
    if (sources.length === 0 || !isMoveAllowed(sources, target)) return;
    e.preventDefault();
    setSelectedHeadingIds([]);
    setSelectionAnchorId(null);
    if (onMoveSections) onMoveSections(sources, target);
    else if (sources.length === 1 && onMoveSection) onMoveSection(sources[0], target);
  };

  const handleHeadingDragOver = (e: React.DragEvent<HTMLLIElement>, targetHeading: OutlineHeading) => {
    if (draggedZoneBoundary) {
      applyZoneDragOver(e, { kind: "heading", headingId: targetHeading.id });
      return;
    }
    if (draggedHeadings.length === 0) return;
    e.stopPropagation();
    applyDragOverTarget(e, { position: resolveHeadingDropPosition(e), heading: targetHeading });
  };

  const handleHeadingDrop = (e: React.DragEvent<HTMLLIElement>, targetHeading: OutlineHeading) => {
    if (applyZoneDrop(e, { kind: "heading", headingId: targetHeading.id })) return;
    if (draggedHeadings.length === 0) return;
    e.stopPropagation();
    const position =
      e.clientX === 0 && e.clientY === 0 && dropPreview && dropPreview.position !== "end" && dropPreview.headingId === targetHeading.id
        ? dropPreview.position
        : resolveHeadingDropPosition(e);
    applyDropTarget(e, { position, heading: targetHeading });
  };

  const resolvedDropPreview = (() => {
    if (draggedHeadings.length === 0 || !dropPreview) return null;
    if (dropPreview.position === "end") {
      return headings.length > 0 ? { index: headings.length - 1, edge: "after" as const } : null;
    }
    const targetIndex = headings.findIndex((h) => h.id === dropPreview.headingId);
    if (targetIndex === -1) return null;
    if (dropPreview.position === "before") return { index: targetIndex, edge: "before" as const };
    let lastDescendantIndex = targetIndex;
    const targetLevel = headings[targetIndex].level;
    while (lastDescendantIndex + 1 < headings.length && headings[lastDescendantIndex + 1].level > targetLevel) {
      lastDescendantIndex++;
    }
    return { index: lastDescendantIndex, edge: "after" as const };
  })();

  const dropPreviewLeftPx = draggedHeading ? Math.max(4, 8 + (draggedHeading.level - 1) * 10 - 4) : 4;
  const renderDropIndicator = (edge: "before" | "after") => (
    <div
      aria-hidden="true"
      data-drop-indicator={edge}
      style={{ left: `${dropPreviewLeftPx}px` }}
      className={`pointer-events-none absolute right-1 z-10 flex items-center ${edge === "before" ? "-top-0.5" : "-bottom-0.5"}`}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
      <span className="h-0.5 flex-1 rounded-full bg-sky-400" />
    </div>
  );
  return { sb, format, hasMultiSelection, validSelectedIdSet, targetHeadings, canShiftHeadingLevel, canDragSections, draggedHeadingIdSet, resolvedDropPreview, currentMainHeading, currentBackHeading, draggedZoneBoundary, zoneDropTarget, setSelectedHeadingIds, setDropPreview, setZoneDropTarget, handleShiftLevel, getShiftButtonTitle, handleHeadingClick, handleHeadingDragStart, resetDragState, handleHeadingDragOver, handleHeadingDrop, handleZoneBoundaryDragStart, applyZoneDragOver, applyZoneDrop, applyDragOverTarget, applyDropTarget, renderDropIndicator };
}

export function DocumentSidebar(props: DocumentSidebarProps) {
  const { isOpen, activeDocId, documents, sharedAssets, headings = EMPTY_HEADINGS, onSelectDocument } = props;
  const { dict, format } = useI18n();
  const sb = dict.sidebar;
  const [activeTab, setActiveTab] = useState<SidebarTab>("docs");
  const [assetScope, setAssetScope] = useState<AssetScope>("shared");
  const tabRefs = useRef<Record<SidebarTab, HTMLButtonElement | null>>({ docs: null, outline: null, assets: null });
  const openDocAssetsRef = useRef({ activeDocId, onSelectDocument });
  openDocAssetsRef.current = { activeDocId, onSelectDocument };
  const handleOpenDocAssets = useCallback((docId: string) => {
    if (docId !== openDocAssetsRef.current.activeDocId) openDocAssetsRef.current.onSelectDocument(docId);
    setAssetScope("doc");
    setActiveTab("assets");
  }, []);
  if (!isOpen) return null;
  const handleTabKeyDown = createTabKeyDownHandler(setActiveTab, tabRefs);
  return (
    <aside
      aria-label={sb.asideAria}
      className="no-print flex h-full w-[260px] shrink-0 flex-col border-r border-slate-800 bg-slate-900 text-slate-200"
    >
      <div
        role="tablist"
        aria-label={sb.tabListAria}
        className="grid grid-cols-3 gap-0.5 border-b border-slate-800 bg-slate-950/60 p-1 text-[11px]"
      >
        <button
          ref={(el) => {
            tabRefs.current.docs = el;
          }}
          id="sidebar-tab-docs"
          type="button"
          role="tab"
          aria-selected={activeTab === "docs"}
          aria-controls="sidebar-tabpanel-docs"
          tabIndex={activeTab === "docs" ? 0 : -1}
          onClick={() => setActiveTab("docs")}
          onKeyDown={(e) => handleTabKeyDown(e, 0)}
          className={`flex flex-col items-center justify-center gap-0.5 rounded px-1 py-1.5 font-medium transition ${FOCUS_RING} ${
            activeTab === "docs"
              ? "bg-slate-800 text-white"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <FileText className="h-3.5 w-3.5 shrink-0" />
          <span className="whitespace-nowrap">
            {format(sb.tabDocs, { count: documents.length })}
          </span>
        </button>
        <button
          ref={(el) => {
            tabRefs.current.outline = el;
          }}
          id="sidebar-tab-outline"
          type="button"
          role="tab"
          aria-selected={activeTab === "outline"}
          aria-controls="sidebar-tabpanel-outline"
          tabIndex={activeTab === "outline" ? 0 : -1}
          title={sb.tabOutlineTitle}
          onClick={() => setActiveTab("outline")}
          onKeyDown={(e) => handleTabKeyDown(e, 1)}
          className={`flex flex-col items-center justify-center gap-0.5 rounded px-1 py-1.5 font-medium transition ${FOCUS_RING} ${
            activeTab === "outline"
              ? "bg-slate-800 text-white"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <ListTree className="h-3.5 w-3.5 shrink-0" />
          <span className="whitespace-nowrap">
            {format(sb.tabOutline, { count: headings.length })}
          </span>
        </button>
        <button
          ref={(el) => {
            tabRefs.current.assets = el;
          }}
          id="sidebar-tab-assets"
          type="button"
          role="tab"
          aria-selected={activeTab === "assets"}
          aria-controls="sidebar-tabpanel-assets"
          tabIndex={activeTab === "assets" ? 0 : -1}
          onClick={() => setActiveTab("assets")}
          onKeyDown={(e) => handleTabKeyDown(e, 2)}
          className={`flex flex-col items-center justify-center gap-0.5 rounded px-1 py-1.5 font-medium transition ${FOCUS_RING} ${
            activeTab === "assets"
              ? "bg-slate-800 text-white"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <ImageIcon className="h-3.5 w-3.5 shrink-0" />
          <span className="whitespace-nowrap">
            {format(sb.tabAssets, { count: sharedAssets.length })}
          </span>
        </button>
      </div>

      {activeTab === "docs" ? (
        <SidebarDocumentsPanel activeDocId={activeDocId} documents={documents} onSelectDocument={onSelectDocument} onCreateDocument={props.onCreateDocument} onExportDocument={props.onExportDocument} onRequestResetSample={props.onRequestResetSample} onRequestDeleteDocument={props.onRequestDeleteDocument} onRequestDeleteAllDocuments={props.onRequestDeleteAllDocuments} onOpenDocAssets={handleOpenDocAssets} />
      ) : activeTab === "outline" ? (
        <SidebarOutlinePanel {...props} />
      ) : (
        <SidebarAssetsPanel activeDocId={activeDocId} assetScope={assetScope} onAssetScopeChange={setAssetScope} activeFrontmatterAssets={props.activeFrontmatterAssets} sharedAssets={sharedAssets} docAssets={props.docAssets ?? EMPTY_DOC_ASSETS} onAddSharedAsset={props.onAddSharedAsset} onApplySharedAsset={props.onApplySharedAsset} onRequestDeleteSharedAsset={props.onRequestDeleteSharedAsset} onRequestDeleteAllSharedAssets={props.onRequestDeleteAllSharedAssets} onInsertDocAsset={props.onInsertDocAsset} onRequestRenameDocAsset={props.onRequestRenameDocAsset} onRequestDeleteDocAsset={props.onRequestDeleteDocAsset} />
      )}
    </aside>
  );
}

type SidebarDocumentsPanelProps = Pick<DocumentSidebarProps, "activeDocId" | "documents" | "onSelectDocument" | "onCreateDocument" | "onExportDocument" | "onRequestResetSample" | "onRequestDeleteDocument" | "onRequestDeleteAllDocuments"> & { onOpenDocAssets: (docId: string) => void };
const SidebarDocumentsPanel = React.memo(function SidebarDocumentsPanel({ activeDocId, documents, onSelectDocument, onCreateDocument, onExportDocument, onRequestResetSample, onRequestDeleteDocument, onRequestDeleteAllDocuments, onOpenDocAssets }: SidebarDocumentsPanelProps) {
  const { dict, format } = useI18n();
  const sb = dict.sidebar;
  const totalDocsBytes = documents.reduce((sum, d) => sum + d.totalBytes, 0);
  return (
        <div
          id="sidebar-tabpanel-docs"
          role="tabpanel"
          aria-labelledby="sidebar-tab-docs"
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="border-b border-slate-800 p-2.5">
            <button
              type="button"
              onClick={onCreateDocument}
              className={`flex w-full items-center justify-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500 ${FOCUS_RING}`}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{sb.createNewDoc}</span>
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto [scrollbar-gutter:stable] p-2">
            {documents.map((doc) => {
              const isActive = doc.id === activeDocId;
              const canDeleteSingle = documents.length > 1;
              return (
                <div
                  key={doc.id}
                  className={`group rounded-md border p-2 transition ${
                    isActive
                      ? "border-sky-500/70 bg-sky-950/35"
                      : "border-slate-800 bg-slate-950/50 hover:border-slate-700"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectDocument(doc.id)}
                    className={`w-full rounded text-left ${FOCUS_RING}`}
                  >
                    <div className="truncate text-xs font-medium text-white">
                      {doc.title}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
                      <span>{formatDateTime(doc.updatedAt)}</span>
                      <span className="font-mono">
                        {formatBytes(doc.totalBytes)}
                      </span>
                    </div>
                  </button>

                  <div className="mt-1.5 flex items-center justify-between border-t border-slate-800/80 pt-1.5 text-[10px] text-slate-400">
                    <button
                      type="button"
                      onClick={() => onOpenDocAssets(doc.id)}
                      title={sb.openDocAssetsTitle}
                      aria-label={format(sb.openDocAssetsAria, { title: doc.title })}
                      className={`inline-flex items-center gap-1 rounded px-1 py-0.5 text-left transition hover:bg-slate-800 hover:text-sky-300 ${FOCUS_RING} ${
                        doc.assetCount > 0 ? "text-sky-300/90" : "text-slate-400"
                      }`}
                    >
                      <ImageIcon className="h-2.5 w-2.5 shrink-0" />
                      <span>
                        {doc.assetCount > 0
                          ? format(sb.imageCount, { count: doc.assetCount })
                          : sb.noImages}
                      </span>
                    </button>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onExportDocument(doc.id)}
                        title={sb.exportDocTitle}
                        aria-label={format(sb.exportDocAria, {
                          title: doc.title,
                        })}
                        className={`rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white ${FOCUS_RING}`}
                      >
                        <Download className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={!canDeleteSingle}
                        onClick={() => onRequestDeleteDocument(doc)}
                        title={
                          canDeleteSingle
                            ? sb.deleteDocTitle
                            : sb.deleteDocDisabledTitle
                        }
                        aria-label={format(sb.deleteDocAria, {
                          title: doc.title,
                        })}
                        className={`rounded p-1 text-red-400 hover:bg-red-950/60 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-35 ${FOCUS_RING}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="border-t border-slate-800 p-2.5 text-[11px]">
            <div className="mb-2 flex items-center justify-between text-slate-400">
              <span>{format(sb.docsTotal, { count: documents.length })}</span>
              <span className="font-mono text-slate-300">
                {formatBytes(totalDocsBytes)}
              </span>
            </div>
            <div className="space-y-1.5">
              {onRequestResetSample && (
                <button
                  type="button"
                  onClick={onRequestResetSample}
                  disabled={documents.length === 0}
                  title={sb.resetSampleTitle}
                  className={`flex w-full items-center justify-center gap-1.5 rounded border border-amber-900/60 bg-amber-950/20 px-2.5 py-1.5 text-xs font-medium text-amber-300 transition hover:bg-amber-950/50 disabled:opacity-40 ${FOCUS_RING}`}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{sb.resetSampleButton}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onRequestDeleteAllDocuments}
                disabled={documents.length === 0}
                className={`flex w-full items-center justify-center gap-1.5 rounded border border-red-900/70 bg-red-950/30 px-2.5 py-1.5 text-xs font-medium text-red-300 transition hover:bg-red-950/70 disabled:opacity-40 ${FOCUS_RING}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{sb.deleteAllDocs}</span>
              </button>
            </div>
          </div>
        </div>
  );
});

function SidebarOutlinePanel(props: DocumentSidebarProps) {
  const { headings = EMPTY_HEADINGS, activeHeadingId = null, zoneBoundaryHeadingIds, onToggleZoneBoundary } = props;
  const { sb, format, hasMultiSelection, validSelectedIdSet, targetHeadings, canShiftHeadingLevel, canDragSections, draggedHeadingIdSet, resolvedDropPreview, currentMainHeading, currentBackHeading, draggedZoneBoundary, zoneDropTarget, setSelectedHeadingIds, setDropPreview, setZoneDropTarget, handleShiftLevel, getShiftButtonTitle, handleHeadingClick, handleHeadingDragStart, resetDragState, handleHeadingDragOver, handleHeadingDrop, handleZoneBoundaryDragStart, applyZoneDragOver, applyZoneDrop, applyDragOverTarget, applyDropTarget, renderDropIndicator } = useSidebarOutline(props);

  const renderZoneBoundaryDivider = (zone: ZoneBoundaryDirective, state: "default" | "set", heading?: OutlineHeading) => {
    const isMain = zone === "main";
    const isDraggable = Boolean(onToggleZoneBoundary);
    const badgeLabel = isMain ? sb.outlineZoneMainBadge : sb.outlineZoneBackBadge;
    const lineClass = state === "default" ? "flex-1 border-t border-dashed border-current opacity-50" : "h-px flex-1 bg-current opacity-35";
    const removeTitle = heading ? format(isMain ? sb.outlineZoneMainRemoveLabel : sb.outlineZoneBackRemoveLabel, { text: heading.text }) : "";
    return (
      <div
        draggable={isDraggable || undefined}
        data-zone-boundary={zone}
        data-zone-boundary-state={state}
        data-dragging={draggedZoneBoundary === zone ? "true" : undefined}
        title={isDraggable ? sb.outlineZoneDragHint : undefined}
        onDragStart={isDraggable ? (e) => handleZoneBoundaryDragStart(e, zone) : undefined}
        onDragEnd={isDraggable ? (e) => { e.stopPropagation(); resetDragState(); } : undefined}
        className={`flex w-full items-center gap-1 rounded px-1 text-[9px] font-medium transition ${isDraggable ? "cursor-grab active:cursor-grabbing" : ""} ${draggedZoneBoundary === zone ? "opacity-45" : ""} ${
          state === "default"
            ? `py-0.5 text-slate-500 ${isMain ? "hover:text-emerald-400" : "hover:text-amber-400"}`
            : `mb-0.5 mt-1 ${isMain ? "text-emerald-400" : "text-amber-400"}`
        }`}
      >
        <span className={lineClass} />
        <span>{badgeLabel}</span>
        <span className={lineClass} />
        {state === "set" && heading && onToggleZoneBoundary && (
          <button
            type="button"
            draggable={false}
            onDragStart={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); onToggleZoneBoundary(heading, zone); }}
            title={removeTitle}
            aria-label={`${badgeLabel} (${sb.outlineClearSelection})`}
            className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded transition hover:bg-slate-800 hover:text-white ${FOCUS_RING}`}
          >
            <X className="h-2.5 w-2.5" aria-hidden="true" />
          </button>
        )}
      </div>
    );
  };

  const renderZoneEdgeDropZone = (edge: "top" | "bottom") => {
    if (!onToggleZoneBoundary) return null;
    const zone: ZoneBoundaryDirective = edge === "top" ? "main" : "back";
    const isUnset = edge === "top" ? !currentMainHeading : !currentBackHeading;
    const isActiveTarget = zoneDropTarget?.kind === edge;
    const activeBorder = edge === "top" ? "border-emerald-400 bg-emerald-950/40" : "border-amber-400 bg-amber-950/40";
    const readyBorder = edge === "top" ? "border-emerald-500/50 bg-emerald-950/15" : "border-amber-500/50 bg-amber-950/15";
    return (
      <div
        data-zone-drop-zone={edge}
        data-zone-drop-active={isActiveTarget ? "true" : undefined}
        onDragOver={(e) => applyZoneDragOver(e, { kind: edge })}
        onDrop={(e) => { applyZoneDrop(e, { kind: edge }); }}
        className={`${edge === "top" ? "mb-0.5" : "mt-0.5"} rounded transition ${
          isUnset ? "" : isActiveTarget ? `h-3 border border-dashed ${activeBorder}` : draggedZoneBoundary === zone ? `h-3 border border-dashed ${readyBorder}` : "h-1"
        }`}
      >
        {isUnset && renderZoneBoundaryDivider(zone, "default")}
      </div>
    );
  };

  return (
        <div
          id="sidebar-tabpanel-outline"
          role="tabpanel"
          aria-labelledby="sidebar-tab-outline"
          onKeyDown={(e) => {
            if (e.key === "Escape" && hasMultiSelection) {
              setSelectedHeadingIds([]);
            }
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="border-b border-slate-800 px-2.5 py-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-200">
                {sb.outlineTitle}
              </span>
              <span className="font-mono text-[10px] text-slate-400">
                {format(sb.outlineCount, { count: headings.length })}
              </span>
            </div>
            <p className="mt-1 text-[10px] leading-relaxed text-slate-400">
              {sb.outlineHint}
            </p>
            <div
              role="group"
              aria-label={sb.outlineLevelGroupAria}
              className="mt-2 flex items-center justify-between gap-1.5 border-t border-slate-800/80 pt-2"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-[10px] text-slate-400">
                  {targetHeadings.length > 1
                    ? format(sb.outlineSelectedCount, {
                        count: targetHeadings.length,
                      })
                    : sb.outlineLevelLabel}
                </span>
                {hasMultiSelection && (
                  <button
                    type="button"
                    onClick={() => setSelectedHeadingIds([])}
                    aria-label={sb.outlineClearSelectionAria}
                    className={`shrink-0 rounded px-1 py-0.5 text-[10px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-200 ${FOCUS_RING}`}
                  >
                    {sb.outlineClearSelection}
                  </button>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={!canShiftHeadingLevel}
                  onClick={() => handleShiftLevel(-1)}
                  title={getShiftButtonTitle(-1)}
                  aria-label={sb.outlineLevelDecreaseAria}
                  className={`inline-flex items-center justify-center rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-200 transition hover:border-sky-500/60 hover:bg-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS_RING}`}
                >
                  −1
                </button>
                <button
                  type="button"
                  disabled={!canShiftHeadingLevel}
                  onClick={() => handleShiftLevel(1)}
                  title={getShiftButtonTitle(1)}
                  aria-label={sb.outlineLevelIncreaseAria}
                  className={`inline-flex items-center justify-center rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-200 transition hover:border-sky-500/60 hover:bg-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS_RING}`}
                >
                  +1
                </button>
              </div>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] p-2">
            {headings.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs leading-relaxed text-slate-500">
                {sb.outlineEmpty}
              </p>
            ) : (
              <nav
                aria-label={sb.outlineNavAria}
                className="flex min-h-full flex-col"
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDropPreview(null);
                    setZoneDropTarget(null);
                  }
                }}
              >
                {renderZoneEdgeDropZone("top")}
                <ul className="select-none space-y-0.5">
                  {headings.map((heading, index) => {
                    const isActive = heading.id === activeHeadingId;
                    const isMultiSelected =
                      hasMultiSelection && validSelectedIdSet.has(heading.id);
                    const isSelected = hasMultiSelection
                      ? isMultiSelected
                      : isActive;
                    const isDragging = draggedHeadingIdSet.has(heading.id);
                    const isMainBoundary = zoneBoundaryHeadingIds?.main === heading.id;
                    const isBackBoundary = zoneBoundaryHeadingIds?.back === heading.id;
                    const isZoneDropHere =
                      draggedZoneBoundary !== null &&
                      zoneDropTarget?.kind === "heading" &&
                      zoneDropTarget.headingId === heading.id;
                    const previewEdge =
                      resolvedDropPreview?.index === index ? resolvedDropPreview.edge : null;
                    const indentPx = 8 + (heading.level - 1) * 10;
                    const levelTextClass =
                      heading.level === 1
                        ? "font-semibold text-slate-100 text-xs"
                        : heading.level === 2
                          ? "font-medium text-slate-200 text-xs"
                          : heading.level === 3
                            ? "text-slate-300 text-[11px]"
                            : "text-slate-400 text-[11px]";

                    return (
                      <li
                        key={heading.id}
                        className="relative flex flex-col"
                        onDragStart={(e) => handleHeadingDragStart(e, heading)}
                        onDragEnd={resetDragState}
                        onDragOver={(e) => handleHeadingDragOver(e, heading)}
                        onDrop={(e) => handleHeadingDrop(e, heading)}
                      >
                        {previewEdge === "before" && renderDropIndicator("before")}
                        {isZoneDropHere && (
                          <div
                            aria-hidden="true"
                            data-zone-drop-indicator={draggedZoneBoundary}
                            className={`pointer-events-none absolute -top-0.5 left-1 right-1 z-10 flex items-center ${
                              draggedZoneBoundary === "main" ? "text-emerald-400" : "text-amber-400"
                            }`}
                          >
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
                            <span className="h-0.5 flex-1 rounded-full bg-current" />
                          </div>
                        )}
                        {isMainBoundary && renderZoneBoundaryDivider("main", "set", heading)}
                        {isBackBoundary && renderZoneBoundaryDivider("back", "set", heading)}
                        <button
                          type="button"
                          draggable={canDragSections || undefined}
                          onClick={(e) => handleHeadingClick(e, heading)}
                          aria-current={isActive ? "location" : undefined}
                          aria-pressed={
                            hasMultiSelection ? isMultiSelected : undefined
                          }
                          data-selected={isSelected ? "true" : undefined}
                          data-dragging={isDragging ? "true" : undefined}
                          data-heading-level={heading.level}
                          data-heading-line={heading.line}
                          title={format(sb.outlineHeadingTitle, {
                            level: heading.level,
                            line: heading.line,
                            text: heading.text,
                          })}
                          style={{ paddingLeft: `${indentPx}px` }}
                          className={`group flex w-full min-w-0 items-center gap-1.5 rounded-md border py-1.5 pr-1.5 text-left transition ${FOCUS_RING} ${
                            canDragSections ? "cursor-grab active:cursor-grabbing" : ""
                          } ${isDragging ? "opacity-45" : ""} ${
                            isMultiSelected
                              ? "border-sky-400/80 bg-sky-900/55 text-sky-100"
                              : isActive && !hasMultiSelection
                                ? "border-sky-500/60 bg-sky-950/45 text-sky-200"
                                : isActive
                                  ? "border-slate-700 bg-slate-800/50 text-slate-200"
                                  : "border-transparent hover:border-slate-800 hover:bg-slate-800/60"
                          }`}
                        >
                          <span
                            className={`shrink-0 font-mono text-[9px] uppercase ${
                              isSelected
                                ? "text-sky-400"
                                : "text-slate-500 group-hover:text-slate-400"
                            }`}
                          >
                            H{heading.level}
                          </span>
                          <span
                            className={`min-w-0 flex-1 truncate ${
                              isSelected
                                ? "font-semibold text-sky-100"
                                : levelTextClass
                            }`}
                          >
                            {heading.text}
                          </span>
                          <span
                            className={`shrink-0 font-mono text-[10px] ${
                              isSelected
                                ? "text-sky-400/90"
                                : "text-slate-600 group-hover:text-slate-400"
                            }`}
                          >
                            L{heading.line}
                          </span>
                        </button>
                        {previewEdge === "after" && renderDropIndicator("after")}
                      </li>
                    );
                  })}
                </ul>
                {renderZoneEdgeDropZone("bottom")}
                {canDragSections && (
                  <div
                    data-outline-drop-end="true"
                    onDragOver={(e) => (draggedZoneBoundary ? applyZoneDragOver(e, { kind: "bottom" }) : applyDragOverTarget(e, { position: "end" }))}
                    onDrop={(e) => { if (!applyZoneDrop(e, { kind: "bottom" })) applyDropTarget(e, { position: "end" }); }}
                    className="min-h-6 flex-1"
                  />
                )}
              </nav>
            )}
          </div>
        </div>
  );
}

type SidebarAssetsPanelProps = Pick<DocumentSidebarProps, "activeDocId" | "activeFrontmatterAssets" | "sharedAssets" | "docAssets" | "onAddSharedAsset" | "onApplySharedAsset" | "onRequestDeleteSharedAsset" | "onRequestDeleteAllSharedAssets" | "onInsertDocAsset" | "onRequestRenameDocAsset" | "onRequestDeleteDocAsset"> & { assetScope: AssetScope; onAssetScopeChange: (scope: AssetScope) => void };
const SidebarAssetsPanel = React.memo(function SidebarAssetsPanel({ activeDocId, assetScope, onAssetScopeChange, activeFrontmatterAssets, sharedAssets, docAssets = EMPTY_DOC_ASSETS, onAddSharedAsset, onApplySharedAsset, onRequestDeleteSharedAsset, onRequestDeleteAllSharedAssets, onInsertDocAsset, onRequestRenameDocAsset, onRequestDeleteDocAsset }: SidebarAssetsPanelProps) {
  const { dict, format } = useI18n();
  const sb = dict.sidebar;
  const [previewAsset, setPreviewAsset] = useState<DocumentAssetSummary | null>(null);
  const [previewDimensions, setPreviewDimensions] = useState<{ width: number; height: number } | null>(null);
  const sharedInputRef = useRef<HTMLInputElement>(null);
  const previewDialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => { setPreviewAsset(null); setPreviewDimensions(null); }, [activeDocId]);
  usePreviewDialog(previewDialogRef, previewAsset);
  const totalSharedBytes = sharedAssets.reduce((sum, a) => sum + a.bytes, 0);
  const totalDocAssetsBytes = docAssets.reduce((sum, a) => sum + a.bytes, 0);
  const openAssetPreview = (asset: DocumentAssetSummary) => { setPreviewDimensions(null); setPreviewAsset(asset); };
  const closeAssetPreview = () => { setPreviewAsset(null); setPreviewDimensions(null); };
  return (
    <>
        <div
          id="sidebar-tabpanel-assets"
          role="tabpanel"
          aria-labelledby="sidebar-tab-assets"
          className="flex min-h-0 flex-1 flex-col"
        >
          <div
            role="group"
            aria-label={sb.assetScopeGroupAria}
            className="grid grid-cols-2 gap-1 border-b border-slate-800 bg-slate-950/40 p-1.5 text-[11px]"
          >
            {(["shared", "doc"] as const).map((scope) => (
              <button
                key={scope}
                type="button"
                aria-pressed={assetScope === scope}
                onClick={() => onAssetScopeChange(scope)}
                className={`rounded px-2 py-1 font-medium transition ${FOCUS_RING} ${
                  assetScope === scope
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
                }`}
              >
                {format(scope === "shared" ? sb.assetScopeShared : sb.assetScopeDoc, {
                  count: scope === "shared" ? sharedAssets.length : docAssets.length,
                })}
              </button>
            ))}
          </div>

          {assetScope === "doc" ? (
            <>
              <p className="border-b border-slate-800 px-2.5 py-2 text-[10px] leading-relaxed text-slate-400">
                {sb.docAssetHint}
              </p>
              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto [scrollbar-gutter:stable] p-2">
                {docAssets.length === 0 ? (
                  <p className="px-2 py-6 text-center text-xs leading-relaxed text-slate-500">
                    {sb.docAssetEmpty}
                  </p>
                ) : (
                  docAssets.map((asset) => (
                    <div key={asset.assetId} className="rounded-md border border-slate-800 bg-slate-950/60 p-2">
                      <div className="flex items-center gap-2">
                        <AssetThumbnailButton asset={asset} openAssetPreview={openAssetPreview} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-white" title={asset.label}>{asset.label}</div>
                          <div className="truncate font-mono text-[10px] text-slate-500" title={asset.assetId}>{asset.assetId}</div>
                          <div className="font-mono text-[10px] text-slate-400">{formatBytes(asset.bytes)}</div>
                        </div>
                      </div>
                      <div className="mt-2 grid grid-cols-3 gap-1 border-t border-slate-800/80 pt-1.5 text-[10px]">
                        <button type="button" onClick={() => onInsertDocAsset?.(asset)} title={sb.insertDocAssetTitle} aria-label={format(sb.insertDocAssetAria, { label: asset.label })} className={`inline-flex items-center justify-center gap-1 rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-slate-200 transition hover:border-sky-500/60 hover:bg-slate-800 hover:text-sky-300 ${FOCUS_RING}`}>
                          <Plus className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{sb.insertDocAsset}</span>
                        </button>
                        <button type="button" onClick={() => onRequestRenameDocAsset?.(asset)} title={sb.renameDocAssetTitle} aria-label={format(sb.renameDocAssetAria, { label: asset.label })} className={`inline-flex items-center justify-center gap-1 rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-slate-200 transition hover:border-slate-500 hover:bg-slate-800 hover:text-white ${FOCUS_RING}`}>
                          <Pencil className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{sb.renameDocAsset}</span>
                        </button>
                        <button type="button" onClick={() => onRequestDeleteDocAsset?.(asset)} title={sb.deleteDocAssetTitle} aria-label={format(sb.deleteDocAssetAria, { label: asset.label })} className={`inline-flex items-center justify-center gap-1 rounded border border-red-900/60 bg-red-950/30 px-1 py-0.5 text-red-300 transition hover:bg-red-950/70 ${FOCUS_RING}`}>
                          <Trash2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{sb.deleteDocAsset}</span>
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div className="flex items-center justify-between border-t border-slate-800 p-2.5 text-[11px] text-slate-400">
                <span>{format(sb.docAssetsTotal, { count: docAssets.length })}</span>
                <span className="font-mono text-slate-300">{formatBytes(totalDocAssetsBytes)}</span>
              </div>
            </>
          ) : (<>
          <div className="space-y-2 border-b border-slate-800 p-2.5">
            <input
              ref={sharedInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onAddSharedAsset(file);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => sharedInputRef.current?.click()}
              className={`flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 transition hover:bg-slate-700 ${FOCUS_RING}`}
            >
              <Upload className="h-3.5 w-3.5 text-sky-400" />
              <span>{sb.addSharedAsset}</span>
            </button>
            <p className="text-[10px] leading-relaxed text-slate-400">
              {sb.sharedAssetHint}
            </p>
          </div>

          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto [scrollbar-gutter:stable] p-2">
            {sharedAssets.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-slate-500">
                {sb.sharedAssetEmpty}
              </p>
            ) : (
              sharedAssets.map((asset) => {
                const isLogo = activeFrontmatterAssets.logo === asset.assetId;
                const isCover =
                  activeFrontmatterAssets.cover_image === asset.assetId;
                const isBackCover =
                  activeFrontmatterAssets.back_cover_image === asset.assetId;

                return (
                  <div
                    key={asset.assetId}
                    className="rounded-md border border-slate-800 bg-slate-950/60 p-2"
                  >
                    <div className="flex items-center gap-2">
                      <AssetThumbnailButton asset={asset} openAssetPreview={openAssetPreview} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-white">
                          {asset.label}
                        </div>
                        <div className="font-mono text-[10px] text-slate-400">
                          {formatBytes(asset.bytes)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onRequestDeleteSharedAsset(asset)}
                        title={sb.deleteSharedAssetTitle}
                        aria-label={format(sb.deleteSharedAssetAria, {
                          label: asset.label,
                        })}
                        className={`rounded p-1.5 text-red-400 hover:bg-red-950/60 ${FOCUS_RING}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="mt-2 grid grid-cols-3 gap-1 border-t border-slate-800/80 pt-1.5 text-[10px]">
                      <button
                        type="button"
                        aria-pressed={isLogo}
                        onClick={() => onApplySharedAsset("logo", asset.assetId)}
                        className={`rounded border px-1 py-0.5 transition ${FOCUS_RING} ${
                          isLogo
                            ? "border-sky-500 bg-sky-600/25 font-semibold text-sky-300"
                            : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        {isLogo ? sb.roleLogoActive : sb.roleLogo}
                      </button>
                      <button
                        type="button"
                        aria-pressed={isCover}
                        onClick={() =>
                          onApplySharedAsset("cover_image", asset.assetId)
                        }
                        className={`rounded border px-1 py-0.5 transition ${FOCUS_RING} ${
                          isCover
                            ? "border-sky-500 bg-sky-600/25 font-semibold text-sky-300"
                            : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        {isCover ? sb.roleCoverActive : sb.roleCover}
                      </button>
                      <button
                        type="button"
                        aria-pressed={isBackCover}
                        onClick={() =>
                          onApplySharedAsset("back_cover_image", asset.assetId)
                        }
                        className={`rounded border px-1 py-0.5 transition ${FOCUS_RING} ${
                          isBackCover
                            ? "border-sky-500 bg-sky-600/25 font-semibold text-sky-300"
                            : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        {isBackCover ? sb.roleBackCoverActive : sb.roleBackCover}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="border-t border-slate-800 p-2.5 text-[11px]">
            <div className="mb-2 flex items-center justify-between text-slate-400">
              <span>
                {format(sb.sharedAssetsTotal, { count: sharedAssets.length })}
              </span>
              <span className="font-mono text-slate-300">
                {formatBytes(totalSharedBytes)}
              </span>
            </div>
            <button
              type="button"
              onClick={onRequestDeleteAllSharedAssets}
              disabled={sharedAssets.length === 0}
              className={`flex w-full items-center justify-center gap-1.5 rounded border border-red-900/70 bg-red-950/30 px-2.5 py-1.5 text-xs font-medium text-red-300 transition hover:bg-red-950/70 disabled:opacity-40 ${FOCUS_RING}`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{sb.deleteAllSharedAssets}</span>
            </button>
          </div>
          </>)}
        </div>

      <dialog
        ref={previewDialogRef}
        {...({ closedby: "any" } as Record<string, string>)}
        onClose={closeAssetPreview}
        onClick={(e) => {
          if (e.target === previewDialogRef.current) closeAssetPreview();
        }}
        className="mdpub-dialog no-print !max-w-[min(92vw,680px)]"
        aria-labelledby={previewAsset ? "sidebar-asset-preview-title" : undefined}
        aria-label={previewAsset ? undefined : sb.previewAssetDialogAria}
      >
        {previewAsset && (
          <div className="p-4">
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
              <h2 id="sidebar-asset-preview-title" title={previewAsset.label} className="min-w-0 truncate text-sm font-semibold text-white">
                {previewAsset.label}
              </h2>
              <button
                type="button"
                onClick={closeAssetPreview}
                aria-label={dict.common.close}
                className={`shrink-0 rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white ${FOCUS_RING}`}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 flex max-h-[65vh] min-h-[160px] items-center justify-center overflow-auto rounded-md border border-slate-800 bg-slate-950/90 p-3">
              {isSafeImageDataUrl(previewAsset.dataUrl) ? (
                <img
                  src={previewAsset.dataUrl}
                  alt={previewAsset.label}
                  onLoad={(e) => {
                    const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
                    if (width > 0 && height > 0) setPreviewDimensions({ width, height });
                  }}
                  className="max-h-[60vh] max-w-full rounded bg-white object-contain shadow"
                />
              ) : (
                <p className="text-xs text-slate-400">{sb.previewAssetInvalid}</p>
              )}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="text-slate-500">{sb.previewAssetKeyLabel}:</span>
                <code title={previewAsset.assetId} className="max-w-[320px] truncate rounded border border-slate-800 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                  {previewAsset.assetId}
                </code>
                {previewDimensions && (
                  <span className="font-mono text-[10px] text-slate-300">
                    {previewDimensions.width} × {previewDimensions.height} px
                  </span>
                )}
                <span className="font-mono text-[10px] text-slate-300">{formatBytes(previewAsset.bytes)}</span>
              </div>
              <button
                type="button"
                onClick={closeAssetPreview}
                className={`rounded-md bg-sky-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-sky-500 ${FOCUS_RING}`}
              >
                {dict.common.close}
              </button>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
});
