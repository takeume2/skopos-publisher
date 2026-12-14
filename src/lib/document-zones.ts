export type DocumentZoneKind = "front" | "main" | "back";

export interface DocumentZone {
  /** Zone kind: frontmatter ("front"), mainmatter ("main"), or backmatter ("back"). */
  zone: DocumentZoneKind;
  /** 1-based inclusive start line of the zone body, or null if the zone has no body lines. */
  startLine: number | null;
  /** 1-based inclusive end line of the zone body, or null if the zone has no body lines. */
  endLine: number | null;
  /** 1-based line number of the directive that opened this zone, or null for an implicit main zone. */
  directiveLine: number | null;
  /** Zone body text joined by "\n" (excluding valid directive lines). */
  content: string;
}

const ZONE_DIRECTIVE_REGEX =
  /^[ ]{0,3}<!--[ \t]*(frontmatter|mainmatter|backmatter)[ \t]*-->[ \t]*$/i;
const BACKTICK_FENCE_OPEN_REGEX = /^[ ]{0,3}(`{3,})([^`]*)$/;
const TILDE_FENCE_OPEN_REGEX = /^[ ]{0,3}(~{3,})(.*)$/;
const INDENTED_CODE_REGEX = /^(?: {4}|\t)/;

const DIRECTIVE_TO_ZONE: Readonly<Record<string, DocumentZoneKind>> = {
  frontmatter: "front",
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
 * (`<!-- frontmatter -->`, `<!-- mainmatter -->`, or `<!-- backmatter -->`).
 * Returns the corresponding zone kind, or `null` if the line is not a zone directive.
 */
export function parseZoneDirective(line: string): DocumentZoneKind | null {
  if (typeof line !== "string") return null;
  const match = line.match(ZONE_DIRECTIVE_REGEX);
  if (!match) return null;
  return DIRECTIVE_TO_ZONE[match[1].toLowerCase()] ?? null;
}

/**
 * Splits a Markdown body string into document zones (`front`, `main`, `back`)
 * based on standalone zone directive comments (`<!-- frontmatter -->`,
 * `<!-- mainmatter -->`, `<!-- backmatter -->`).
 *
 * Rules:
 * - If no valid directives are present, the entire document is returned as a single `main` zone.
 * - Directive lines themselves are excluded from every zone's line range and `content`.
 * - Directives inside fenced/indented code blocks, inline code, or HTML comments are ignored.
 * - Canonical zone order is `front` -> `main` -> `back`. Only the first valid directive
 *   advancing the zone order takes effect; duplicate or out-of-order directives are ignored
 *   and kept in the current zone's body as regular HTML comments.
 * - Non-whitespace content appearing before any directive implicitly starts the `main` zone.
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
  let highestOrder = -1;
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let insideHtmlComment = false;

  const appendToActiveOrImplicitMain = (index: number) => {
    if (currentZone === null) {
      const implicitMain: MutableZone = {
        zone: "main",
        directiveLine: null,
        startIndex: 0,
        endIndex: index + 1,
      };
      zones.push(implicitMain);
      currentZone = implicitMain;
      highestOrder = ZONE_ORDER.main;
    } else {
      currentZone.endIndex = index + 1;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (fenceChar !== null) {
      if (isClosingFence(line, fenceChar, fenceLen)) {
        fenceChar = null;
        fenceLen = 0;
      }
      appendToActiveOrImplicitMain(i);
      continue;
    }

    if (!insideHtmlComment) {
      const backtickOpen = line.match(BACKTICK_FENCE_OPEN_REGEX);
      if (backtickOpen) {
        fenceChar = "`";
        fenceLen = backtickOpen[1].length;
        appendToActiveOrImplicitMain(i);
        continue;
      }

      const tildeOpen = line.match(TILDE_FENCE_OPEN_REGEX);
      if (tildeOpen) {
        fenceChar = "~";
        fenceLen = tildeOpen[1].length;
        appendToActiveOrImplicitMain(i);
        continue;
      }

      const detected = parseZoneDirective(line);
      if (detected !== null && ZONE_ORDER[detected] > highestOrder) {
        if (currentZone !== null) {
          currentZone.endIndex = i;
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
      appendToActiveOrImplicitMain(i);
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
