"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  Columns2,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  FolderOpen,
  HelpCircle,
  Loader2,
  PanelLeft,
  PanelRight,
  Printer,
  Upload,
} from "lucide-react";
import type { SaveStatus } from "@/hooks/useIndexedDbStorage";
import type { Locale } from "@/lib/i18n";
import { isZipFile } from "@/lib/zip-import";
import skoposLogo from "@/assets/skopos-logo.svg";
import { useI18n } from "./I18nProvider";

export type ViewMode = "editor" | "split" | "preview";

interface TopToolbarProps {
  title: string;
  saveStatus: SaveStatus;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  isPreviewPoppedOut?: boolean;
  onOpenPopoutPreview?: () => void;
  onFocusPopoutPreview?: () => void;
  onDockPopoutPreview?: () => void;
  onImportMarkdown: (content: string, filename?: string) => void;
  onImportZip?: (file: File) => void;
  onImportFolder: (files: FileList) => void;
  onExportMarkdown: () => void;
  onExportZip?: () => void;
  onExportHtml?: () => void;
  isExportingHtml?: boolean;
  onExportDocx?: () => void;
  isExportingDocx?: boolean;
  onPrint: () => void;
  isPreparingPrint?: boolean;
  isSidebarOpen: boolean;
  onToggleSidebar: () => void;
  isSettingsOpen: boolean;
  onToggleSettings: () => void;
  onOpenAbout?: () => void;
  locale?: Locale;
  onLocaleChange?: (locale: Locale) => void;
}

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400";

const MENU_PANEL_CLASS =
  "absolute right-0 top-full z-50 mt-1.5 min-w-[180px] rounded-lg border border-slate-700 bg-slate-900 py-1 shadow-xl";
const MENU_ITEM_CLASS = `flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs font-medium text-slate-200 transition hover:bg-slate-800 hover:text-white disabled:cursor-wait disabled:opacity-60 ${FOCUS_RING}`;
const paneToggleClass = (isOpen: boolean) =>
  `rounded-md border p-1.5 transition ${FOCUS_RING} ${
    isOpen
      ? "border-sky-500/60 bg-sky-600/20 text-sky-300"
      : "border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white"
  }`;
const menuTriggerClass = (isOpen: boolean) =>
  `inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${FOCUS_RING} ${
    isOpen
      ? "border-sky-500/60 bg-sky-600/20 text-sky-200"
      : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
  }`;

interface StaticImageAsset {
  readonly src: string;
}

function isStaticImageAsset(value: unknown): value is StaticImageAsset {
  return (
    typeof value === "object" &&
    value !== null &&
    "src" in value &&
    typeof (value as { src: unknown }).src === "string"
  );
}

function resolveStaticAssetSrc(asset: unknown): string {
  if (typeof asset === "string") {
    return asset;
  }
  if (isStaticImageAsset(asset)) {
    return asset.src;
  }
  if (typeof asset === "object" && asset !== null && "default" in asset) {
    const inner = (asset as { default: unknown }).default;
    if (typeof inner === "string") {
      return inner;
    }
    if (isStaticImageAsset(inner)) {
      return inner.src;
    }
  }
  return "";
}

const SKOPOS_LOGO_SRC = resolveStaticAssetSrc(skoposLogo);

export const TopToolbar = React.memo(function TopToolbar({
  title,
  saveStatus,
  viewMode,
  onViewModeChange,
  isPreviewPoppedOut = false,
  onOpenPopoutPreview,
  onFocusPopoutPreview,
  onDockPopoutPreview,
  onImportMarkdown,
  onImportZip,
  onImportFolder,
  onExportMarkdown,
  onExportZip,
  onExportHtml,
  isExportingHtml = false,
  onExportDocx,
  isExportingDocx = false,
  onPrint,
  isPreparingPrint = false,
  isSidebarOpen,
  onToggleSidebar,
  isSettingsOpen,
  onToggleSettings,
  onOpenAbout,
  locale: propLocale,
  onLocaleChange,
}: TopToolbarProps) {
  const { locale: ctxLocale, dict } = useI18n();
  const activeLocale = propLocale ?? ctxLocale;
  const tb = dict.toolbar;

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const fileMenuRef = useRef<HTMLDivElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const fileTriggerRef = useRef<HTMLButtonElement>(null);
  const exportTriggerRef = useRef<HTMLButtonElement>(null);

  const [openMenu, setOpenMenu] = useState<"file" | "export" | null>(null);
  const hasSecondaryExports = Boolean(onExportHtml || onExportDocx);
  const activeMenu = openMenu === "export" && !hasSecondaryExports ? null : openMenu;
  const isExportingSecondary = isExportingHtml || isExportingDocx;
  const runAndClose = (action: () => void) => () => {
    setOpenMenu(null);
    action();
  };

  useEffect(() => {
    if (!activeMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (e.target instanceof Node && !fileMenuRef.current?.contains(e.target) && !exportMenuRef.current?.contains(e.target)) {
        setOpenMenu(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      const trigger = activeMenu === "file" ? fileTriggerRef.current : exportTriggerRef.current;
      setOpenMenu(null);
      trigger?.focus();
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("click", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("click", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [activeMenu]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    if (isZipFile(file) && onImportZip) {
      onImportZip(file);
      return;
    }
    const text = await file.text();
    onImportMarkdown(text, file.name);
  };

  const handleFolderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    onImportFolder(files);
    e.target.value = "";
  };

  return (
    <header className="no-print flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-4 text-slate-100">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-expanded={isSidebarOpen}
          aria-label={tb.toggleSidebarAria}
          title={tb.toggleSidebarAria}
          className={paneToggleClass(isSidebarOpen)}
        >
          <PanelLeft className="h-4 w-4" aria-hidden="true" />
        </button>

        <div className="flex items-center">
          <img
            src={SKOPOS_LOGO_SRC}
            alt="Skopos Publisher"
            className="h-9 w-auto shrink-0"
          />
        </div>

        <span className="shrink-0 text-slate-700">/</span>

        <span className="max-w-[280px] truncate text-sm font-medium text-slate-200 xl:max-w-[380px]">
          {title || dict.common.untitledDocument}
        </span>

        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
          {saveStatus === "saving" || saveStatus === "loading" ? (
            <>
              <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none text-amber-400" />
              <span>{tb.editingStatus}</span>
            </>
          ) : (
            <>
              <CheckCircle2 className="h-3 w-3 text-emerald-400" />
              <span>{tb.savedStatus}</span>
            </>
          )}
        </span>
      </div>

      <div className="flex items-center gap-2">
        {isPreviewPoppedOut ? (
          <div
            role="status"
            className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/50 bg-sky-500/15 px-2.5 py-1 text-xs text-sky-200"
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <span className="font-medium">{tb.popoutActiveLabel}</span>
            {onFocusPopoutPreview && (
              <button
                type="button"
                onClick={onFocusPopoutPreview}
                title={tb.focusPopoutTitle}
                className={`rounded px-2 py-0.5 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/25 hover:text-white ${FOCUS_RING}`}
              >
                {tb.focusPopoutButton}
              </button>
            )}
            {onDockPopoutPreview && (
              <button
                type="button"
                onClick={onDockPopoutPreview}
                title={tb.dockPopoutTitle}
                className={`rounded bg-sky-600/50 px-2 py-0.5 text-[11px] font-semibold text-white transition hover:bg-sky-600/80 ${FOCUS_RING}`}
              >
                {tb.dockPopoutButton}
              </button>
            )}
          </div>
        ) : (
          <>
            <div
              role="group"
              aria-label={tb.viewModeGroupAria}
              className="flex items-center rounded-md border border-slate-700 bg-slate-950 p-0.5"
            >
              <button
                type="button"
                aria-pressed={viewMode === "editor"}
                onClick={() => onViewModeChange("editor")}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition ${FOCUS_RING} ${
                  viewMode === "editor"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <FileCode2 className="h-3.5 w-3.5" />
                <span className="hidden md:inline">{tb.viewEditorOnly}</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "split"}
                onClick={() => onViewModeChange("split")}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition ${FOCUS_RING} ${
                  viewMode === "split"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                <span className="hidden md:inline">{tb.viewSplit}</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "preview"}
                onClick={() => onViewModeChange("preview")}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition ${FOCUS_RING} ${
                  viewMode === "preview"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Eye className="h-3.5 w-3.5" />
                <span className="hidden md:inline">{tb.viewPreviewOnly}</span>
              </button>
            </div>

            {onOpenPopoutPreview && (
              <button
                type="button"
                onClick={onOpenPopoutPreview}
                title={tb.openPopoutTitle}
                aria-label={tb.openPopoutAria}
                className={`rounded-md border border-slate-700 bg-slate-800 p-1.5 text-slate-300 transition hover:border-sky-500/60 hover:bg-slate-700 hover:text-white ${FOCUS_RING}`}
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            )}
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept=".md,.markdown,.txt,.zip"
          className="hidden"
          onChange={handleFileChange}
        />

        <input
          ref={folderInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={handleFolderChange}
          {...({
            webkitdirectory: "",
            directory: "",
          } as React.InputHTMLAttributes<HTMLInputElement>)}
        />

        <div ref={fileMenuRef} className="relative">
          <button
            ref={fileTriggerRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={activeMenu === "file"}
            onClick={() => setOpenMenu((p) => (p === "file" ? null : "file"))}
            className={menuTriggerClass(activeMenu === "file")}
          >
            <FolderOpen className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
            <span>{tb.fileMenu}</span>
            <ChevronDown className="h-3 w-3 opacity-70" aria-hidden="true" />
          </button>

          {activeMenu === "file" && (
            <div role="menu" aria-label={tb.fileMenu} className={MENU_PANEL_CLASS}>
              <button type="button" role="menuitem" title={tb.importFolderTitle} onClick={runAndClose(() => folderInputRef.current?.click())} className={MENU_ITEM_CLASS}>
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
                <span>{tb.importFolder}</span>
              </button>
              <button type="button" role="menuitem" title={tb.importMdTitle} onClick={runAndClose(() => fileInputRef.current?.click())} className={MENU_ITEM_CLASS}>
                <Upload className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                <span>{tb.importMd}</span>
              </button>
              <div role="separator" className="my-1 h-px bg-slate-800" />
              <button type="button" role="menuitem" onClick={runAndClose(onExportMarkdown)} className={MENU_ITEM_CLASS}>
                <Download className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                <span>{tb.exportMd}</span>
              </button>
              {onExportZip && (
                <button type="button" role="menuitem" title={tb.exportZipTitle} onClick={runAndClose(onExportZip)} className={MENU_ITEM_CLASS}>
                  <Archive className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
                  <span>{tb.exportZip}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {onLocaleChange && (
          <div
            role="group"
            aria-label={tb.languageGroupAria}
            className="flex items-center rounded-md border border-slate-700 bg-slate-950 p-0.5 text-[11px]"
          >
            <button
              type="button"
              aria-pressed={activeLocale === "ja"}
              title={tb.languageJaTitle}
              onClick={() => onLocaleChange("ja")}
              className={`rounded px-1.5 py-1 font-semibold transition ${FOCUS_RING} ${
                activeLocale === "ja"
                  ? "bg-slate-800 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              JA
            </button>
            <button
              type="button"
              aria-pressed={activeLocale === "en"}
              title={tb.languageEnTitle}
              onClick={() => onLocaleChange("en")}
              className={`rounded px-1.5 py-1 font-semibold transition ${FOCUS_RING} ${
                activeLocale === "en"
                  ? "bg-slate-800 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              EN
            </button>
          </div>
        )}

        {onOpenAbout && (
          <button
            type="button"
            onClick={onOpenAbout}
            aria-label={tb.helpAria}
            title={tb.helpTitle}
            className={`rounded-md border border-slate-700 bg-slate-800 p-1.5 text-slate-300 transition hover:bg-slate-700 hover:text-white ${FOCUS_RING}`}
          >
            <HelpCircle className="h-4 w-4" aria-hidden="true" />
          </button>
        )}

        {hasSecondaryExports && (
          <div ref={exportMenuRef} className="relative">
            <button
              ref={exportTriggerRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={activeMenu === "export"}
              aria-busy={isExportingSecondary || undefined}
              onClick={() => setOpenMenu((p) => (p === "export" ? null : "export"))}
              className={menuTriggerClass(activeMenu === "export")}
            >
              {isExportingSecondary ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none text-sky-400" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
              )}
              <span>{tb.exportMenu}</span>
              <ChevronDown className="h-3 w-3 opacity-70" aria-hidden="true" />
            </button>

            {activeMenu === "export" && (
              <div role="menu" aria-label={tb.exportMenu} className={MENU_PANEL_CLASS}>
                {onExportHtml && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={runAndClose(onExportHtml)}
                    disabled={isExportingHtml}
                    aria-busy={isExportingHtml || undefined}
                    title={dict.exportHtml.buttonTitle}
                    className={MENU_ITEM_CLASS}
                  >
                    {isExportingHtml ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <FileCode2 className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />}
                    <span>{isExportingHtml ? dict.exportHtml.exporting : dict.exportHtml.buttonLabel}</span>
                  </button>
                )}
                {onExportDocx && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={runAndClose(onExportDocx)}
                    disabled={isExportingDocx}
                    aria-busy={isExportingDocx || undefined}
                    title={dict.exportDocx.buttonTitle}
                    className={MENU_ITEM_CLASS}
                  >
                    {isExportingDocx ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <FileText className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />}
                    <span>{isExportingDocx ? dict.exportDocx.exporting : dict.exportDocx.buttonLabel}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onPrint}
          disabled={isPreparingPrint}
          aria-busy={isPreparingPrint || undefined}
          className={`inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-sky-500 disabled:cursor-wait disabled:opacity-70 ${FOCUS_RING}`}
        >
          {isPreparingPrint ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
          ) : (
            <Printer className="h-3.5 w-3.5" />
          )}
          <span>{isPreparingPrint ? tb.preparingPrint : tb.printPdf}</span>
        </button>

        <span aria-hidden="true" className="h-5 w-px bg-slate-700" />

        <button
          type="button"
          onClick={onToggleSettings}
          aria-expanded={isSettingsOpen}
          aria-label={tb.toggleSettingsAria}
          title={tb.toggleSettingsAria}
          className={paneToggleClass(isSettingsOpen)}
        >
          <PanelRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
});
