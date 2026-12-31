import { parseMarkdownDocument } from "./frontmatter";
import { formatMessage, getDictionary, type Locale } from "./i18n";
import {
  extractUnresolvedAssetRefs,
  isAssetKeyResolved,
  toUnresolvedAssetKey,
} from "./unresolved-assets";
import type { DocumentFrontmatter } from "@/types/document";

export type PreflightCategory =
  | "incomplete"
  | "unresolved-asset"
  | "metadata"
  | "syntax";

export interface PreflightIssue {
  id: string;
  category: PreflightCategory;
  label: string;
  message: string;
  /** 1-based line number in the full Markdown document, if applicable */
  line?: number;
  snippet?: string;
}

export interface PreflightSummary {
  cover: boolean;
  backCover: boolean;
  toc: boolean;
  logoStatus: "none" | "configured" | "missing";
  coverImageStatus: "none" | "configured" | "missing";
  confidentialLabel: string | null;
  pageLabel: string;
}

export interface PreflightReport {
  issues: PreflightIssue[];
  summary: PreflightSummary;
}

export interface PreflightOptions {
  locale?: Locale;
}

const DEFAULT_UNTITLED_TITLES = new Set([
  "無題のドキュメント",
  "新規ドキュメント",
  "Untitled Document",
  "New Document",
]);

const SAMPLE_PLACEHOLDER_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /株式会社サンプル/g, label: "株式会社サンプル" },
  { pattern: /Sample Technology Inc\./gi, label: "Sample Technology Inc." },
  { pattern: /Sample Enterprise Ltd\./gi, label: "Sample Enterprise Ltd." },
];

const INCOMPLETE_ASCII_REGEX =
  /(?<![A-Za-z0-9_])(TBD|TODO|FIXME|XXX)(?![A-Za-z0-9_])/gi;
const INCOMPLETE_JA_REGEX = /(要確認|未記入|（仮）|\(仮\)|【仮】|仮値)/g;

const FENCE_LINE_REGEX = /^[ \t]*(`{3,}|~{3,})/;
const ATX_HEADING_REGEX = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;
const TRAILING_WHITESPACE_REGEX = /[ \t\u3000]+$/;
const EMPTY_LINK_REGEX = /(?<!\\)!?\[[^\]]*\]\(\s*\)/;
const FRONTMATTER_TEXT_KEYS = new Set([
  "title",
  "subtitle",
  "recipient",
  "author",
  "date",
  "back_cover_text",
]);

const MAX_ISSUES_PER_CATEGORY = 50;

function buildSnippet(line: string, maxLength = 56): string {
  const compact = line.trim().replace(/\s+/g, " ");
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, maxLength - 1)}…`;
}

/**
 * Masks inline code spans (`...`, ``...``) with spaces so code examples are not falsely flagged.
 */
function maskInlineCode(text: string): string {
  let out = "";
  let i = 0;
  const len = text.length;

  while (i < len) {
    if (text[i] === "`") {
      let tickCount = 1;
      while (i + tickCount < len && text[i + tickCount] === "`") {
        tickCount += 1;
      }
      const closingMarker = "`".repeat(tickCount);
      const closeIdx = text.indexOf(closingMarker, i + tickCount);
      if (closeIdx !== -1) {
        const spanLen = closeIdx + tickCount - i;
        out += " ".repeat(spanLen);
        i = closeIdx + tickCount;
        continue;
      }
      out += "`".repeat(tickCount);
      i += tickCount;
      continue;
    }
    out += text[i];
    i += 1;
  }

  return out;
}

interface ScannedLine {
  /** 1-based line number */
  lineNumber: number;
  /** Original raw line for snippet display */
  rawLine: string;
  /** Cleaned text (HTML comments & inline code masked) for matching */
  text: string;
}

interface BodyLine {
  /** 1-based line number */
  lineNumber: number;
  /** Original raw line */
  rawLine: string;
  /** Line with HTML comments masked */
  withoutComments: string;
  /** Line with HTML comments & inline code masked */
  cleaned: string;
}

interface UnclosedFence {
  /** 1-based start line number */
  lineNumber: number;
  /** Original fence opening line */
  rawLine: string;
}

function collectScannableLines(markdown: string): {
  lines: ScannedLine[];
  bodyLines: BodyLine[];
  unclosedFence: UnclosedFence | null;
  frontmatterFieldLines: Map<string, number>;
} {
  const rawLines = markdown.split(/\r?\n/);
  const totalLines = rawLines.length;
  const scannable: ScannedLine[] = [];
  const bodyLines: BodyLine[] = [];
  const frontmatterFieldLines = new Map<string, number>();

  let bodyStartIdx = 0;

  // Scan YAML frontmatter display-text fields
  if (rawLines[0]?.trim() === "---") {
    let fmEndIdx = -1;
    for (let idx = 1; idx < totalLines; idx++) {
      if (rawLines[idx].trim() === "---") {
        fmEndIdx = idx;
        break;
      }
    }

    if (fmEndIdx > 0) {
      let activeMultilineKey: string | null = null;
      for (let idx = 1; idx < fmEndIdx; idx++) {
        const rawLine = rawLines[idx];
        const keyMatch = rawLine.match(/^([a-zA-Z0-9_]+)\s*:(.*)$/);
        if (keyMatch) {
          const key = keyMatch[1];
          const rest = keyMatch[2] ?? "";
          if (!frontmatterFieldLines.has(key)) {
            frontmatterFieldLines.set(key, idx + 1);
          }
          if (FRONTMATTER_TEXT_KEYS.has(key)) {
            const trimmedRest = rest.trim();
            if (/^[|>][+-]?$/.test(trimmedRest)) {
              activeMultilineKey = key;
            } else {
              activeMultilineKey = null;
              if (trimmedRest) {
                scannable.push({
                  lineNumber: idx + 1,
                  rawLine,
                  text: trimmedRest,
                });
              }
            }
          } else {
            activeMultilineKey = null;
          }
        } else if (activeMultilineKey && /^[ \t]+/.test(rawLine)) {
          scannable.push({
            lineNumber: idx + 1,
            rawLine,
            text: rawLine,
          });
        }
      }
      bodyStartIdx = fmEndIdx + 1;
    }
  }

  // Scan Markdown body while skipping fenced code blocks, HTML comments, and inline code
  let activeFence: {
    char: string;
    length: number;
    lineNumber: number;
    rawLine: string;
  } | null = null;
  let insideHtmlComment = false;

  for (let idx = bodyStartIdx; idx < totalLines; idx++) {
    const rawLine = rawLines[idx];
    if (!insideHtmlComment) {
      const fenceMatch = rawLine.match(FENCE_LINE_REGEX);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!activeFence) {
          const restAfterMarker = rawLine.slice(fenceMatch[0].length);
          if (marker[0] !== "`" || !restAfterMarker.includes("`")) {
            activeFence = {
              char: marker[0],
              length: marker.length,
              lineNumber: idx + 1,
              rawLine,
            };
            continue;
          }
        } else if (
          marker[0] === activeFence.char &&
          marker.length >= activeFence.length &&
          rawLine.trim().length === marker.length
        ) {
          activeFence = null;
          continue;
        }
      }
    }

    if (activeFence) {
      continue;
    }

    // Mask HTML comments (single-line and multi-line)
    let withoutComments = "";
    let cursor = 0;
    while (cursor < rawLine.length) {
      if (insideHtmlComment) {
        const endIdx = rawLine.indexOf("-->", cursor);
        if (endIdx === -1) {
          withoutComments += " ".repeat(rawLine.length - cursor);
          cursor = rawLine.length;
        } else {
          withoutComments += " ".repeat(endIdx + 3 - cursor);
          cursor = endIdx + 3;
          insideHtmlComment = false;
        }
      } else {
        const startIdx = rawLine.indexOf("<!--", cursor);
        if (startIdx === -1) {
          withoutComments += rawLine.slice(cursor);
          cursor = rawLine.length;
        } else {
          withoutComments += rawLine.slice(cursor, startIdx);
          cursor = startIdx;
          insideHtmlComment = true;
        }
      }
    }

    const cleaned = maskInlineCode(withoutComments);
    bodyLines.push({
      lineNumber: idx + 1,
      rawLine,
      withoutComments,
      cleaned,
    });
    if (cleaned.trim()) {
      scannable.push({
        lineNumber: idx + 1,
        rawLine,
        text: cleaned,
      });
    }
  }

  return {
    lines: scannable,
    bodyLines,
    unclosedFence: activeFence
      ? { lineNumber: activeFence.lineNumber, rawLine: activeFence.rawLine }
      : null,
    frontmatterFieldLines,
  };
}

function resolveAssetStatus(
  rawValue: string,
  assets: Record<string, string>
): "none" | "configured" | "missing" {
  const trimmed = rawValue.trim();
  if (!trimmed) return "none";
  const assetKey = toUnresolvedAssetKey(trimmed);
  if (assetKey && !isAssetKeyResolved(assetKey, assets)) {
    return "missing";
  }
  return "configured";
}

export function buildPreflightSummary(
  frontmatter: DocumentFrontmatter,
  assets: Record<string, string>,
  locale: Locale = "ja"
): PreflightSummary {
  const pf = getDictionary(locale).preflight;
  const orientationLabel =
    frontmatter.orientation === "landscape"
      ? pf.orientationLandscape
      : pf.orientationPortrait;
  const confidentialLabel =
    frontmatter.confidential_mode !== "none"
      ? frontmatter.confidential_label.trim() || "CONFIDENTIAL"
      : null;

  return {
    cover: frontmatter.cover,
    backCover: frontmatter.back_cover,
    toc: frontmatter.toc,
    logoStatus: resolveAssetStatus(frontmatter.logo, assets),
    coverImageStatus: resolveAssetStatus(frontmatter.cover_image, assets),
    confidentialLabel,
    pageLabel: `${frontmatter.page_size} ${orientationLabel}`,
  };
}

/**
 * Runs pre-print preflight checks on a Markdown document.
 * Detects incomplete markers (TBD/TODO/etc.), unresolved frontmatter assets,
 * and missing/default metadata or sample leftovers.
 */
export function runPreflightCheck(
  markdown: string,
  assets: Record<string, string>,
  options: PreflightOptions = {}
): PreflightReport {
  const locale = options.locale ?? "ja";
  const pf = getDictionary(locale).preflight;
  const { frontmatter } = parseMarkdownDocument(markdown);
  const summary = buildPreflightSummary(frontmatter, assets, locale);
  const issues: PreflightIssue[] = [];
  const { lines, bodyLines, unclosedFence, frontmatterFieldLines } =
    collectScannableLines(markdown);

  let seq = 0;
  const pushIssue = (issue: Omit<PreflightIssue, "id">) => {
    seq += 1;
    issues.push({ id: `preflight-${seq}`, ...issue });
  };

  // 1. Metadata missing / default title checks
  const normalizedTitle = frontmatter.title.replace(/\\n|\r?\n/g, " ").trim();
  if (!normalizedTitle || DEFAULT_UNTITLED_TITLES.has(normalizedTitle)) {
    pushIssue({
      category: "metadata",
      label: pf.titleUnsetLabel,
      message: !normalizedTitle
        ? pf.titleEmptyMessage
        : formatMessage(pf.titleDefaultMessage, { title: normalizedTitle }),
      line: frontmatterFieldLines.get("title") ?? 1,
    });
  }

  if (frontmatter.cover) {
    if (!frontmatter.author.trim()) {
      pushIssue({
        category: "metadata",
        label: pf.authorUnsetLabel,
        message: pf.authorEmptyMessage,
        line: frontmatterFieldLines.get("author") ?? 1,
      });
    }
    if (!frontmatter.date.trim()) {
      pushIssue({
        category: "metadata",
        label: pf.dateUnsetLabel,
        message: pf.dateEmptyMessage,
        line: frontmatterFieldLines.get("date") ?? 1,
      });
    }
  }

  // 2. Unresolved frontmatter assets (logo / cover_image / back_cover_image)
  const frontmatterUnresolved = extractUnresolvedAssetRefs(markdown, assets, {
    includeFrontmatter: true,
    locale,
  }).filter((ref) => ref.source === "frontmatter");

  for (const ref of frontmatterUnresolved) {
    const fieldName =
      ref.alt === pf.frontmatterLogo
        ? "logo"
        : ref.alt === pf.frontmatterCoverImage
          ? "cover_image"
          : "back_cover_image";
    const resolvedLabel = ref.alt || pf.assetConfigFallback;
    pushIssue({
      category: "unresolved-asset",
      label: resolvedLabel,
      message: formatMessage(pf.assetMissingMessage, {
        label: resolvedLabel,
        name: ref.displayName,
      }),
      line: frontmatterFieldLines.get(fieldName) ?? 1,
    });
  }

  // 3. Incomplete markers (TBD / TODO / FIXME / XXX / 要確認 / （仮） etc.)
  let incompleteCount = 0;
  for (const entry of lines) {
    if (incompleteCount >= MAX_ISSUES_PER_CATEGORY) break;
    const foundOnLine = new Set<string>();

    INCOMPLETE_ASCII_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = INCOMPLETE_ASCII_REGEX.exec(entry.text)) !== null) {
      foundOnLine.add(match[1].toUpperCase());
    }

    INCOMPLETE_JA_REGEX.lastIndex = 0;
    while ((match = INCOMPLETE_JA_REGEX.exec(entry.text)) !== null) {
      foundOnLine.add(match[1]);
    }

    for (const token of foundOnLine) {
      if (incompleteCount >= MAX_ISSUES_PER_CATEGORY) break;
      incompleteCount += 1;
      pushIssue({
        category: "incomplete",
        label: token,
        message: formatMessage(pf.incompleteMessage, { token }),
        line: entry.lineNumber,
        snippet: buildSnippet(entry.rawLine),
      });
    }
  }

  // 4. Sample placeholder leftovers
  let sampleCount = 0;
  for (const entry of lines) {
    if (sampleCount >= 10) break;
    for (const sample of SAMPLE_PLACEHOLDER_PATTERNS) {
      sample.pattern.lastIndex = 0;
      if (sample.pattern.test(entry.text)) {
        sampleCount += 1;
        pushIssue({
          category: "metadata",
          label: pf.samplePlaceholderLabel,
          message: formatMessage(pf.samplePlaceholderMessage, {
            label: sample.label,
          }),
          line: entry.lineNumber,
          snippet: buildSnippet(entry.rawLine),
        });
      }
    }
  }

  // 5. Markdown syntax checks (body lines excluding frontmatter & fenced code blocks)
  let syntaxCount = 0;
  const pushSyntaxIssue = (
    label: string,
    message: string,
    line: number,
    rawLine: string
  ) => {
    if (syntaxCount >= MAX_ISSUES_PER_CATEGORY) return;
    syntaxCount += 1;
    pushIssue({
      category: "syntax",
      label,
      message,
      line,
      snippet: buildSnippet(rawLine),
    });
  };

  let prevHeadingLevel: number | null = null;
  let consecutiveBlankLines = 0;
  let prevBodyLineNumber = -1;

  for (const entry of bodyLines) {
    if (syntaxCount >= MAX_ISSUES_PER_CATEGORY) break;

    if (prevBodyLineNumber !== -1 && entry.lineNumber !== prevBodyLineNumber + 1) {
      consecutiveBlankLines = 0;
    }
    prevBodyLineNumber = entry.lineNumber;

    // 5a. Consecutive blank lines (3 or more)
    if (entry.rawLine.trim() === "") {
      consecutiveBlankLines += 1;
      if (consecutiveBlankLines === 3) {
        pushSyntaxIssue(
          pf.syntaxConsecutiveBlankLinesLabel,
          pf.syntaxConsecutiveBlankLinesMessage,
          entry.lineNumber,
          entry.rawLine
        );
      }
    } else {
      consecutiveBlankLines = 0;
    }

    // 5b. Skipped heading levels (e.g., ## -> ####)
    const headingMatch = entry.withoutComments.match(ATX_HEADING_REGEX);
    if (headingMatch) {
      const level = headingMatch[1].length;
      if (prevHeadingLevel !== null && level > prevHeadingLevel + 1) {
        pushSyntaxIssue(
          pf.syntaxHeadingSkipLabel,
          formatMessage(pf.syntaxHeadingSkipMessage, {
            prev: prevHeadingLevel,
            current: level,
          }),
          entry.lineNumber,
          entry.rawLine
        );
      }
      prevHeadingLevel = level;
    }

    // 5c. Trailing whitespace (excluding Markdown hard break: exact 2 half-width spaces)
    const trailingMatch = entry.rawLine.match(TRAILING_WHITESPACE_REGEX);
    if (
      trailingMatch &&
      (trailingMatch[0] !== "  " || entry.rawLine.trim().length === 0)
    ) {
      pushSyntaxIssue(
        pf.syntaxTrailingWhitespaceLabel,
        pf.syntaxTrailingWhitespaceMessage,
        entry.lineNumber,
        entry.rawLine
      );
    }

    // 5d. Empty link / image destination (inline code already masked)
    if (EMPTY_LINK_REGEX.test(entry.cleaned)) {
      pushSyntaxIssue(
        pf.syntaxEmptyLinkLabel,
        pf.syntaxEmptyLinkMessage,
        entry.lineNumber,
        entry.rawLine
      );
    }
  }

  // 5e. Unclosed fenced code block
  if (unclosedFence) {
    pushSyntaxIssue(
      pf.syntaxUnclosedFenceLabel,
      pf.syntaxUnclosedFenceMessage,
      unclosedFence.lineNumber,
      unclosedFence.rawLine
    );
  }

  return { issues, summary };
}
