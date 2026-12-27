"use client";

import React from "react";
import { ChevronRight, Palette, RotateCcw } from "lucide-react";
import type {
  DocumentFrontmatter,
  DocumentTheme,
  FontFamilyOption,
  HeadingHighlightMode,
  HeadingNumberingMode,
} from "@/types/document";
import { useI18n } from "../I18nProvider";

const THEME_BASE: Array<{
  id: DocumentTheme;
  name: string;
  descKey: "themeBusinessDesc" | "themeTechnicalDesc" | "themeMinimalDesc";
  coverBg: string;
  accentBg: string;
  lineColor: string;
  defaultPrimary: string;
  defaultAccent: string;
}> = [
  {
    id: "business",
    name: "Business",
    descKey: "themeBusinessDesc",
    coverBg: "bg-[#1e3a5f]",
    accentBg: "bg-[#2563eb]",
    lineColor: "bg-slate-300",
    defaultPrimary: "#1e3a5f",
    defaultAccent: "#2563eb",
  },
  {
    id: "technical",
    name: "Technical",
    descKey: "themeTechnicalDesc",
    coverBg: "bg-slate-900",
    accentBg: "bg-sky-500",
    lineColor: "bg-slate-300",
    defaultPrimary: "#0f172a",
    defaultAccent: "#0284c7",
  },
  {
    id: "minimal",
    name: "Minimal",
    descKey: "themeMinimalDesc",
    coverBg: "bg-white border border-zinc-300",
    accentBg: "bg-zinc-900",
    lineColor: "bg-zinc-300",
    defaultPrimary: "#18181b",
    defaultAccent: "#52525b",
  },
];

export interface ThemeSettingsSectionProps {
  frontmatter: DocumentFrontmatter;
  onUpdateField: <K extends keyof DocumentFrontmatter>(
    key: K,
    value: DocumentFrontmatter[K]
  ) => void;
  onResetThemeCustomization: () => void;
}

export function ThemeSettingsSection({
  frontmatter,
  onUpdateField,
  onResetThemeCustomization,
}: ThemeSettingsSectionProps) {
  const { locale, dict } = useI18n();
  const st = dict.settings;
  const isJa = locale !== "en";

  const activeThemeDefaults =
    THEME_BASE.find((t) => t.id === frontmatter.theme) ?? THEME_BASE[0];
  const displayPrimaryColor =
    frontmatter.primary_color || activeThemeDefaults.defaultPrimary;
  const displayAccentColor =
    frontmatter.accent_color || activeThemeDefaults.defaultAccent;
  const themeBadge = activeThemeDefaults.name;

  return (
    <details className="mdpub-settings-details rounded-lg border border-slate-800 bg-slate-900 open:border-slate-700">
      <summary className="mdpub-settings-summary sticky top-0 z-10 flex cursor-pointer select-none items-center justify-between gap-2 rounded-lg border-b border-l-2 border-transparent bg-slate-800 px-3 py-2.5 font-semibold text-slate-100 hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400">
        <span className="flex min-w-0 items-center gap-2">
          <Palette className="mdpub-settings-icon h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="mdpub-settings-title truncate">
            {st.sectionTheme}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span
            data-testid="settings-badge-theme"
            className="max-w-[110px] truncate rounded border px-1.5 py-0.5 text-[10px] font-medium border-slate-700 bg-slate-900 text-slate-300"
          >
            {themeBadge}
          </span>
          <ChevronRight className="mdpub-details-chevron h-3.5 w-3.5 text-slate-400" />
        </span>
      </summary>

      <div className="space-y-3 px-3 pb-3.5 pt-3">
        <h4 className="text-[11px] font-medium text-slate-400">
          {isJa ? "テーマ" : "Theme"}
        </h4>
        <div className="space-y-2">
          {THEME_BASE.map((card) => {
            const selected = frontmatter.theme === card.id;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => onUpdateField("theme", card.id)}
                className={`flex w-full items-center gap-3 rounded-md border p-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                  selected
                    ? "border-sky-500 bg-sky-500/10"
                    : "border-slate-700 bg-slate-950/70 hover:border-slate-600"
                }`}
              >
                <div className="flex h-12 w-9 shrink-0 flex-col overflow-hidden rounded-sm bg-white shadow-sm">
                  <div className={`h-4 w-full ${card.coverBg}`} />
                  <div className="flex flex-1 flex-col justify-center gap-1 p-1">
                    <div
                      className={`h-1 w-5 rounded-full ${card.accentBg}`}
                    />
                    <div className={`h-0.5 w-full ${card.lineColor}`} />
                    <div className={`h-0.5 w-4/5 ${card.lineColor}`} />
                  </div>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-white">{card.name}</div>
                  <div className="truncate text-[11px] text-slate-400">
                    {st[card.descKey]}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="space-y-2.5 rounded-md border border-slate-800 bg-slate-950/60 p-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-300">
              {st.themeCustomizeTitle}
            </span>
            <button
              type="button"
              onClick={onResetThemeCustomization}
              title={st.themeResetTitle}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <RotateCcw className="h-3 w-3" />
              <span>{dict.common.resetToDefault}</span>
            </button>
          </div>

          <h4 className="border-t border-slate-800 pt-2.5 text-[11px] font-medium text-slate-400">
            {isJa ? "配色" : "Colors"}
          </h4>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[10px] text-slate-400">
                {st.primaryColor}
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="color"
                  value={displayPrimaryColor}
                  onChange={(e) =>
                    onUpdateField("primary_color", e.target.value)
                  }
                  className="h-6 w-7 shrink-0 cursor-pointer rounded border border-slate-700 bg-transparent p-0"
                />
                <input
                  type="text"
                  placeholder={activeThemeDefaults.defaultPrimary}
                  value={frontmatter.primary_color}
                  onChange={(e) =>
                    onUpdateField("primary_color", e.target.value)
                  }
                  className="w-full min-w-0 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-[10px] text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[10px] text-slate-400">
                {st.accentColor}
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="color"
                  value={displayAccentColor}
                  onChange={(e) =>
                    onUpdateField("accent_color", e.target.value)
                  }
                  className="h-6 w-7 shrink-0 cursor-pointer rounded border border-slate-700 bg-transparent p-0"
                />
                <input
                  type="text"
                  placeholder={activeThemeDefaults.defaultAccent}
                  value={frontmatter.accent_color}
                  onChange={(e) =>
                    onUpdateField("accent_color", e.target.value)
                  }
                  className="w-full min-w-0 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-[10px] text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[10px] text-slate-400">
              {st.headingHighlight}
            </label>
            <select
              value={frontmatter.heading_highlight}
              onChange={(e) =>
                onUpdateField(
                  "heading_highlight",
                  e.target.value as HeadingHighlightMode
                )
              }
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <option value="tinted">{st.headingHighlightTinted}</option>
              <option value="solid">{st.headingHighlightSolid}</option>
              <option value="none">{st.headingHighlightNone}</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="heading-numbering-select"
              className="mb-1 block text-[10px] text-slate-400"
            >
              {st.headingNumbering}
            </label>
            <select
              id="heading-numbering-select"
              value={frontmatter.heading_numbering}
              onChange={(e) => {
                const value = e.target.value;
                if (
                  value === "none" ||
                  value === "decimal" ||
                  value === "chapter" ||
                  value === "chapter-section"
                ) {
                  onUpdateField(
                    "heading_numbering",
                    value satisfies HeadingNumberingMode
                  );
                }
              }}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <option value="none">{st.headingNumberingNone}</option>
              <option value="decimal">{st.headingNumberingDecimal}</option>
              <option value="chapter">{st.headingNumberingChapter}</option>
              <option value="chapter-section">
                {st.headingNumberingChapterSection}
              </option>
            </select>
          </div>

          <h4 className="border-t border-slate-800 pt-2.5 text-[11px] font-medium text-slate-400">
            {isJa ? "フォント" : "Font"}
          </h4>

          <div>
            <label className="mb-1 block text-[10px] text-slate-400">
              {st.bodyFont}
            </label>
            <select
              value={frontmatter.font_family}
              onChange={(e) =>
                onUpdateField(
                  "font_family",
                  e.target.value as FontFamilyOption
                )
              }
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <option value="theme">{st.fontTheme}</option>
              <option value="sans">{st.fontSans}</option>
              <option value="serif">{st.fontSerif}</option>
            </select>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-[10px]">
              <span className="text-slate-400">{st.fontSize}</span>
              <span className="font-mono text-sky-300">
                {frontmatter.font_size}pt
              </span>
            </div>
            <input
              type="range"
              min={9}
              max={12}
              step={0.5}
              value={frontmatter.font_size}
              onChange={(e) =>
                onUpdateField("font_size", Number(e.target.value))
              }
              className="h-1.5 w-full cursor-pointer accent-sky-500"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-[10px]">
              <span className="text-slate-400">{st.lineHeight}</span>
              <span className="font-mono text-sky-300">
                {frontmatter.line_height.toFixed(1)}
              </span>
            </div>
            <input
              type="range"
              min={1.4}
              max={2.0}
              step={0.1}
              value={frontmatter.line_height}
              onChange={(e) =>
                onUpdateField("line_height", Number(e.target.value))
              }
              className="h-1.5 w-full cursor-pointer accent-sky-500"
            />
          </div>
        </div>
      </div>
    </details>
  );
}
