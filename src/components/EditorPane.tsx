"use client";

import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import CodeMirror, { ReactCodeMirrorRef } from "@uiw/react-codemirror";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { oneDark } from "@codemirror/theme-one-dark";
import { search } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import {
  classifyEditorDrop,
  isFileDragEvent,
  resolveDropInsertPosition,
} from "@/lib/editor-drop";
import { findEmbeddedBase64Images, type Base64AssetReplacement } from "@/lib/extract-base64-images";
import {
  computeColWidthsDirectiveEdit,
  computeTableAlignmentEdit,
  detectTableAtCursorLine,
  type MarkdownTableContext,
  type TableColumnAlignment,
  type TextRangeEdit,
} from "@/lib/table-col-widths";
import { FormatSnippet, FormatToolbar } from "./FormatToolbar";
import { useI18n } from "./I18nProvider";
import { TableColWidthsPopover } from "./TableColWidthsPopover";

export interface EditorJumpRequest {
  line: number;
  requestId: number;
  align?: "start" | "center";
}

export interface EditorChangeSpec {
  from: number;
  to: number;
  insert: string;
}

export interface EditorTransformRequest {
  requestId: number;
  computeChanges: (docText: string, selection?: { from: number; to: number }) => EditorChangeSpec[] | null;
  userEvent?: string;
  placeCaretAfterInsert?: boolean;
}

export interface ExtractBase64ActionResult { replacements: Base64AssetReplacement[]; nextMarkdown: string; notice?: string; }

interface EditorPaneProps {
  value: string;
  onChange: (value: string) => void;
  onUploadImage?: (file: File) => Promise<string>;
  onExtractBase64Images?: (sourceMarkdown: string) => Promise<ExtractBase64ActionResult | null>;
  jumpRequest?: EditorJumpRequest | null;
  editRequest?: EditorTransformRequest | null;
  onCursorLineChange?: (line: number) => void;
}

interface CursorPositionHandle { update: (line: number, col: number) => void; }
const CursorPositionDisplay = React.memo(function CursorPositionDisplay({ ref }: { ref?: React.Ref<CursorPositionHandle> }) {
  const { dict, format } = useI18n();
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  useImperativeHandle(ref, () => ({ update: (line, col) => setCursor((prev) => (prev.line === line && prev.col === col ? prev : { line, col })) }), []);
  return <div>{format(dict.editor.cursorPosition, { line: cursor.line, col: cursor.col })}</div>;
});
function isTableContextEqual(a: MarkdownTableContext | null, b: MarkdownTableContext | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.tableStartLine !== b.tableStartLine || a.tableEndLine !== b.tableEndLine || a.directiveLine !== b.directiveLine || a.columnCount !== b.columnCount || a.headers.length !== b.headers.length || a.alignments.length !== b.alignments.length) return false;
  const aw = a.widths, bw = b.widths;
  return a.headers.every((h, i) => h === b.headers[i]) && a.alignments.every((al, i) => al === b.alignments[i]) && (aw === bw || (aw !== null && bw !== null && aw.length === bw.length && aw.every((w, i) => w === bw[i])));
}

export const EDITOR_SCAN_DEBOUNCE_MS = 350;

export function countLines(text: string): number {
  if (!text) return 0;
  let count = 1;
  let pos = text.indexOf("\n");
  while (pos !== -1) {
    count += 1;
    pos = text.indexOf("\n", pos + 1);
  }
  return count;
}

export const EditorPane = React.memo(function EditorPane({
  value,
  onChange,
  onUploadImage,
  onExtractBase64Images,
  jumpRequest,
  editRequest,
  onCursorLineChange,
}: EditorPaneProps) {
  const { dict, format } = useI18n();
  const ed = dict.editor;
  const editorRef = useRef<ReactCodeMirrorRef>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const dropNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHandledJumpIdRef = useRef<number | null>(null);
  const pendingJumpRef = useRef<EditorJumpRequest | null>(null);
  const lastHandledEditIdRef = useRef<number | null>(null);
  const pendingEditRef = useRef<EditorTransformRequest | null>(null);
  const lastReportedLineRef = useRef<number>(1);
  const cursorLineRef = useRef<number>(1);
  const cursorDisplayRef = useRef<CursorPositionHandle>(null);
  const onCursorLineChangeRef = useRef(onCursorLineChange);
  onCursorLineChangeRef.current = onCursorLineChange;
  const [dropNotice, setDropNotice] = useState<string | null>(null);
  const [isColWidthsOpen, setIsColWidthsOpen] = useState<boolean>(false);
  const [isExtractingBase64, setIsExtractingBase64] = useState<boolean>(false);
  const valueRef = useRef<string>(value);
  valueRef.current = value;
  const lastBase64ScanValueRef = useRef<string>(value);
  const [embeddedBase64Count, setEmbeddedBase64Count] = useState<number>(
    () => findEmbeddedBase64Images(value).length
  );

  useEffect(() => {
    if (lastBase64ScanValueRef.current === value) return;
    const timer = setTimeout(() => {
      lastBase64ScanValueRef.current = value;
      const nextCount = findEmbeddedBase64Images(value).length;
      setEmbeddedBase64Count((prev) => (prev === nextCount ? prev : nextCount));
    }, EDITOR_SCAN_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [value]);

  const tableContextTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTableSyncRef = useRef<{ value: string; line: number }>({
    value,
    line: 1,
  });
  const [activeTableContext, setActiveTableContext] = useState<MarkdownTableContext | null>(() => detectTableAtCursorLine(value, 1));
  const syncActiveTableContext = useCallback((docText: string, line: number) => {
    if (tableContextTimerRef.current) {
      clearTimeout(tableContextTimerRef.current);
      tableContextTimerRef.current = null;
    }
    lastTableSyncRef.current = { value: docText, line };
    const next = detectTableAtCursorLine(docText, line);
    setActiveTableContext((prev) => (isTableContextEqual(prev, next) ? prev : next));
  }, []);

  useEffect(() => {
    if (!activeTableContext && isColWidthsOpen) {
      setIsColWidthsOpen(false);
    }
  }, [activeTableContext, isColWidthsOpen]);

  const getCurrentEditorDocText = useCallback(() => {
    const doc = editorRef.current?.view?.state?.doc;
    const hasCustomToString =
      typeof doc?.toString === "function" &&
      doc.toString !== Object.prototype.toString;
    return hasCustomToString ? doc.toString() : valueRef.current;
  }, []);

  const dispatchTableEdit = useCallback(
    (edit: TextRangeEdit | null) => {
      if (!edit) return;

      const view = editorRef.current?.view;
      if (view) {
        view.dispatch({
          changes: { from: edit.from, to: edit.to, insert: edit.insert },
        });
        return;
      }

      const base = valueRef.current;
      const nextDoc =
        base.slice(0, edit.from) + edit.insert + base.slice(edit.to);
      valueRef.current = nextDoc;
      onChange(nextDoc);
    },
    [onChange]
  );

  const applyTableColWidths = useCallback(
    (nextWidths: number[] | null) => {
      if (!activeTableContext) return;
      const edit = computeColWidthsDirectiveEdit(
        getCurrentEditorDocText(),
        activeTableContext,
        nextWidths
      );
      dispatchTableEdit(edit);
    },
    [activeTableContext, dispatchTableEdit, getCurrentEditorDocText]
  );

  const applyTableAlignments = useCallback(
    (nextAlignments: TableColumnAlignment[]) => {
      if (!activeTableContext) return;
      const edit = computeTableAlignmentEdit(
        getCurrentEditorDocText(),
        activeTableContext,
        nextAlignments
      );
      dispatchTableEdit(edit);
    },
    [activeTableContext, dispatchTableEdit, getCurrentEditorDocText]
  );

  const handleCloseColWidths = useCallback(() => {
    setIsColWidthsOpen(false);
    editorRef.current?.view?.focus();
  }, []);

  const executeJumpToLine = useCallback(
    (view: EditorView, line: number, align: "start" | "center" = "start") => {
      const doc = view.state?.doc;
      if (!doc || typeof doc.line !== "function") return;

      const totalLines = Math.max(1, doc.lines ?? 1);
      const clampedLine = Math.min(Math.max(1, Math.floor(line)), totalLines);
      const lineInfo = doc.line(clampedLine);

      const scrollEffect =
        typeof EditorView.scrollIntoView === "function"
          ? EditorView.scrollIntoView(
              lineInfo.from,
              align === "center" ? { y: "center" } : { y: "start", yMargin: 24 }
            )
          : undefined;

      if (scrollEffect) {
        view.dispatch({
          selection: { anchor: lineInfo.from, head: lineInfo.from },
          effects: scrollEffect,
        });
      } else {
        view.dispatch({
          selection: { anchor: lineInfo.from, head: lineInfo.from },
          scrollIntoView: true,
        });
      }
      view.focus();

      cursorLineRef.current = clampedLine;
      cursorDisplayRef.current?.update(clampedLine, 1);
      syncActiveTableContext(valueRef.current, clampedLine);
      if (lastReportedLineRef.current !== clampedLine) {
        lastReportedLineRef.current = clampedLine;
        onCursorLineChangeRef.current?.(clampedLine);
      }
    },
    [syncActiveTableContext]
  );

  useEffect(() => {
    if (!jumpRequest) return;
    if (jumpRequest.requestId === lastHandledJumpIdRef.current) return;

    const view = editorRef.current?.view;
    if (view) {
      lastHandledJumpIdRef.current = jumpRequest.requestId;
      pendingJumpRef.current = null;
      executeJumpToLine(view, jumpRequest.line, jumpRequest.align);
    } else {
      pendingJumpRef.current = jumpRequest;
    }
  }, [executeJumpToLine, jumpRequest]);

  useEffect(() => {
    const currentLine = cursorLineRef.current;
    if (
      lastTableSyncRef.current.value === value &&
      lastTableSyncRef.current.line === currentLine
    ) {
      return;
    }
    if (isColWidthsOpen) {
      syncActiveTableContext(value, currentLine);
      return;
    }
    if (tableContextTimerRef.current) {
      clearTimeout(tableContextTimerRef.current);
    }
    tableContextTimerRef.current = setTimeout(() => {
      tableContextTimerRef.current = null;
      syncActiveTableContext(valueRef.current, cursorLineRef.current);
    }, EDITOR_SCAN_DEBOUNCE_MS);
    return () => {
      if (tableContextTimerRef.current) {
        clearTimeout(tableContextTimerRef.current);
        tableContextTimerRef.current = null;
      }
    };
  }, [isColWidthsOpen, syncActiveTableContext, value]);

  const applyEditorChanges = useCallback(
    (view: EditorView, request: EditorTransformRequest) => {
      const doc = view.state?.doc;
      const hasCustomToString =
        typeof doc?.toString === "function" &&
        doc.toString !== Object.prototype.toString;
      const docText = hasCustomToString ? doc.toString() : valueRef.current;
      const mainSel = view.state?.selection?.main;
      const selection = mainSel && Number.isInteger(mainSel.from) && Number.isInteger(mainSel.to) ? { from: mainSel.from, to: mainSel.to } : undefined;
      const changes = request.computeChanges(docText, selection);
      if (!changes || changes.length === 0) return;

      const docLength =
        hasCustomToString && typeof doc?.length === "number"
          ? doc.length
          : docText.length;
      for (const change of changes) {
        if (
          !Number.isInteger(change.from) ||
          !Number.isInteger(change.to) ||
          change.from < 0 ||
          change.to < change.from ||
          change.to > docLength
        ) {
          return;
        }
      }

      const nextCaret = request.placeCaretAfterInsert && changes.length === 1 ? changes[0].from + changes[0].insert.length : undefined;
      view.dispatch({
        changes,
        ...(nextCaret !== undefined ? { selection: { anchor: nextCaret, head: nextCaret }, scrollIntoView: true } : {}),
        ...(request.userEvent ? { userEvent: request.userEvent } : {}),
      });
      view.focus?.();
    },
    []
  );

  useEffect(() => {
    if (!editRequest) return;
    if (editRequest.requestId === lastHandledEditIdRef.current) return;

    const view = editorRef.current?.view;
    if (view) {
      lastHandledEditIdRef.current = editRequest.requestId;
      pendingEditRef.current = null;
      applyEditorChanges(view, editRequest);
    } else {
      pendingEditRef.current = editRequest;
    }
  }, [applyEditorChanges, editRequest]);

  const handleCreateEditor = useCallback(
    (view: EditorView) => {
      const pending = pendingJumpRef.current;
      if (pending && pending.requestId !== lastHandledJumpIdRef.current) {
        lastHandledJumpIdRef.current = pending.requestId;
        pendingJumpRef.current = null;
        executeJumpToLine(view, pending.line, pending.align);
      }
      const pendingEdit = pendingEditRef.current;
      if (pendingEdit && pendingEdit.requestId !== lastHandledEditIdRef.current) {
        lastHandledEditIdRef.current = pendingEdit.requestId;
        pendingEditRef.current = null;
        applyEditorChanges(view, pendingEdit);
      }
    },
    [applyEditorChanges, executeJumpToLine]
  );

  const showDropNotice = useCallback((message: string) => {
    if (dropNoticeTimerRef.current) {
      clearTimeout(dropNoticeTimerRef.current);
    }
    setDropNotice(message);
    dropNoticeTimerRef.current = setTimeout(() => {
      setDropNotice(null);
      dropNoticeTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (dropNoticeTimerRef.current) {
        clearTimeout(dropNoticeTimerRef.current);
        dropNoticeTimerRef.current = null;
      }
    };
  }, []);

  const handleExtractBase64Images = useCallback(async () => {
    if (!onExtractBase64Images || isExtractingBase64 || embeddedBase64Count === 0) return;
    const sourceSnapshot = valueRef.current;
    setIsExtractingBase64(true);
    try {
      const result = await onExtractBase64Images(sourceSnapshot);
      if (!result) return;
      if (result.replacements.length > 0) {
        const view = editorRef.current?.view;
        if (view && typeof view.state?.doc?.toString === "function" && view.state.doc.toString() === sourceSnapshot) {
          view.dispatch({ changes: result.replacements });
        } else if (valueRef.current === sourceSnapshot) {
          onChange(result.nextMarkdown);
        }
      }
      if (result.notice) showDropNotice(result.notice);
    } catch (err) {
      showDropNotice(format(ed.extractBase64Failed, { reason: err instanceof Error ? err.message : ed.imageUploadFailed }));
    } finally { setIsExtractingBase64(false); }
  }, [ed.extractBase64Failed, ed.imageUploadFailed, embeddedBase64Count, format, isExtractingBase64, onChange, onExtractBase64Images, showDropNotice]);

  const handleInsert = useCallback((snippet: FormatSnippet) => {
    const view = editorRef.current?.view;
    if (!view) return;

    const { from, to } = view.state.selection.main;
    const selectedText = view.state.sliceDoc(from, to);
    const innerText = selectedText || snippet.placeholder || "";

    let prefix = snippet.before;
    if (snippet.block && from > 0) {
      const prevChar = view.state.sliceDoc(from - 1, from);
      if (prevChar !== "\n" && !prefix.startsWith("\n")) {
        prefix = "\n" + prefix;
      }
    }

    const suffix = snippet.after ?? "";
    const insertText = `${prefix}${innerText}${suffix}`;
    const anchorStart = from + prefix.length;
    const anchorEnd = anchorStart + innerText.length;

    view.dispatch({
      changes: { from, to, insert: insertText },
      selection: { anchor: anchorStart, head: anchorEnd },
      scrollIntoView: true,
    });
    view.focus();
  }, []);

  const insertImageFile = useCallback(
    async (file: File, targetPos?: number | null) => {
      if (!onUploadImage || !file.type.startsWith("image/")) return;
      let assetId: string;
      try {
        assetId = await onUploadImage(file);
      } catch (err) {
        showDropNotice(
          err instanceof Error ? err.message : ed.imageUploadFailed
        );
        return;
      }
      const altName = file.name.replace(/\.[^.]+$/, "") || "image";
      const imageMarkdown = `![${altName}](${assetId})`;

      if (typeof targetPos === "number") {
        const view = editorRef.current?.view;
        if (!view) return;
        const docLength = view.state.doc?.length;
        const clampedPos =
          typeof docLength === "number"
            ? Math.min(Math.max(0, targetPos), docLength)
            : Math.max(0, targetPos);
        const nextCaret = clampedPos + imageMarkdown.length;

        view.dispatch({
          changes: { from: clampedPos, to: clampedPos, insert: imageMarkdown },
          selection: { anchor: nextCaret, head: nextCaret },
          scrollIntoView: true,
        });
        view.focus();
        return;
      }

      handleInsert({
        label: "画像",
        before: imageMarkdown,
        block: false,
      });
    },
    [ed.imageUploadFailed, handleInsert, onUploadImage, showDropNotice]
  );

  const handleFileDropEvent = useCallback(
    (
      event: Pick<DragEvent, "dataTransfer" | "preventDefault"> & {
        clientX?: number;
        clientY?: number;
      },
      dropView?: EditorView | null
    ): boolean => {
      const classification = classifyEditorDrop(event.dataTransfer);
      if (classification.kind === "text-drag") {
        return false;
      }

      event.preventDefault();

      if (classification.kind === "image" && onUploadImage) {
        setDropNotice(null);
        const resolvedPos = resolveDropInsertPosition(
          dropView ?? editorRef.current?.view,
          event
        );
        void insertImageFile(classification.file, resolvedPos);
        return true;
      }

      showDropNotice(ed.unsupportedDropMessage);
      return true;
    },
    [ed.unsupportedDropMessage, insertImageFile, onUploadImage, showDropNotice]
  );

  const extensions = useMemo(
    () => [
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      search(),
      EditorView.lineWrapping,
      EditorView.domEventHandlers({
        dragover: (event) => {
          if (isFileDragEvent(event.dataTransfer)) {
            event.preventDefault();
            return true;
          }
          return false;
        },
        drop: (event, view) => handleFileDropEvent(event, view),
        paste: (event) => {
          const items = event.clipboardData?.items;
          if (!items || !onUploadImage) return false;
          for (const item of Array.from(items)) {
            if (item.type.startsWith("image/")) {
              const file = item.getAsFile();
              if (file) {
                event.preventDefault();
                void insertImageFile(file);
                return true;
              }
            }
          }
          return false;
        },
      }),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.docChanged) {
          const head = update.state.selection.main.head;
          const line = update.state.doc.lineAt(head);
          cursorDisplayRef.current?.update(line.number, head - line.from + 1);
          if (cursorLineRef.current !== line.number) {
            cursorLineRef.current = line.number;
            if (!update.docChanged) {
              syncActiveTableContext(valueRef.current, line.number);
            }
          }
          if (lastReportedLineRef.current !== line.number) {
            lastReportedLineRef.current = line.number;
            onCursorLineChangeRef.current?.(line.number);
          }
        }
      }),
    ],
    [handleFileDropEvent, insertImageFile, onUploadImage, syncActiveTableContext]
  );

  const lineCount = useMemo(() => countLines(value), [value]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950">
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void insertImageFile(file);
          e.target.value = "";
        }}
      />

      <FormatToolbar
        onInsert={handleInsert}
        onImageUploadClick={
          onUploadImage ? () => imageInputRef.current?.click() : undefined
        }
        embeddedBase64Count={embeddedBase64Count}
        isExtractingBase64={isExtractingBase64}
        onExtractBase64Images={onExtractBase64Images ? () => void handleExtractBase64Images() : undefined}
        isTableActive={Boolean(activeTableContext)}
        hasCustomTableColWidths={Boolean(activeTableContext?.widths)}
        isTableColWidthsOpen={isColWidthsOpen}
        onToggleTableColWidths={() => setIsColWidthsOpen((v) => !v)}
      />

      {dropNotice && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-950/70 px-3 py-1.5 text-[11px] text-amber-200"
        >
          <span>{dropNotice}</span>
          <button
            type="button"
            onClick={() => setDropNotice(null)}
            aria-label={ed.dismissNoticeAria}
            className="rounded px-1.5 py-0.5 text-amber-300 hover:bg-amber-900/60 hover:text-amber-100"
          >
            ×
          </button>
        </div>
      )}

      <div
        className="relative min-h-0 flex-1 overflow-hidden"
        onDragOver={(e) => {
          if (!e.defaultPrevented && isFileDragEvent(e.dataTransfer)) {
            e.preventDefault();
          }
        }}
        onDrop={(e) => {
          if (!e.defaultPrevented) {
            handleFileDropEvent(e, editorRef.current?.view);
          }
        }}
      >
        {isColWidthsOpen && activeTableContext && (
          <div className="absolute left-3 right-3 top-2 z-20 max-w-xl">
            <TableColWidthsPopover
              tableContext={activeTableContext}
              onApply={(widths) => applyTableColWidths(widths)}
              onApplyAlignments={(alignments) => applyTableAlignments(alignments)}
              onResetAuto={() => applyTableColWidths(null)}
              onClose={handleCloseColWidths}
            />
          </div>
        )}

        <CodeMirror
          ref={editorRef}
          value={value}
          height="100%"
          theme={oneDark}
          extensions={extensions}
          onChange={onChange}
          onCreateEditor={handleCreateEditor}
          basicSetup={{
            lineNumbers: true,
            foldGutter: true,
            highlightActiveLine: true,
            searchKeymap: true,
          }}
          className="h-full text-[13.5px]"
        />
      </div>

      <div className="flex items-center justify-between border-t border-slate-800 bg-slate-900 px-3 py-1 text-[11px] tabular-nums text-slate-400">
        <div className="flex items-center gap-4">
          <span>{format(ed.charCount, { count: value.length.toLocaleString() })}</span>
          <span>{format(ed.lineCount, { count: lineCount.toLocaleString() })}</span>
          {activeTableContext && (
            <button
              type="button"
              onClick={() => setIsColWidthsOpen((v) => !v)}
              className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 transition hover:bg-sky-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              {activeTableContext.widths
                ? format(ed.colWidthsCustom, {
                    widths: activeTableContext.widths.join("/"),
                  })
                : ed.colWidthsAuto}
            </button>
          )}
        </div>
        <CursorPositionDisplay ref={cursorDisplayRef} />
      </div>
    </div>
  );
});
