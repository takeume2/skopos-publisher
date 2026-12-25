export type BadgeCandidateReason = "cell" | "label" | "bold" | "quote" | "bracket";

export interface BadgeCandidate {
  start: number;
  end: number;
  keyword: string;
  replacement: string;
  reason: BadgeCandidateReason;
  snippet: string;
}

interface TextRange { start: number; end: number }
interface LineInfo { text: string; start: number; end: number }
type RawCandidate = Omit<BadgeCandidate, "snippet"> & { lineIndex: number };

const OFFICIAL_BADGE_LABELS: readonly string[] = [
  "Critical", "緊急", "High", "高", "Medium", "中", "Low", "低", "Info", "参考",
  "Scoping", "Active", "Draft", "Final", "Closed",
  "Open", "未対応", "In Progress", "対応中", "Awaiting Retest", "再テスト待ち",
  "Fixed", "修正済み", "Partially Fixed", "部分的に修正",
  "Risk Accepted", "リスク受容", "Not Retested", "再テスト未実施",
];

const CANONICAL_BADGE_MAP = new Map(OFFICIAL_BADGE_LABELS.map((l) => [l.toLowerCase(), l]));
const AMBIGUOUS_JA_KEYWORDS = new Set(["高", "中", "低"]);
const REASON_PRIORITY: Record<BadgeCandidateReason, number> = { cell: 0, label: 1, bold: 2, quote: 3, bracket: 4 };
const MAX_SNIPPET_RADIUS = 40;

const SORTED_KEYWORDS_PATTERN = [...OFFICIAL_BADGE_LABELS]
  .sort((a, b) => b.length - a.length)
  .map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");

const EXISTING_BADGE_REGEX = new RegExp(
  `::(?:[^:\\r\\n](?:[^:\\r\\n]|:(?!:))*?)?::|:(?:${SORTED_KEYWORDS_PATTERN}):`,
  "gi",
);
const LABEL_REGEX = new RegExp(
  `(?:\\b(?:Document Status|Doc Status|Report Status|Findings? Status|Remediation Status|Retest Status|Current Status|Risk Level|Risk Rating|Severity|Status|State|Risk|Impact|Priority|Criticality)|(?:ドキュメントステータス|再テストステータス|対応ステータス|修正ステータス|文書ステータス|リスクレベル|再テスト状況|再テスト結果|ステータス|対応状況|修正状況|重要度|深刻度|危険度|重大度|影響度|優先度|リスク|状態|状況))(?:\\*\\*|__)?[ \\t]*[:：](?:\\*\\*|__)?[ \\t]*(${SORTED_KEYWORDS_PATTERN})`,
  "gi",
);
const BOLD_REGEX = new RegExp(`(?<!\\*)\\*\\*(${SORTED_KEYWORDS_PATTERN})\\*\\*(?!\\*)`, "gi");
const QUOTE_REGEX = new RegExp(`「(${SORTED_KEYWORDS_PATTERN})」`, "gi");
const BRACKET_REGEX = new RegExp(`\\[(${SORTED_KEYWORDS_PATTERN})\\]|【(${SORTED_KEYWORDS_PATTERN})】`, "gi");
const TABLE_DELIMITER_REGEX =
  /^[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)*\|?|:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?)[ \t]*$/;
const EN_WORD_CONT_REGEX = /[A-Za-z0-9_-]/;
const JA_WORD_CONT_REGEX = /[A-Za-z0-9_\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF\u3400-\u4DBFー]/;

function splitLinesWithOffsets(text: string): LineInfo[] {
  const lines: LineInfo[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      const end = i > start && text[i - 1] === "\r" ? i - 1 : i;
      lines.push({ text: text.slice(start, end), start, end });
      start = i + 1;
    }
  }
  lines.push({ text: text.slice(start), start, end: text.length });
  return lines;
}

function mergeRanges(ranges: TextRange[]): TextRange[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: TextRange[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    if (sorted[i].start <= prev.end) prev.end = Math.max(prev.end, sorted[i].end);
    else merged.push({ ...sorted[i] });
  }
  return merged;
}

function overlapsRange(start: number, end: number, ranges: TextRange[]): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid].end <= start) lo = mid + 1;
    else if (ranges[mid].start >= end) hi = mid - 1;
    else return true;
  }
  return false;
}

function isEscaped(text: string, index: number, minIndex = 0): boolean {
  let count = 0;
  for (let k = index - 1; k >= minIndex && text[k] === "\\"; k--) count++;
  return count % 2 === 1;
}

function collectFrontmatterRanges(text: string): TextRange[] {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match || !/^[A-Za-z0-9_-]+[ \t]*:/m.test(match[1])) return [];
  return [{ start: 0, end: match[0].length }];
}

function collectFencedCodeRanges(lines: LineInfo[], frontmatter: TextRange[]): TextRange[] {
  const ranges: TextRange[] = [];
  let open: { char: string; length: number; start: number } | null = null;
  for (const line of lines) {
    if (overlapsRange(line.start, Math.max(line.start + 1, line.end), frontmatter)) continue;
    if (!open) {
      const m = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line.text);
      if (m && !(m[1][0] === "`" && m[2].includes("`"))) open = { char: m[1][0], length: m[1].length, start: line.start };
    } else {
      const m = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line.text);
      if (m && m[1][0] === open.char && m[1].length >= open.length) { ranges.push({ start: open.start, end: line.end }); open = null; }
    }
  }
  if (open && lines.length > 0) ranges.push({ start: open.start, end: lines[lines.length - 1].end });
  return ranges;
}

function collectInlineCodeRanges(text: string, blocked: TextRange[]): TextRange[] {
  const ranges: TextRange[] = [];
  for (let i = 0; i < text.length; ) {
    if (text[i] !== "`" || overlapsRange(i, i + 1, blocked) || isEscaped(text, i)) { i++; continue; }
    let tickEnd = i;
    while (tickEnd < text.length && text[tickEnd] === "`") tickEnd++;
    const tickCount = tickEnd - i;
    let j = tickEnd;
    let closedAt = -1;
    while (j < text.length) {
      if ((text[j] === "\n" && text[j + 1] === "\n") || (text[j] === "\r" && text[j + 1] === "\n" && text[j + 2] === "\r" && text[j + 3] === "\n") || overlapsRange(j, j + 1, blocked)) break;
      if (text[j] === "`") {
        let closeEnd = j;
        while (closeEnd < text.length && text[closeEnd] === "`") closeEnd++;
        if (closeEnd - j === tickCount) { closedAt = closeEnd; break; }
        j = closeEnd;
      } else j++;
    }
    if (closedAt !== -1) { ranges.push({ start: i, end: closedAt }); i = closedAt; }
    else i = tickEnd;
  }
  return ranges;
}

function collectHtmlCommentRanges(text: string, blocked: TextRange[]): TextRange[] {
  const ranges: TextRange[] = [];
  for (let i = 0; i < text.length; ) {
    const openIdx = text.indexOf("<!--", i);
    if (openIdx === -1) break;
    if (overlapsRange(openIdx, openIdx + 4, blocked)) { i = openIdx + 4; continue; }
    const closeIdx = text.indexOf("-->", openIdx + 4);
    if (closeIdx === -1) break;
    const end = closeIdx + 3;
    ranges.push({ start: openIdx, end });
    i = end;
  }
  return ranges;
}

function collectLinkUrlRanges(text: string, lines: LineInfo[], blocked: TextRange[]): TextRange[] {
  const ranges: TextRange[] = [];
  for (const line of lines) {
    if (overlapsRange(line.start, Math.max(line.start + 1, Math.min(line.end, line.start + 1)), blocked)) continue;
    const m = /^[ \t]{0,3}\[[^\]\r\n]+\]:[ \t]*(.+)$/.exec(line.text);
    if (m) ranges.push({ start: line.start + line.text.length - m[1].length, end: line.end });
  }
  for (let i = 0; i < text.length - 1; i++) {
    if (text[i] !== "]" || text[i + 1] !== "(" || isEscaped(text, i) || overlapsRange(i, i + 2, blocked)) continue;
    let hasOpenBracket = false;
    for (let b = i - 1; b >= 0; b--) {
      if ((text[b] === "\n" && text[b - 1] === "\n") || (text[b] === "\n" && text[b - 1] === "\r" && text[b - 2] === "\n")) break;
      if (text[b] === "[" && !isEscaped(text, b) && !overlapsRange(b, b + 1, blocked)) { hasOpenBracket = true; break; }
    }
    if (!hasOpenBracket) continue;
    let j = i + 2;
    let depth = 1;
    let inAngle = false;
    while (j < text.length && depth > 0) {
      if ((text[j] === "\n" && text[j + 1] === "\n") || (text[j] === "\r" && text[j + 1] === "\n" && text[j + 2] === "\r" && text[j + 3] === "\n")) break;
      if (text[j] === "\\" && j + 1 < text.length) { j += 2; continue; }
      if (inAngle) {
        if (text[j] === ">" || text[j] === "\n") inAngle = false;
        j++;
        continue;
      }
      if (text[j] === "<" && text.slice(i + 2, j).trim() === "") { inAngle = true; j++; continue; }
      if (text[j] === "(") depth++;
      else if (text[j] === ")") depth--;
      j++;
    }
    if (depth === 0) { ranges.push({ start: i + 1, end: j }); i = j - 1; }
  }
  for (const regex of [/<(?:https?:\/\/|mailto:)[^<>\s]+>/gi, /\bhttps?:\/\/[^\s<>()「」『』（）【】、。]+/gi]) {
    for (let m: RegExpExecArray | null; (m = regex.exec(text)) !== null; ) {
      if (!overlapsRange(m.index, m.index + m[0].length, blocked)) ranges.push({ start: m.index, end: m.index + m[0].length });
    }
  }
  return ranges;
}

function collectExcludedRanges(text: string, lines: LineInfo[]): { blockExcluded: TextRange[]; all: TextRange[] } {
  const frontmatter = collectFrontmatterRanges(text);
  const fenced = mergeRanges(collectFencedCodeRanges(lines, frontmatter));
  const codeOrFrontmatter = mergeRanges([...frontmatter, ...fenced]);
  const inlineCode = collectInlineCodeRanges(text, codeOrFrontmatter);
  const beforeComments = mergeRanges([...codeOrFrontmatter, ...inlineCode]);
  const htmlComments = collectHtmlCommentRanges(text, beforeComments);
  const beforeLinks = mergeRanges([...beforeComments, ...htmlComments]);
  const linkUrls = collectLinkUrlRanges(text, lines, beforeLinks);
  const badges: TextRange[] = [];
  EXISTING_BADGE_REGEX.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = EXISTING_BADGE_REGEX.exec(text)) !== null; ) {
    badges.push({ start: m.index, end: m.index + m[0].length });
  }
  return {
    blockExcluded: mergeRanges([...codeOrFrontmatter, ...htmlComments]),
    all: mergeRanges([...beforeLinks, ...linkUrls, ...badges]),
  };
}

function resolveOfficialKeyword(raw: string, allowAmbiguousJa: boolean): string | null {
  if (/^[a-z]/.test(raw)) return null;
  const canonical = CANONICAL_BADGE_MAP.get(raw.toLowerCase());
  if (!canonical || (!allowAmbiguousJa && AMBIGUOUS_JA_KEYWORDS.has(canonical))) return null;
  return canonical;
}

const stripQuoteOffset = (lineText: string): number =>
  /^(?:[ \t]{0,3}>[ \t]?)+/.exec(lineText)?.[0].length ?? 0;

function findUnescapedPipes(line: LineInfo, offset: number, excluded: TextRange[]): number[] {
  const pipes: number[] = [];
  for (let i = offset; i < line.text.length; i++) {
    if (line.text[i] === "|" && !isEscaped(line.text, i, offset) && !overlapsRange(line.start + i, line.start + i + 1, excluded)) {
      pipes.push(i);
    }
  }
  return pipes;
}

function isRangeCovered(start: number, end: number, ranges: TextRange[]): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid].end <= start) lo = mid + 1;
    else if (ranges[mid].start > start) hi = mid - 1;
    else return ranges[mid].end >= end;
  }
  return false;
}

function detectTableCellCandidates(lines: LineInfo[], blockExcluded: TextRange[], excluded: TextRange[]): RawCandidate[] {
  const tableRows = new Set<number>();
  const delimiterRows = new Set<number>();
  const inBlockExcluded = (l: LineInfo): boolean => {
    const trimmed = l.text.trim();
    if (trimmed.length === 0) return overlapsRange(l.start, Math.max(l.start + 1, l.end), blockExcluded);
    const start = l.start + (l.text.length - l.text.trimStart().length);
    return isRangeCovered(start, start + trimmed.length, blockExcluded);
  };

  for (let i = 0; i < lines.length; i++) {
    if (inBlockExcluded(lines[i])) continue;
    const content = lines[i].text.slice(stripQuoteOffset(lines[i].text));
    if (!TABLE_DELIMITER_REGEX.test(content)) continue;
    delimiterRows.add(i);
    if (i > 0 && !inBlockExcluded(lines[i - 1]) && findUnescapedPipes(lines[i - 1], stripQuoteOffset(lines[i - 1].text), excluded).length > 0) {
      tableRows.add(i - 1);
    }
    for (let j = i + 1; j < lines.length && !inBlockExcluded(lines[j]); j++) {
      const off = stripQuoteOffset(lines[j].text);
      if (!lines[j].text.slice(off).trim() || findUnescapedPipes(lines[j], off, excluded).length === 0) break;
      tableRows.add(j);
    }
  }

  for (let i = 0; i < lines.length; i++) {
    if (delimiterRows.has(i) || tableRows.has(i) || inBlockExcluded(lines[i])) continue;
    const off = stripQuoteOffset(lines[i].text);
    const trimmed = lines[i].text.slice(off).trim();
    if (trimmed.startsWith("|") && trimmed.endsWith("|") && findUnescapedPipes(lines[i], off, excluded).length >= 2) {
      tableRows.add(i);
    }
  }

  const results: RawCandidate[] = [];
  for (const rowIdx of tableRows) {
    if (delimiterRows.has(rowIdx)) continue;
    const line = lines[rowIdx];
    const off = stripQuoteOffset(line.text);
    const pipes = findUnescapedPipes(line, off, excluded);
    const firstNonWs = line.text.slice(off).search(/\S/);
    if (pipes.length === 0 || firstNonWs === -1) continue;

    const bounds: number[] = [];
    if (pipes[0] > off + firstNonWs) bounds.push(off - 1);
    bounds.push(...pipes);
    if (pipes[pipes.length - 1] < line.text.trimEnd().length - 1) bounds.push(line.text.length);

    for (let b = 0; b < bounds.length - 1; b++) {
      const cellStart = bounds[b] + 1;
      const cellRaw = line.text.slice(cellStart, bounds[b + 1]);
      const trimmed = cellRaw.trim();
      const canonical = trimmed ? resolveOfficialKeyword(trimmed, true) : null;
      if (!canonical) continue;
      const absStart = line.start + cellStart + (cellRaw.length - cellRaw.trimStart().length);
      const absEnd = absStart + trimmed.length;
      if (!overlapsRange(absStart, absEnd, excluded)) {
        results.push({ start: absStart, end: absEnd, keyword: trimmed, replacement: `:${canonical}:`, reason: "cell", lineIndex: rowIdx });
      }
    }
  }
  return results;
}

function isExcludedBracketMatch(lineText: string, start: number, end: number): boolean {
  if (isEscaped(lineText, start)) return true;
  const prevChar = start > 0 ? lineText[start - 1] : "";
  const nextChar = end < lineText.length ? lineText[end] : "";
  if (lineText[start] === "[") {
    return (
      prevChar === "[" ||
      prevChar === "!" ||
      prevChar === "]" ||
      nextChar === "]" ||
      nextChar === "(" ||
      nextChar === "[" ||
      nextChar === ":"
    );
  }
  return prevChar === "【" || nextChar === "】";
}

function detectRegexCandidates(
  lines: LineInfo[],
  excluded: TextRange[],
  regex: RegExp,
  reason: "label" | "bold" | "quote" | "bracket",
): RawCandidate[] {
  const results: RawCandidate[] = [];
  const isLabel = reason === "label";
  const allowAmbiguousJa = isLabel || reason === "bracket";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    regex.lastIndex = 0;
    for (let m: RegExpExecArray | null; (m = regex.exec(line.text)) !== null; ) {
      const rawKw = m[1] ?? m[2];
      if (!rawKw) continue;
      const canonical = resolveOfficialKeyword(rawKw, allowAmbiguousJa);
      if (!canonical) continue;
      if (isLabel) {
        const nextChar = line.text[m.index + m[0].length] ?? "";
        if (nextChar && (/[A-Za-z]/.test(rawKw) ? EN_WORD_CONT_REGEX : JA_WORD_CONT_REGEX).test(nextChar)) continue;
      }
      if (reason === "bracket" && isExcludedBracketMatch(line.text, m.index, m.index + m[0].length)) continue;
      const absStart = line.start + (isLabel ? m.index + m[0].length - rawKw.length : m.index);
      const absEnd = line.start + m.index + m[0].length;
      if (!overlapsRange(absStart, absEnd, excluded)) {
        results.push({ start: absStart, end: absEnd, keyword: rawKw, replacement: `:${canonical}:`, reason, lineIndex: i });
      }
    }
  }
  return results;
}

function buildSnippet(line: LineInfo, start: number, end: number): string {
  const trimmed = line.text.trim();
  if (trimmed.length <= MAX_SNIPPET_RADIUS * 2) return trimmed;
  const winStart = Math.max(0, start - line.start - MAX_SNIPPET_RADIUS);
  const winEnd = Math.min(line.text.length, end - line.start + MAX_SNIPPET_RADIUS);
  return `${winStart > 0 ? "…" : ""}${line.text.slice(winStart, winEnd).trim()}${winEnd < line.text.length ? "…" : ""}`;
}

export function detectBadgeCandidates(markdown: string): BadgeCandidate[] {
  if (typeof markdown !== "string" || markdown.length === 0) return [];
  const lines = splitLinesWithOffsets(markdown);
  const { blockExcluded, all: excluded } = collectExcludedRanges(markdown, lines);
  const raw: RawCandidate[] = [
    ...detectTableCellCandidates(lines, blockExcluded, excluded),
    ...detectRegexCandidates(lines, excluded, LABEL_REGEX, "label"),
    ...detectRegexCandidates(lines, excluded, BOLD_REGEX, "bold"),
    ...detectRegexCandidates(lines, excluded, QUOTE_REGEX, "quote"),
    ...detectRegexCandidates(lines, excluded, BRACKET_REGEX, "bracket"),
  ];
  raw.sort((a, b) => REASON_PRIORITY[a.reason] - REASON_PRIORITY[b.reason] || a.start - b.start);
  const accepted: RawCandidate[] = [];
  for (const c of raw) {
    if (!accepted.some((e) => c.start < e.end && c.end > e.start)) accepted.push(c);
  }
  accepted.sort((a, b) => a.start - b.start);
  return accepted.map(({ lineIndex, ...rest }) => ({
    ...rest,
    snippet: buildSnippet(lines[lineIndex], rest.start, rest.end),
  }));
}
