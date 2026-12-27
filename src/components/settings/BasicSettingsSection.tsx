"use client";

import React from "react";
import { ChevronRight, Type } from "lucide-react";
import type {
  DocumentFrontmatter,
  PageOrientation,
  PageSize,
} from "@/types/document";
import { useI18n } from "../I18nProvider";

export interface BasicSettingsSectionProps {
  frontmatter: DocumentFrontmatter;
  onUpdateField: <K extends keyof DocumentFrontmatter>(
    key: K,
    value: DocumentFrontmatter[K]
  ) => void;
  onChangeDocumentLang: (rawValue: string) => void;
}

export function BasicSettingsSection({
  frontmatter,
  onUpdateField,
  onChangeDocumentLang,
}: BasicSettingsSectionProps) {
  const { locale, dict } = useI18n();
  const st = dict.settings;
  const isJa = locale !== "en";
  const basicBadge =
    frontmatter.orientation === "landscape"
      ? `${frontmatter.page_size} ${isJa ? "横" : "Landscape"}`
      : frontmatter.page_size;

  return (
    <details
      open
      className="mdpub-settings-details rounded-lg border border-slate-800 bg-slate-900 open:border-slate-700"
    >
      <summary className="mdpub-settings-summary sticky top-0 z-10 flex cursor-pointer select-none items-center justify-between gap-2 rounded-lg border-b border-l-2 border-transparent bg-slate-800 px-3 py-2.5 font-semibold text-slate-100 hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400">
        <span className="flex min-w-0 items-center gap-2">
          <Type className="mdpub-settings-icon h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="mdpub-settings-title truncate">
            {st.sectionBasic}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span
            data-testid="settings-badge-basic"
            className="max-w-[110px] truncate rounded border px-1.5 py-0.5 text-[10px] font-medium border-slate-700 bg-slate-900 text-slate-300"
          >
            {basicBadge}
          </span>
          <ChevronRight className="mdpub-details-chevron h-3.5 w-3.5 text-slate-400" />
        </span>
      </summary>

      <div className="space-y-3 px-3 pb-3.5 pt-3">
        <div>
          <label className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
            <span>{st.fieldTitle}</span>
            <span className="text-[10px] text-slate-500">
              {st.fieldTitleHint}
            </span>
          </label>
          <textarea
            rows={2}
            value={frontmatter.title}
            onChange={(e) => onUpdateField("title", e.target.value)}
            className="mdpub-auto-textarea w-full resize-y rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs leading-relaxed text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          />
        </div>

        <div>
          <label className="mb-1 block text-[11px] text-slate-400">
            {st.fieldSubtitle}
          </label>
          <input
            type="text"
            value={frontmatter.subtitle}
            onChange={(e) => onUpdateField("subtitle", e.target.value)}
            className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">
              {st.fieldAuthor}
            </label>
            <input
              type="text"
              value={frontmatter.author}
              onChange={(e) => onUpdateField("author", e.target.value)}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">
              {st.fieldDate}
            </label>
            <input
              type="text"
              value={frontmatter.date}
              onChange={(e) => onUpdateField("date", e.target.value)}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-[11px] text-slate-400">
            {st.fieldRecipient}
          </label>
          <input
            type="text"
            placeholder={st.fieldRecipientPlaceholder}
            value={frontmatter.recipient}
            onChange={(e) => onUpdateField("recipient", e.target.value)}
            className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">
              {st.fieldPageSize}
            </label>
            <select
              value={frontmatter.page_size}
              onChange={(e) =>
                onUpdateField("page_size", e.target.value as PageSize)
              }
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <option value="A4">A4 (210×297mm)</option>
              <option value="A5">A5 (148×210mm)</option>
              <option value="B5">B5 (182×257mm)</option>
              <option value="Letter">Letter</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-400">
              {st.fieldOrientation}
            </label>
            <select
              value={frontmatter.orientation}
              onChange={(e) =>
                onUpdateField(
                  "orientation",
                  e.target.value as PageOrientation
                )
              }
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <option value="portrait">{st.orientationPortrait}</option>
              <option value="landscape">{st.orientationLandscape}</option>
            </select>
          </div>
        </div>

        <div>
          <label
            htmlFor="doc-lang-select"
            className="mb-1 block text-[11px] text-slate-400"
          >
            {st.fieldDocumentLang}
          </label>
          <select
            id="doc-lang-select"
            value={frontmatter.lang ?? ""}
            onChange={(e) => onChangeDocumentLang(e.target.value)}
            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <option value="">{st.documentLangAuto}</option>
            <option value="ja">{st.documentLangJa}</option>
            <option value="en">{st.documentLangEn}</option>
          </select>
        </div>
      </div>
    </details>
  );
}
