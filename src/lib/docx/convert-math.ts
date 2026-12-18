import {
  AlignmentType,
  Paragraph,
  ShadingType,
  TextRun,
  type ParagraphChild,
} from "docx";
import {
  Math as DocxMath,
  MathParagraph,
  latexToMath,
  type MathComponent,
} from "docx/math";
import type { ResolvedDocxTheme } from "./theme";

export interface InlineMathFallbackStyle {
  size: number;
  color: string;
}

/**
 * Converts a raw LaTeX expression (without outer `$` / `$$` delimiters) into
 * Word OMML (`docx/math`) components. Returns `null` for empty input or
 * unsupported/malformed LaTeX so callers can safely fall back to plain text.
 */
export function convertLatexToMathComponents(
  rawLatex: string
): MathComponent[] | null {
  if (typeof rawLatex !== "string") return null;
  const trimmed = rawLatex.trim();
  if (!trimmed) return null;

  try {
    const components = latexToMath(trimmed);
    if (!Array.isArray(components) || components.length === 0) {
      return null;
    }
    return [...components];
  } catch {
    return null;
  }
}

/**
 * Converts an inline math mdast node (`$...$`) into an OMML `Math` run,
 * falling back to a monospace `TextRun` if `latexToMath` cannot parse it.
 */
export function buildInlineMathChild(
  rawLatex: string,
  style: InlineMathFallbackStyle,
  theme: ResolvedDocxTheme
): ParagraphChild | null {
  if (typeof rawLatex !== "string") return null;
  const trimmed = rawLatex.trim();
  if (!trimmed) return null;

  const components = convertLatexToMathComponents(trimmed);
  if (components) {
    return new DocxMath({ children: components });
  }

  return new TextRun({
    text: trimmed,
    font: theme.fonts.mono,
    size: Math.max(16, style.size - 1),
    color: style.color,
    shading: {
      type: ShadingType.CLEAR,
      fill: theme.colors.bgSubtle,
      color: "auto",
    },
  });
}

/**
 * Converts a display math mdast node (`$$...$$`) into a centered `Paragraph`
 * containing an OMML `MathParagraph` (`m:oMathPara`), falling back to a
 * monospace block paragraph if `latexToMath` cannot parse the expression.
 */
export function buildDisplayMathParagraph(
  rawLatex: string,
  theme: ResolvedDocxTheme
): Paragraph | null {
  if (typeof rawLatex !== "string") return null;
  const trimmed = rawLatex.trim();
  if (!trimmed) return null;

  const components = convertLatexToMathComponents(trimmed);
  if (components) {
    return new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 120, after: 120 },
      children: [
        new MathParagraph({
          alignment: "center",
          children: [new DocxMath({ children: components })],
        }),
      ],
    });
  }

  const lines = trimmed.split(/\r?\n/);
  const fallbackRuns: TextRun[] = lines.map(
    (line, idx) =>
      new TextRun({
        text: line,
        break: idx > 0 ? 1 : undefined,
        font: theme.fonts.mono,
        size: Math.max(16, theme.bodySizeHalfPt - 2),
        color: theme.colors.text,
      })
  );

  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 120, after: 120 },
    shading: {
      type: ShadingType.CLEAR,
      fill: theme.colors.bgSubtle,
      color: "auto",
    },
    children: fallbackRuns,
  });
}
