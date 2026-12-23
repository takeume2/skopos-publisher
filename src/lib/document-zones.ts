export type DocumentZoneKind = "front" | "main" | "back";
export type ZoneBoundaryDirective = "main" | "back";

export interface DocumentZone {
  /** Zone kind: frontmatter ("front"), mainmatter ("main"), or backmatter ("back"). */
  zone: DocumentZoneKind;
  /** 1-based inclusive start line of the zone body, or null if the zone has no body lines. */
  startLine: number | null;
  /** 1-based inclusive end line of the zone body, or null if the zone has no body lines. */
  endLine: number | null;
  /** 1-based line number of the directive that opened this zone, or null for an implicit zone. */
  directiveLine: number | null;
  /** Zone body text joined by "\n" (excluding valid directive lines). */
  content: string;
}

export interface HeadingZoneBoundaryIds {
  main: string | null;
  back: string | null;
}

const ZONE_DIRECTIVE_REGEX =
  /^[ ]{0,3}<!--[ \t]*(mainmatter|backmatter)[ \t]*-->[ \t]*$/i;
const YAML_FRONTMATTER_REGEX =
  /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const BACKTICK_FENCE_OPEN_REGEX = /^[ ]{0,3}(`{3,})([^`]*)$/;
const TILDE_FENCE_OPEN_REGEX = /^[ ]{0,3}(~{3,})(.*)$/;
const INDENTED_CODE_REGEX = /^(?: {4}|\t)/;

const DIRECTIVE_TO_ZONE: Readonly<Record<string, ZoneBoundaryDirective>> = {
  mainmatter: "main",
  backmatter: "back",
};

const ZONE_ORDER: Readonly<Record<DocumentZoneKind, number>> = {
  front: 0,
  main: 1,
  back: 2,
};

interface MutableZone {
  zone: DocumentZoneKind;
  directiveLine: number | null;
  startIndex: number;
  endIndex: number;
}

function isClosingFence(
  line: string,
  fenceChar: "`" | "~",
  minLength: number
): boolean {
  let i = 0;
  while (i < 3 && i < line.length && line[i] === " ") {
    i++;
  }
  let count = 0;
  while (i < line.length && line[i] === fenceChar) {
    count++;
    i++;
  }
  if (count < minLength) return false;
  while (i < line.length) {
    if (line[i] !== " " && line[i] !== "\t") return false;
    i++;
  }
  return true;
}

function stripInlineCodeSpans(line: string): string {
  let result = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      result += line[i];
      i++;
      continue;
    }

    let tickLen = 0;
    while (i + tickLen < line.length && line[i + tickLen] === "`") {
      tickLen++;
    }

    let searchPos = i + tickLen;
    let foundClose = -1;
    while (searchPos < line.length) {
      if (line[searchPos] !== "`") {
        searchPos++;
        continue;
      }
      let runLen = 0;
      while (searchPos + runLen < line.length && line[searchPos + runLen] === "`") {
        runLen++;
      }
      if (runLen === tickLen) {
        foundClose = searchPos;
        break;
      }
      searchPos += runLen;
    }

    if (foundClose !== -1) {
      i = foundClose + tickLen;
    } else {
      result += line.slice(i, i + tickLen);
      i += tickLen;
    }
  }
  return result;
}

function hasUnclosedHtmlComment(text: string): boolean {
  const sanitized = stripInlineCodeSpans(text);
  let pos = 0;
  while (pos < sanitized.length) {
    const openIdx = sanitized.indexOf("<!--", pos);
    if (openIdx === -1) return false;
    const closeIdx = sanitized.indexOf("-->", openIdx + 4);
    if (closeIdx === -1) return true;
    pos = closeIdx + 3;
  }
  return false;
}

function updateHtmlCommentState(
  line: string,
  insideHtmlComment: boolean
): boolean {
  if (insideHtmlComment) {
    const closeIdx = line.indexOf("-->");
    if (closeIdx === -1) return true;
    return hasUnclosedHtmlComment(line.slice(closeIdx + 3));
  }
  if (INDENTED_CODE_REGEX.test(line)) {
    return false;
  }
  return hasUnclosedHtmlComment(line);
}

/**
 * Parses a single Markdown line as a standalone zone directive
 * (`<!-- mainmatter -->` or `<!-- backmatter -->`).
 * Returns the corresponding zone kind, or `null` if the line is not a zone directive.
 */
export function parseZoneDirective(line: string): ZoneBoundaryDirective | null {
  if (typeof line !== "string") return null;
  const match = line.match(ZONE_DIRECTIVE_REGEX);
  if (!match) return null;
  return DIRECTIVE_TO_ZONE[match[1].toLowerCase()] ?? null;
}

/**
 * Splits a Markdown body string into document zones (`front`, `main`, `back`)
 * based on standalone zone directive comments (`<!-- mainmatter -->` and
 * `<!-- backmatter -->`).
 *
 * Rules:
 * - If no valid directives are present, the entire document is returned as a single `main` zone.
 * - Directive lines themselves are excluded from every zone's line range and `content`.
 * - Directives inside fenced/indented code blocks, inline code, or HTML comments are ignored.
 * - Canonical zone order is `front` -> `main` -> `back`. Only the first valid directive
 *   advancing the zone order takes effect; duplicate or out-of-order directives are ignored
 *   and kept in the current zone's body as regular HTML comments.
 * - Non-whitespace content appearing before `<!-- mainmatter -->` becomes an implicit `front`
 *   zone; non-whitespace content appearing before a standalone `<!-- backmatter -->` becomes
 *   an implicit `main` zone.
 */
export function parseDocumentZones(markdown: string): DocumentZone[] {
  if (typeof markdown !== "string") {
    return [
      {
        zone: "main",
        startLine: 1,
        endLine: 1,
        directiveLine: null,
        content: "",
      },
    ];
  }

  const lines = markdown.split(/\r?\n/);
  const zones: MutableZone[] = [];
  let currentZone: MutableZone | null = null;
  let hasLeadingContent = false;
  let highestOrder = -1;
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let insideHtmlComment = false;

  const recordContentLine = (index: number) => {
    if (currentZone !== null) {
      currentZone.endIndex = index + 1;
    } else {
      hasLeadingContent = true;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (fenceChar !== null) {
      if (isClosingFence(line, fenceChar, fenceLen)) {
        fenceChar = null;
        fenceLen = 0;
      }
      recordContentLine(i);
      continue;
    }

    if (!insideHtmlComment) {
      const backtickOpen = line.match(BACKTICK_FENCE_OPEN_REGEX);
      if (backtickOpen) {
        fenceChar = "`";
        fenceLen = backtickOpen[1].length;
        recordContentLine(i);
        continue;
      }

      const tildeOpen = line.match(TILDE_FENCE_OPEN_REGEX);
      if (tildeOpen) {
        fenceChar = "~";
        fenceLen = tildeOpen[1].length;
        recordContentLine(i);
        continue;
      }

      const detected = parseZoneDirective(line);
      if (detected !== null && ZONE_ORDER[detected] > highestOrder) {
        if (currentZone !== null) {
          currentZone.endIndex = i;
        } else if (hasLeadingContent) {
          zones.push({
            zone: detected === "main" ? "front" : "main",
            directiveLine: null,
            startIndex: 0,
            endIndex: i,
          });
        }
        const nextZone: MutableZone = {
          zone: detected,
          directiveLine: i + 1,
          startIndex: i + 1,
          endIndex: i + 1,
        };
        zones.push(nextZone);
        currentZone = nextZone;
        highestOrder = ZONE_ORDER[detected];
        continue;
      }
    }

    insideHtmlComment = updateHtmlCommentState(line, insideHtmlComment);

    if (currentZone !== null) {
      currentZone.endIndex = i + 1;
    } else if (line.trim().length > 0) {
      hasLeadingContent = true;
    }
  }

  if (zones.length === 0) {
    return [
      {
        zone: "main",
        startLine: 1,
        endLine: lines.length,
        directiveLine: null,
        content: lines.join("\n"),
      },
    ];
  }

  return zones.map((z) => {
    const hasBody = z.endIndex > z.startIndex;
    return {
      zone: z.zone,
      startLine: hasBody ? z.startIndex + 1 : null,
      endLine: hasBody ? z.endIndex : null,
      directiveLine: z.directiveLine,
      content: hasBody ? lines.slice(z.startIndex, z.endIndex).join("\n") : "",
    };
  });
}

function getBodyStartLineIndex(markdown: string): number {
  const match = YAML_FRONTMATTER_REGEX.exec(markdown);
  return match && /^[A-Za-z0-9_-]+[ \t]*:/m.test(match[1])
    ? (match[0].match(/\n/g)?.length ?? 0)
    : 0;
}

function isOnlyBlankLinesBetween(lines: readonly string[], start1: number, end1: number): boolean {
  if (start1 >= end1) return false;
  for (let ln = start1 + 1; ln < end1; ln++) {
    if ((lines[ln - 1] ?? "").trim().length > 0) return false;
  }
  return true;
}

function scanBodyZoneDirectives(
  lines: readonly string[],
  bodyStartIndex: number
): Array<{ index: number; zone: ZoneBoundaryDirective }> {
  const found: Array<{ index: number; zone: ZoneBoundaryDirective }> = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let insideHtmlComment = false;
  for (let i = bodyStartIndex; i < lines.length; i++) {
    const line = lines[i];
    if (fenceChar !== null) {
      if (isClosingFence(line, fenceChar, fenceLen)) { fenceChar = null; fenceLen = 0; }
      continue;
    }
    if (!insideHtmlComment) {
      const open = line.match(BACKTICK_FENCE_OPEN_REGEX) ?? line.match(TILDE_FENCE_OPEN_REGEX);
      if (open) { fenceChar = open[1][0] as "`" | "~"; fenceLen = open[1].length; continue; }
      const detected = parseZoneDirective(line);
      if (detected !== null) { found.push({ index: i, zone: detected }); continue; }
    }
    insideHtmlComment = updateHtmlCommentState(line, insideHtmlComment);
  }
  return found;
}

/** Resolves which outline headings are immediately preceded by active main/back directives. */
export function resolveHeadingZoneBoundaryIds(
  markdown: string,
  headings: ReadonlyArray<{ id: string; line: number }>
): HeadingZoneBoundaryIds {
  if (typeof markdown !== "string" || headings.length === 0) return { main: null, back: null };
  const lines = markdown.split(/\r?\n/);
  const bodyStartIndex = getBodyStartLineIndex(markdown);
  const zones = parseDocumentZones(
    bodyStartIndex === 0 ? markdown : lines.slice(bodyStartIndex).join("\n")
  );
  const findId = (kind: ZoneBoundaryDirective): string | null => {
    const zone = zones.find((z) => z.zone === kind && z.directiveLine !== null);
    if (!zone || zone.directiveLine === null) return null;
    const dirLine = bodyStartIndex + zone.directiveLine;
    const nextHeading = headings.find((h) => h.line > dirLine);
    return nextHeading && isOnlyBlankLinesBetween(lines, dirLine, nextHeading.line)
      ? nextHeading.id
      : null;
  };
  return { main: findId("main"), back: findId("back") };
}

/** Inserts, moves, or removes `<!-- mainmatter -->` / `<!-- backmatter -->` before `headingLine` (1-based). */
export function toggleZoneDirectiveAtHeading(
  markdown: string,
  headingLine: number,
  targetZone: ZoneBoundaryDirective
): string {
  if (typeof markdown !== "string" || !Number.isInteger(headingLine)) return markdown;
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(/\r?\n/);
  const bodyStartIndex = getBodyStartLineIndex(markdown);
  const headingIndex = headingLine - 1;
  if (headingIndex < bodyStartIndex || headingIndex >= lines.length) return markdown;

  const directives = scanBodyZoneDirectives(lines, bodyStartIndex);
  const zones = parseDocumentZones(
    bodyStartIndex === 0 ? markdown : lines.slice(bodyStartIndex).join("\n")
  );
  const activeTarget = zones.find((z) => z.zone === targetZone && z.directiveLine !== null);
  const activeLine = activeTarget?.directiveLine != null ? bodyStartIndex + activeTarget.directiveLine : null;
  const isRemoving = activeLine !== null && isOnlyBlankLinesBetween(lines, activeLine, headingLine);

  const removeSet = new Set<number>();
  for (const d of directives) {
    const dLine = d.index + 1;
    if (d.zone === targetZone) removeSet.add(d.index);
    else if (!isRemoving && (
      (targetZone === "main" && dLine < headingLine) ||
      (targetZone === "back" && (dLine >= headingLine || isOnlyBlankLinesBetween(lines, dLine, headingLine)))
    )) removeSet.add(d.index);
  }

  const directiveText = targetZone === "main" ? "<!-- mainmatter -->" : "<!-- backmatter -->";
  const nextLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (removeSet.has(i)) {
      if (
        nextLines.length > 0 && nextLines[nextLines.length - 1].trim().length === 0 &&
        i + 1 < lines.length && i + 1 !== headingIndex && lines[i + 1].trim().length === 0
      ) removeSet.add(i + 1);
      continue;
    }
    if (!isRemoving && i === headingIndex) nextLines.push(directiveText);
    nextLines.push(lines[i]);
  }
  return nextLines.join(eol);
}
