export type OutlineHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export interface OutlineHeading {
  id: string;
  level: OutlineHeadingLevel;
  text: string;
  /** 1-based line number in the full Markdown document (including frontmatter). */
  line: number;
}

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const ATX_HEADING_REGEX = /^[ ]{0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/;
const BACKTICK_FENCE_OPEN_REGEX = /^[ ]{0,3}(`{3,})([^`]*)$/;
const TILDE_FENCE_OPEN_REGEX = /^[ ]{0,3}(~{3,})(.*)$/;

function stripClosingHashes(raw: string): string {
  const trimmedEnd = raw.replace(/[ \t]+$/, "");
  if (/^#+$/.test(trimmedEnd)) {
    return "";
  }
  return trimmedEnd.replace(/[ \t]+#+$/, "").trim();
}

function formatHeadingPlainText(raw: string): string {
  // Remove HTML comments (e.g., <!-- hl:high -->)
  let text = raw.replace(/<!--[\s\S]*?-->/g, "");

  // Protect inline code spans so markers like * or _ inside code are preserved verbatim
  const codeSpans: string[] = [];
  text = text.replace(/(`+)([\s\S]*?)\1/g, (_match, _ticks: string, code: string) => {
    const token = `\u0000CODE${codeSpans.length}\u0000`;
    codeSpans.push(code.trim());
    return token;
  });

  // Images: ![alt](url) -> alt
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  // Links: [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // Reference-style links: [label][ref] -> label
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");

  // Strikethrough & emphasis
  text = text
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\*\*\*([^*]+)\*\*\*/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|[^\w])___([^_]+)___(?=$|[^\w])/g, "$1$2")
    .replace(/(^|[^\w])__([^_]+)__(?=$|[^\w])/g, "$1$2")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/(^|[^\w])_([^_]+)_(?=$|[^\w])/g, "$1$2");

  // Unescape common Markdown backslash escapes
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!~|<>])/g, "$1");

  // Restore inline code text
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_match, idx: string) => {
    return codeSpans[Number(idx)] ?? "";
  });

  return text.replace(/\s+/g, " ").trim();
}

function countLinesInPrefix(prefix: string): number {
  if (!prefix) return 0;
  const matches = prefix.match(/\r?\n/g);
  return matches ? matches.length : 0;
}

/**
 * Extracts ATX Markdown headings (`#` through `######`) with 1-based line numbers
 * relative to the full document (including any leading YAML frontmatter).
 * Headings inside YAML frontmatter, fenced code blocks, and multi-line HTML comments
 * are ignored.
 */
export function extractOutlineHeadings(markdown: string): OutlineHeading[] {
  if (!markdown) return [];

  const lines = markdown.split(/\r?\n/);
  let startLineIndex = 0;
  const frontmatterMatch = markdown.match(FRONTMATTER_REGEX);
  if (frontmatterMatch) {
    startLineIndex = /\r?\n$/.test(frontmatterMatch[0])
      ? countLinesInPrefix(frontmatterMatch[0])
      : lines.length;
  }

  const headings: OutlineHeading[] = [];

  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let insideHtmlComment = false;

  for (let i = startLineIndex; i < lines.length; i++) {
    const line = lines[i];

    if (fenceChar !== null) {
      const closeRegex = new RegExp(`^[ ]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRegex.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    if (insideHtmlComment) {
      if (line.includes("-->")) {
        insideHtmlComment = false;
      }
      continue;
    }

    const backtickOpen = line.match(BACKTICK_FENCE_OPEN_REGEX);
    if (backtickOpen) {
      fenceChar = "`";
      fenceLen = backtickOpen[1].length;
      continue;
    }

    const tildeOpen = line.match(TILDE_FENCE_OPEN_REGEX);
    if (tildeOpen) {
      fenceChar = "~";
      fenceLen = tildeOpen[1].length;
      continue;
    }

    // Track multi-line HTML comment blocks that start on a non-heading line
    const trimmed = line.trim();
    if (trimmed.startsWith("<!--") && !trimmed.includes("-->")) {
      insideHtmlComment = true;
      continue;
    }

    const match = line.match(ATX_HEADING_REGEX);
    if (!match) continue;

    const level = match[1].length as OutlineHeadingLevel;
    const rawContent = stripClosingHashes(match[2] ?? "");
    const text = formatHeadingPlainText(rawContent);
    if (!text) continue;

    const lineNumber = i + 1;
    headings.push({
      id: `heading-${lineNumber}-${headings.length}`,
      level,
      text,
      line: lineNumber,
    });
  }

  return headings;
}

/**
 * Returns the ID of the heading active at the given 1-based cursor line
 * (the last heading whose line number is <= cursorLine), or null if none.
 */
export function findActiveOutlineHeadingId(
  headings: OutlineHeading[],
  cursorLine: number
): string | null {
  if (headings.length === 0 || cursorLine < 1) return null;

  let activeId: string | null = null;
  for (const heading of headings) {
    if (heading.line <= cursorLine) {
      activeId = heading.id;
    } else {
      break;
    }
  }
  return activeId;
}

export interface OutlineSectionRange {
  /** 1-based inclusive start line number in the full Markdown document (including frontmatter). */
  startLine: number;
  /** 1-based inclusive end line number in the full Markdown document (including frontmatter). */
  endLine: number;
}

/**
 * Finds the 1-based inclusive line range of the section belonging to `targetHeading`,
 * from the heading line through the line immediately before the next heading of the
 * same or higher rank (`level <= targetHeading.level`), or the last line of the document.
 *
 * Descendant headings (`level > targetHeading.level`) are included in the section.
 * Heading detection reuses `extractOutlineHeadings`, so headings inside YAML frontmatter,
 * fenced code blocks, and multi-line HTML comments are ignored.
 *
 * Returns `null` if the document is empty or `targetHeading` does not match an extracted
 * heading at the specified line and level in `markdown`.
 */
export function findOutlineSectionRange(
  markdown: string,
  targetHeading: OutlineHeading
): OutlineSectionRange | null {
  if (typeof markdown !== "string" || !markdown || !targetHeading) {
    return null;
  }

  if (
    !Number.isInteger(targetHeading.line) ||
    targetHeading.line < 1 ||
    !Number.isInteger(targetHeading.level) ||
    targetHeading.level < 1 ||
    targetHeading.level > 6
  ) {
    return null;
  }

  const lines = markdown.split(/\r?\n/);
  if (targetHeading.line > lines.length) {
    return null;
  }

  const headings = extractOutlineHeadings(markdown);
  const targetIndex = headings.findIndex(
    (heading) =>
      heading.line === targetHeading.line &&
      heading.level === targetHeading.level
  );
  if (targetIndex === -1) {
    return null;
  }

  const startLine = headings[targetIndex].line;
  const targetLevel = headings[targetIndex].level;

  let endLine = lines.length;
  for (let i = targetIndex + 1; i < headings.length; i++) {
    if (headings[i].level <= targetLevel) {
      endLine = headings[i].line - 1;
      break;
    }
  }

  return { startLine, endLine };
}

export type OutlineHeadingLevelDelta = 1 | -1;

export interface OutlineLineReplacement {
  /** 1-based line number in the full Markdown document (including frontmatter). */
  line: number;
  /** 0-based inclusive UTF-16 start offset of the line in the source Markdown string. */
  from: number;
  /** 0-based exclusive UTF-16 end offset of the line (excluding trailing line break). */
  to: number;
  /** Replacement line text with the shifted ATX heading marker. */
  insert: string;
  previousLevel: OutlineHeadingLevel;
  nextLevel: OutlineHeadingLevel;
}

export interface OutlineHeadingLevelShiftResult {
  /** Full Markdown document after applying all heading level shifts. */
  nextMarkdown: string;
  /** Ordered line-level replacements for modified heading lines (compatible with CodeMirror ChangeSpec[]). */
  replacements: OutlineLineReplacement[];
  /** Whether at least one heading line was modified. */
  changed: boolean;
}

const ATX_HEADING_PREFIX_REGEX = /^([ ]{0,3})(#{1,6})(?=[ \t]|$)/;

function clampOutlineHeadingLevel(level: number): OutlineHeadingLevel {
  if (level <= 1) return 1;
  if (level >= 6) return 6;
  return level as OutlineHeadingLevel;
}

function findLineSpans(
  markdown: string,
  targetLines: ReadonlySet<number>
): Map<number, { from: number; to: number }> {
  const spans = new Map<number, { from: number; to: number }>();
  if (targetLines.size === 0) return spans;

  let lineNumber = 1;
  let pos = 0;
  const len = markdown.length;

  while (pos <= len && spans.size < targetLines.size) {
    const nl = markdown.indexOf("\n", pos);
    const rawEnd = nl === -1 ? len : nl;
    const to =
      nl !== -1 && nl > pos && markdown[nl - 1] === "\r" ? nl - 1 : rawEnd;

    if (targetLines.has(lineNumber)) {
      spans.set(lineNumber, { from: pos, to });
    }

    if (nl === -1) break;
    pos = nl + 1;
    lineNumber++;
  }

  return spans;
}

/**
 * Shifts the ATX heading level of `targetHeading` and all of its descendant headings
 * within the section by `delta` (`+1` or `-1`), clamping each resulting level to `1..6`.
 *
 * Preserves each heading line's body text, leading indentation, spacing, optional closing
 * hashes, and inline HTML comments (e.g., `<!-- hl:... -->`), while leaving all non-heading
 * lines and line endings untouched.
 *
 * Returns `null` if inputs are invalid or `targetHeading` does not match an extracted
 * heading in `markdown`.
 */
export function shiftOutlineHeadingLevels(
  markdown: string,
  targetHeading: OutlineHeading,
  delta: OutlineHeadingLevelDelta
): OutlineHeadingLevelShiftResult | null {
  if (delta !== 1 && delta !== -1) {
    return null;
  }

  const sectionRange = findOutlineSectionRange(markdown, targetHeading);
  if (!sectionRange) {
    return null;
  }

  const headingsInSection = extractOutlineHeadings(markdown).filter(
    (heading) =>
      heading.line >= sectionRange.startLine &&
      heading.line <= sectionRange.endLine
  );

  const headingsToUpdate = headingsInSection.filter((heading) => {
    const nextLevel = clampOutlineHeadingLevel(heading.level + delta);
    return nextLevel !== heading.level;
  });

  if (headingsToUpdate.length === 0) {
    return {
      nextMarkdown: markdown,
      replacements: [],
      changed: false,
    };
  }

  const lineSpans = findLineSpans(
    markdown,
    new Set(headingsToUpdate.map((heading) => heading.line))
  );

  const replacements: OutlineLineReplacement[] = [];
  for (const heading of headingsToUpdate) {
    const span = lineSpans.get(heading.line);
    if (!span) continue;

    const lineText = markdown.slice(span.from, span.to);
    const prefixMatch = lineText.match(ATX_HEADING_PREFIX_REGEX);
    if (!prefixMatch || prefixMatch[2].length !== heading.level) continue;

    const nextLevel = clampOutlineHeadingLevel(heading.level + delta);
    const leadingSpaces = prefixMatch[1];
    const rest = lineText.slice(leadingSpaces.length + prefixMatch[2].length);
    const insert = `${leadingSpaces}${"#".repeat(nextLevel)}${rest}`;

    replacements.push({
      line: heading.line,
      from: span.from,
      to: span.to,
      insert,
      previousLevel: heading.level,
      nextLevel,
    });
  }

  if (replacements.length === 0) {
    return {
      nextMarkdown: markdown,
      replacements: [],
      changed: false,
    };
  }

  let nextMarkdown = "";
  let cursor = 0;
  for (const replacement of replacements) {
    nextMarkdown += markdown.slice(cursor, replacement.from) + replacement.insert;
    cursor = replacement.to;
  }
  nextMarkdown += markdown.slice(cursor);

  return {
    nextMarkdown,
    replacements,
    changed: true,
  };
}

/**
 * Shifts multiple selected `targetHeadings` and their descendants by `delta` (`+1` or `-1`),
 * deduplicating any selected descendants of another selected heading so each line shifts once.
 * Reuses `findOutlineSectionRange` and `shiftOutlineHeadingLevels` for a single transaction.
 */
export function shiftMultipleOutlineHeadingLevels(
  markdown: string,
  targetHeadings: readonly OutlineHeading[],
  delta: OutlineHeadingLevelDelta
): OutlineHeadingLevelShiftResult | null {
  if (typeof markdown !== "string" || !markdown || !Array.isArray(targetHeadings) || targetHeadings.length === 0 || (delta !== 1 && delta !== -1)) {
    return null;
  }

  const resolvedByStartLine = new Map<number, { heading: OutlineHeading; range: OutlineSectionRange }>();
  for (const heading of targetHeadings) {
    const range = findOutlineSectionRange(markdown, heading);
    if (range && !resolvedByStartLine.has(range.startLine)) {
      resolvedByStartLine.set(range.startLine, { heading, range });
    }
  }
  if (resolvedByStartLine.size === 0) return null;

  const sortedTargets = Array.from(resolvedByStartLine.values()).sort(
    (a, b) => a.range.startLine - b.range.startLine
  );

  // Skip descendants already covered by an earlier selected ancestor's section range.
  const replacements: OutlineLineReplacement[] = [];
  let coveredUntilLine = -1;
  for (const { heading, range } of sortedTargets) {
    if (range.startLine <= coveredUntilLine) continue;
    coveredUntilLine = range.endLine;
    const shiftResult = shiftOutlineHeadingLevels(markdown, heading, delta);
    if (shiftResult?.changed) replacements.push(...shiftResult.replacements);
  }

  if (replacements.length === 0) {
    return { nextMarkdown: markdown, replacements: [], changed: false };
  }

  let nextMarkdown = "";
  let cursor = 0;
  for (const replacement of replacements) {
    nextMarkdown += markdown.slice(cursor, replacement.from) + replacement.insert;
    cursor = replacement.to;
  }
  nextMarkdown += markdown.slice(cursor);

  return { nextMarkdown, replacements, changed: true };
}

export type OutlineSectionMoveTarget =
  | { position: "before"; heading: OutlineHeading }
  | { position: "after"; heading: OutlineHeading }
  | { position: "end" };

export interface OutlineTextReplacement {
  /** 0-based inclusive UTF-16 start offset in the source Markdown string. */
  from: number;
  /** 0-based exclusive UTF-16 end offset in the source Markdown string. */
  to: number;
  /** Replacement text to apply in a single editor transaction. */
  insert: string;
}

export interface OutlineSectionMoveResult {
  /** Full Markdown document after moving the section. */
  nextMarkdown: string;
  /** Single contiguous replacement compatible with CodeMirror ChangeSpec for 1-transaction undo. */
  replacement: OutlineTextReplacement;
  /** Original 1-based inclusive line range of the moved section. */
  previousRange: OutlineSectionRange;
  /** New 1-based inclusive line range of the moved section after the move. */
  nextRange: OutlineSectionRange;
}

export interface OutlineMultipleSectionMoveResult {
  /** Full Markdown document after moving all selected sections. */
  nextMarkdown: string;
  /** Single contiguous replacement compatible with CodeMirror ChangeSpec for 1-transaction undo. */
  replacement: OutlineTextReplacement;
  /** Original 1-based inclusive line ranges of the deduplicated moved sections in document order. */
  previousRanges: OutlineSectionRange[];
  /** New 1-based inclusive line ranges of the moved sections after the move, in document order. */
  nextRanges: OutlineSectionRange[];
}

interface OutlineLogicalLine {
  text: string;
  from: number;
  to: number;
  eol: "\r\n" | "\n" | "";
}

interface ResolvedOutlineSectionMove {
  lines: OutlineLogicalLine[];
  sourceRange: OutlineSectionRange;
  insertBeforeLine: number;
}

function parseLogicalLines(markdown: string): OutlineLogicalLine[] {
  const lines: OutlineLogicalLine[] = [];
  const len = markdown.length;
  let pos = 0;

  while (pos < len) {
    const nl = markdown.indexOf("\n", pos);
    if (nl === -1) {
      lines.push({
        text: markdown.slice(pos, len),
        from: pos,
        to: len,
        eol: "",
      });
      break;
    }

    const isCrlf = nl > pos && markdown[nl - 1] === "\r";
    const to = isCrlf ? nl - 1 : nl;
    lines.push({
      text: markdown.slice(pos, to),
      from: pos,
      to,
      eol: isCrlf ? "\r\n" : "\n",
    });
    pos = nl + 1;
  }

  return lines;
}

function clampSectionRange(
  range: OutlineSectionRange,
  logicalLineCount: number
): OutlineSectionRange {
  return {
    startLine: range.startLine,
    endLine: Math.min(range.endLine, logicalLineCount),
  };
}

function resolveOutlineSectionMove(
  markdown: string,
  sourceHeading: OutlineHeading,
  target: OutlineSectionMoveTarget
): ResolvedOutlineSectionMove | null {
  if (!target || typeof target !== "object") {
    return null;
  }

  const rawSourceRange = findOutlineSectionRange(markdown, sourceHeading);
  if (!rawSourceRange) {
    return null;
  }

  const lines = parseLogicalLines(markdown);
  const lineCount = lines.length;
  if (lineCount === 0) {
    return null;
  }

  const sourceRange = clampSectionRange(rawSourceRange, lineCount);
  let insertBeforeLine: number;

  if (target.position === "end") {
    insertBeforeLine = lineCount + 1;
  } else if (target.position === "before" || target.position === "after") {
    const rawTargetRange = findOutlineSectionRange(markdown, target.heading);
    if (!rawTargetRange) {
      return null;
    }

    const targetRange = clampSectionRange(rawTargetRange, lineCount);
    // Reject moving a section relative to itself or any of its descendant headings.
    if (
      targetRange.startLine >= sourceRange.startLine &&
      targetRange.startLine <= sourceRange.endLine
    ) {
      return null;
    }

    insertBeforeLine =
      target.position === "before"
        ? targetRange.startLine
        : targetRange.endLine + 1;
  } else {
    return null;
  }

  // Reject structural self-containment and no-op moves that leave the section in place.
  if (
    insertBeforeLine >= sourceRange.startLine &&
    insertBeforeLine <= sourceRange.endLine + 1
  ) {
    return null;
  }

  return { lines, sourceRange, insertBeforeLine };
}

/**
 * Returns whether moving `sourceHeading`'s section to `target` is structurally valid
 * and changes the document order.
 */
export function canMoveOutlineSection(
  markdown: string,
  sourceHeading: OutlineHeading,
  target: OutlineSectionMoveTarget
): boolean {
  return resolveOutlineSectionMove(markdown, sourceHeading, target) !== null;
}

/**
 * Moves the section belonging to `sourceHeading` (its heading line and all body/descendant
 * lines within its range) to `target` (`before` a heading, `after` a heading's section,
 * or `end` of the document) without altering heading levels or unrelated lines.
 *
 * Returns `null` when inputs are invalid, when attempting to move a section into one of
 * its own descendant headings, or when the move would leave the section in the same position.
 */
export function moveOutlineSection(
  markdown: string,
  sourceHeading: OutlineHeading,
  target: OutlineSectionMoveTarget
): OutlineSectionMoveResult | null {
  const resolved = resolveOutlineSectionMove(markdown, sourceHeading, target);
  if (!resolved) {
    return null;
  }

  const { lines, sourceRange, insertBeforeLine } = resolved;
  const { startLine: srcStart, endLine: srcEnd } = sourceRange;
  const sectionLineCount = srcEnd - srcStart + 1;
  const defaultEol = lines.find((line) => line.eol !== "")?.eol ?? "\n";

  let affectedStart: number;
  let affectedEnd: number;
  let reorderedLines: OutlineLogicalLine[];
  let nextRange: OutlineSectionRange;

  if (insertBeforeLine < srcStart) {
    affectedStart = insertBeforeLine;
    affectedEnd = srcEnd;
    reorderedLines = [
      ...lines.slice(srcStart - 1, srcEnd),
      ...lines.slice(insertBeforeLine - 1, srcStart - 1),
    ];
    nextRange = {
      startLine: insertBeforeLine,
      endLine: insertBeforeLine + sectionLineCount - 1,
    };
  } else {
    affectedStart = srcStart;
    affectedEnd = insertBeforeLine - 1;
    reorderedLines = [
      ...lines.slice(srcEnd, insertBeforeLine - 1),
      ...lines.slice(srcStart - 1, srcEnd),
    ];
    nextRange = {
      startLine: insertBeforeLine - sectionLineCount,
      endLine: insertBeforeLine - 1,
    };
  }

  let insert = "";
  for (let i = 0; i < reorderedLines.length; i++) {
    insert += reorderedLines[i].text;
    if (i < reorderedLines.length - 1) {
      insert += reorderedLines[i].eol || defaultEol;
    }
  }

  const from = lines[affectedStart - 1].from;
  const to = lines[affectedEnd - 1].to;
  const nextMarkdown = markdown.slice(0, from) + insert + markdown.slice(to);

  return {
    nextMarkdown,
    replacement: { from, to, insert },
    previousRange: sourceRange,
    nextRange,
  };
}

interface ResolvedMultipleOutlineSectionMove {
  lines: OutlineLogicalLine[];
  sourceRanges: OutlineSectionRange[];
  newOrder: number[];
  affectedStart: number;
  affectedEnd: number;
  nextRanges: OutlineSectionRange[];
}

function resolveMultipleOutlineSectionMove(
  markdown: string,
  sourceHeadings: readonly OutlineHeading[],
  target: OutlineSectionMoveTarget
): ResolvedMultipleOutlineSectionMove | null {
  if (
    typeof markdown !== "string" ||
    !markdown ||
    !Array.isArray(sourceHeadings) ||
    sourceHeadings.length === 0 ||
    !target ||
    typeof target !== "object"
  ) {
    return null;
  }

  const lines = parseLogicalLines(markdown);
  const lineCount = lines.length;
  if (lineCount === 0) return null;

  const resolvedByStartLine = new Map<number, OutlineSectionRange>();
  for (const heading of sourceHeadings) {
    const rawRange = findOutlineSectionRange(markdown, heading);
    if (!rawRange) return null;
    const range = clampSectionRange(rawRange, lineCount);
    if (!resolvedByStartLine.has(range.startLine)) {
      resolvedByStartLine.set(range.startLine, range);
    }
  }

  // Sort in document order and deduplicate descendants covered by an earlier selected ancestor.
  const sourceRanges: OutlineSectionRange[] = [];
  let coveredUntilLine = -1;
  for (const range of Array.from(resolvedByStartLine.values()).sort((a, b) => a.startLine - b.startLine)) {
    if (range.startLine <= coveredUntilLine) continue;
    coveredUntilLine = range.endLine;
    sourceRanges.push(range);
  }

  let insertBeforeLine: number;
  if (target.position === "end") {
    insertBeforeLine = lineCount + 1;
  } else if (target.position === "before" || target.position === "after") {
    const rawTargetRange = findOutlineSectionRange(markdown, target.heading);
    if (!rawTargetRange) return null;
    const targetRange = clampSectionRange(rawTargetRange, lineCount);
    // Reject dropping relative to any selected section or its descendants.
    if (sourceRanges.some((r) => targetRange.startLine >= r.startLine && targetRange.startLine <= r.endLine)) {
      return null;
    }
    insertBeforeLine = target.position === "before" ? targetRange.startLine : targetRange.endLine + 1;
  } else {
    return null;
  }

  if (sourceRanges.some((r) => insertBeforeLine > r.startLine && insertBeforeLine <= r.endLine)) {
    return null;
  }

  const isMovedLine = new Uint8Array(lineCount + 1);
  const movedLines: number[] = [];
  for (const range of sourceRanges) {
    for (let line = range.startLine; line <= range.endLine; line++) {
      isMovedLine[line] = 1;
      movedLines.push(line);
    }
  }

  const keptBefore: number[] = [];
  const keptAfter: number[] = [];
  for (let line = 1; line <= lineCount; line++) {
    if (isMovedLine[line]) continue;
    (line < insertBeforeLine ? keptBefore : keptAfter).push(line);
  }

  const newOrder = [...keptBefore, ...movedLines, ...keptAfter];
  let affectedStart = -1;
  let affectedEnd = -1;
  for (let i = 0; i < lineCount; i++) {
    if (newOrder[i] !== i + 1) {
      if (affectedStart === -1) affectedStart = i + 1;
      affectedEnd = i + 1;
    }
  }
  if (affectedStart === -1) return null;

  const nextRanges: OutlineSectionRange[] = [];
  let cursorLine = keptBefore.length + 1;
  for (const range of sourceRanges) {
    const len = range.endLine - range.startLine + 1;
    nextRanges.push({ startLine: cursorLine, endLine: cursorLine + len - 1 });
    cursorLine += len;
  }

  return { lines, sourceRanges, newOrder, affectedStart, affectedEnd, nextRanges };
}

/** Returns whether moving `sourceHeadings` to `target` is valid and changes document order. */
export function canMoveMultipleOutlineSections(
  markdown: string,
  sourceHeadings: readonly OutlineHeading[],
  target: OutlineSectionMoveTarget
): boolean {
  return resolveMultipleOutlineSectionMove(markdown, sourceHeadings, target) !== null;
}

/**
 * Moves multiple selected sections (`sourceHeadings`) in document order to `target`,
 * deduplicating descendants covered by another selected ancestor, as a single contiguous
 * replacement (1 Undo unit). Returns `null` when invalid or unchanged.
 */
export function moveMultipleOutlineSections(
  markdown: string,
  sourceHeadings: readonly OutlineHeading[],
  target: OutlineSectionMoveTarget
): OutlineMultipleSectionMoveResult | null {
  const resolved = resolveMultipleOutlineSectionMove(markdown, sourceHeadings, target);
  if (!resolved) return null;

  const { lines, sourceRanges, newOrder, affectedStart, affectedEnd, nextRanges } = resolved;
  const defaultEol = lines.find((line) => line.eol !== "")?.eol ?? "\n";

  let insert = "";
  for (let line = affectedStart; line <= affectedEnd; line++) {
    const logicalLine = lines[newOrder[line - 1] - 1];
    insert += logicalLine.text;
    if (line < affectedEnd) {
      insert += logicalLine.eol || defaultEol;
    }
  }

  const from = lines[affectedStart - 1].from;
  const to = lines[affectedEnd - 1].to;
  return {
    nextMarkdown: markdown.slice(0, from) + insert + markdown.slice(to),
    replacement: { from, to, insert },
    previousRanges: sourceRanges,
    nextRanges,
  };
}
