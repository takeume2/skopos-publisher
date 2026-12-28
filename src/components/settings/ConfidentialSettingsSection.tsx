"use client";

import React from "react";
import { ChevronRight, ShieldAlert } from "lucide-react";
import { resolveDocumentLang } from "@/types/document";
import type { ConfidentialMode, DocumentFrontmatter } from "@/types/document";
import { useI18n } from "../I18nProvider";

const CONFIDENTIAL_LABEL_PRESETS_JA = [
  "CONFIDENTIAL",
  "社外秘",
  "取扱注意",
  "極秘",
] as const;

const CONFIDENTIAL_LABEL_PRESETS_EN = [
  "CONFIDENTIAL",
  "INTERNAL USE ONLY",
  "RESTRICTED",
  "DRAFT",
] as const;

export interface ConfidentialSettingsSectionProps {
  frontmatter: DocumentFrontmatter;
  onUpdateField: <K extends keyof DocumentFrontmatter>(
    key: K,
    value: DocumentFrontmatter[K]
  ) => void;
}

export function ConfidentialSettingsSection({
  frontmatter,
  onUpdateField,
}: ConfidentialSettingsSectionProps) {
  const { locale, dict } = useI18n();
  const st = dict.settings;
  const isJa = locale !== "en";

  const resolvedDocLang = resolveDocumentLang(frontmatter.lang, locale);
  const confidentialPresets =
    resolvedDocLang === "en"
      ? CONFIDENTIAL_LABEL_PRESETS_EN
      : CONFIDENTIAL_LABEL_PRESETS_JA;

  const isConfidentialActive = frontmatter.confidential_mode !== "none";
  const confidentialBadge =
    frontmatter.confidential_mode === "strict"
      ? isJa
        ? "厳格"
        : "Strict"
      : frontmatter.confidential_mode === "standard"
        ? isJa
          ? "標準"
          : "Standard"
        : isJa
          ? "なし"
          : "None";

  const modeOptions: Array<{
    value: ConfidentialMode;
    label: string;
    desc: string;
  }> = [
    { value: "none", label: st.confNoneLabel, desc: st.confNoneDesc },
    { value: "standard", label: st.confStandardLabel, desc: st.confStandardDesc },
    { value: "strict", label: st.confStrictLabel, desc: st.confStrictDesc },
  ];

  return (
    <details
      className="mdpub-settings-details rounded-lg border border-slate-800 bg-slate-900 open:border-slate-700"
      data-confidential-active={isConfidentialActive ? "true" : undefined}
    >
      <summary className="mdpub-settings-summary sticky top-0 z-10 flex cursor-pointer select-none items-center justify-between gap-2 rounded-lg border-b border-l-2 border-transparent bg-slate-800 px-3 py-2.5 font-semibold text-slate-100 hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400">
        <span className="flex min-w-0 items-center gap-2">
          <ShieldAlert className="mdpub-settings-icon h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="mdpub-settings-title truncate">
            {st.sectionConfidential}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span
            data-testid="settings-badge-confidential"
            className={`max-w-[110px] truncate rounded border px-1.5 py-0.5 text-[10px] font-medium ${
              isConfidentialActive
                ? "border-amber-600 bg-amber-950 text-amber-300"
                : "border-slate-700 bg-slate-900 text-slate-300"
            }`}
          >
            {confidentialBadge}
          </span>
          <ChevronRight className="mdpub-details-chevron h-3.5 w-3.5 text-slate-400" />
        </span>
      </summary>

      <div className="space-y-3 px-3 pb-3.5 pt-3">
        <div className="space-y-1.5">
          {modeOptions.map((opt) => {
            const active = frontmatter.confidential_mode === opt.value;
            return (
              <label
                key={opt.value}
                className={`flex cursor-pointer items-start gap-2 rounded border p-2 transition ${
                  active
                    ? "border-amber-500/70 bg-amber-500/10"
                    : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                }`}
              >
                <input
                  type="radio"
                  name="confidential_mode"
                  value={opt.value}
                  checked={active}
                  onChange={() => onUpdateField("confidential_mode", opt.value)}
                  className="mt-0.5 accent-amber-500"
                />
                <div className="min-w-0">
                  <div className="font-medium text-white">{opt.label}</div>
                  <div className="text-[10px] text-slate-400">{opt.desc}</div>
                </div>
              </label>
            );
          })}
        </div>

        {frontmatter.confidential_mode !== "none" && (
          <div className="space-y-2 rounded border border-slate-800 bg-slate-950/60 p-2.5">
            <div>
              <label className="mb-1 block text-[10px] text-slate-400">
                {st.confLabelField}
              </label>
              <input
                type="text"
                value={frontmatter.confidential_label}
                onChange={(e) => onUpdateField("confidential_label", e.target.value)}
                className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white focus:border-amber-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {confidentialPresets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onUpdateField("confidential_label", preset)}
                  className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-300 hover:bg-slate-700"
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </details>
  );
}
