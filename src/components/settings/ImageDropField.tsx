"use client";

import React, { useRef, useState } from "react";
import { ImagePlus, Trash2 } from "lucide-react";
import {
  processUploadedImageFile,
  type ImageUploadPurpose,
} from "@/lib/image-processing";
import type { SharedAssetSummary } from "@/hooks/useIndexedDbStorage";
import { useI18n } from "../I18nProvider";

export interface ImageDropFieldProps {
  label: string;
  value: string;
  resolvedSrc: string;
  assetPrefix: string;
  uploadPurpose: ImageUploadPurpose;
  sharedAssets?: SharedAssetSummary[];
  onSave: (assetId: string, dataUrl: string, label?: string) => Promise<void>;
  onChangeValue: (nextVal: string) => void;
  onError?: (title: string, message: string) => void;
}

export function ImageDropField({
  label,
  resolvedSrc,
  assetPrefix,
  uploadPurpose,
  sharedAssets = [],
  onSave,
  onChangeValue,
  onError,
}: ImageDropFieldProps) {
  const { locale, dict, format } = useI18n();
  const st = dict.settings;
  const [isDragging, setIsDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const processFile = async (file: File) => {
    setLocalError(null);
    try {
      const processed = await processUploadedImageFile(file, uploadPurpose, {
        locale,
      });
      const newId = `${assetPrefix}${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 5)}`;
      await onSave(newId, processed.dataUrl, file.name);
      onChangeValue(newId);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : st.imageLoadErrorFallback;
      setLocalError(message);
      onError?.(st.imageLoadErrorTitle, message);
    }
  };

  return (
    <div className="space-y-1.5">
      <label className="block text-[11px] text-slate-400">{label}</label>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) processFile(file);
          e.target.value = "";
        }}
      />

      {resolvedSrc ? (
        <div className="flex items-center justify-between rounded border border-slate-700 bg-slate-950 p-2">
          <img
            src={resolvedSrc}
            alt={label}
            className="max-h-10 max-w-[160px] object-contain"
          />
          <button
            type="button"
            onClick={() => onChangeValue("")}
            title={st.imageRemoveTitle}
            aria-label={format(st.imageRemoveAria, { label })}
            className="rounded p-1.5 text-red-400 hover:bg-red-950/50"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) processFile(file);
          }}
          role="button"
          tabIndex={0}
          aria-label={format(st.imageDropAria, { label })}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          className={`flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed px-3 py-3 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
            isDragging
              ? "border-sky-400 bg-sky-500/10"
              : "border-slate-700 bg-slate-950/60 hover:border-slate-500"
          }`}
        >
          <ImagePlus className="mb-1 h-4 w-4 text-slate-400" />
          <span className="text-[10px] text-slate-300">{st.imageDropHint}</span>
        </div>
      )}
      {!resolvedSrc && sharedAssets.length > 0 && (
        <select
          value=""
          aria-label={format(st.imageSelectSharedAria, { label })}
          onChange={(e) => {
            if (e.target.value) {
              setLocalError(null);
              onChangeValue(e.target.value);
            }
          }}
          className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200 focus:border-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        >
          <option value="">{st.imageSelectSharedPlaceholder}</option>
          {sharedAssets.map((item) => (
            <option key={item.assetId} value={item.assetId}>
              {item.label}
            </option>
          ))}
        </select>
      )}
      {localError && (
        <p role="alert" className="text-[10px] leading-relaxed text-amber-300">
          {localError}
        </p>
      )}
    </div>
  );
}
