// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  computeKatexDisplayScale,
  fitWideKatexDisplays,
} from "../PagedPreviewPane";

function makeRect(left: number, width: number, top = 0, height = 30): DOMRect {
  return {
    x: left,
    y: top,
    top,
    bottom: top + height,
    left,
    right: left + width,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

interface MockKatexDisplayOptions {
  clientWidth: number;
  baseContentWidth: number;
  baseFontSizePx?: number;
  minEffectiveFontSizePx?: number;
  extraNonScalingPx?: number;
  includeMathmlWideOverflow?: boolean;
  staticScrollWidth?: boolean;
}

function createMockKatexDisplay(opts: MockKatexDisplayOptions) {
  const baseFont = opts.baseFontSizePx ?? 16;
  const displayEl = document.createElement("span");
  displayEl.className = "katex-display";

  const katexEl = document.createElement("span");
  katexEl.className = "katex";

  const mathmlEl = document.createElement("span");
  mathmlEl.className = "katex-mathml";
  mathmlEl.textContent = "x+y";
  if (opts.includeMathmlWideOverflow) {
    Object.defineProperty(mathmlEl, "scrollWidth", {
      configurable: true,
      get: () => 2400,
    });
  }

  const katexHtml = document.createElement("span");
  katexHtml.className = "katex-html";
  const baseSpan = document.createElement("span");
  baseSpan.className = "base";
  katexHtml.appendChild(baseSpan);

  katexEl.appendChild(mathmlEl);
  katexEl.appendChild(katexHtml);
  displayEl.appendChild(katexEl);

  const currentContentWidth = () => {
    if (opts.staticScrollWidth) {
      return opts.baseContentWidth;
    }
    const inlineSize = katexEl.style.fontSize;
    let effectiveFont = baseFont;
    if (inlineSize.endsWith("px")) {
      const parsed = Number.parseFloat(inlineSize);
      if (Number.isFinite(parsed) && parsed > 0) {
        effectiveFont = Math.max(opts.minEffectiveFontSizePx ?? 0, parsed);
      }
    }
    const ratio = effectiveFont / baseFont;
    return Math.max(
      opts.clientWidth,
      Math.round(opts.baseContentWidth * ratio) + (opts.extraNonScalingPx ?? 0)
    );
  };

  Object.defineProperty(displayEl, "clientWidth", {
    configurable: true,
    get: () => opts.clientWidth,
  });
  displayEl.getBoundingClientRect = () => makeRect(40, opts.clientWidth);

  Object.defineProperty(katexHtml, "scrollWidth", {
    configurable: true,
    get: () => currentContentWidth(),
  });
  baseSpan.getBoundingClientRect = () => {
    const w = opts.staticScrollWidth
      ? opts.baseContentWidth
      : Math.round(
          opts.baseContentWidth *
            (Math.max(
              opts.minEffectiveFontSizePx ?? 0,
              katexEl.style.fontSize.endsWith("px")
                ? Number.parseFloat(katexEl.style.fontSize) || baseFont
                : baseFont
            ) /
              baseFont)
        ) + (opts.extraNonScalingPx ?? 0);
    return makeRect(40, w);
  };

  return { displayEl, katexEl, katexHtml, baseSpan, currentContentWidth };
}

describe("computeKatexDisplayScale (#243)", () => {
  it("returns 1 for invalid, non-positive, or non-overflowing dimensions", () => {
    expect(computeKatexDisplayScale(0, 1000)).toBe(1);
    expect(computeKatexDisplayScale(655, 0)).toBe(1);
    expect(computeKatexDisplayScale(-100, 500)).toBe(1);
    expect(computeKatexDisplayScale(Number.NaN, 500)).toBe(1);
    expect(computeKatexDisplayScale(655, Number.POSITIVE_INFINITY)).toBe(1);
    expect(computeKatexDisplayScale(655, 400)).toBe(1);
    expect(computeKatexDisplayScale(655, 655)).toBe(1);
    expect(computeKatexDisplayScale(655, 655.4)).toBe(1);
  });

  it("scales down wide display equations proportionally with safety margin and floor", () => {
    const scale = computeKatexDisplayScale(655, 1178);
    expect(scale).toBeCloseTo((655 / 1178) * 0.985, 5);
    expect(scale).toBeGreaterThan(0.5);
    expect(scale).toBeLessThan(0.6);

    // 極端に広い数式でも font-size 縮小の下限（0.35）でクランプされること
    expect(computeKatexDisplayScale(655, 5000)).toBe(0.35);
  });
});

describe("fitWideKatexDisplays (#243)", () => {
  it("scales wide .katex-display equations to fit A4 width via font-size without clipping or transform", () => {
    const root = document.createElement("div");
    const { displayEl, katexEl, currentContentWidth } = createMockKatexDisplay({
      clientWidth: 655,
      baseContentWidth: 1178,
      baseFontSizePx: 16,
    });
    root.appendChild(displayEl);

    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue({
      fontSize: "16px",
    } as CSSStyleDeclaration);

    try {
      fitWideKatexDisplays(root);

      expect(displayEl.getAttribute("data-katex-fitted")).toBe("true");
      const appliedPx = Number.parseFloat(katexEl.style.fontSize);
      expect(appliedPx).toBeGreaterThan(8);
      expect(appliedPx).toBeLessThan(9.5);
      expect(currentContentWidth()).toBeLessThanOrEqual(655);
      expect(katexEl.style.transform).toBe("");
    } finally {
      styleSpy.mockRestore();
    }
  });

  it("leaves normal short display equations and inline .katex completely untouched", () => {
    const root = document.createElement("div");
    const shortDisplay = createMockKatexDisplay({
      clientWidth: 655,
      baseContentWidth: 320,
      baseFontSizePx: 16,
      includeMathmlWideOverflow: true,
    });
    root.appendChild(shortDisplay.displayEl);

    const inlineKatex = document.createElement("span");
    inlineKatex.className = "katex";
    const inlineHtml = document.createElement("span");
    inlineHtml.className = "katex-html";
    Object.defineProperty(inlineHtml, "scrollWidth", {
      configurable: true,
      get: () => 900,
    });
    inlineKatex.appendChild(inlineHtml);
    root.appendChild(inlineKatex);

    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue({
      fontSize: "16px",
    } as CSSStyleDeclaration);

    try {
      fitWideKatexDisplays(root);

      expect(shortDisplay.displayEl.hasAttribute("data-katex-fitted")).toBe(
        false
      );
      expect(shortDisplay.katexEl.style.fontSize).toBe("");
      expect(shortDisplay.katexEl.style.transform).toBe("");
      expect(inlineKatex.style.fontSize).toBe("");
      expect(inlineKatex.style.transform).toBe("");
    } finally {
      styleSpy.mockRestore();
    }
  });

  it("refines font-size on a second pass when non-scaling hairlines keep minor overflow", () => {
    const root = document.createElement("div");
    const { displayEl, katexEl, currentContentWidth } = createMockKatexDisplay({
      clientWidth: 655,
      baseContentWidth: 1178,
      baseFontSizePx: 16,
      extraNonScalingPx: 20,
    });
    root.appendChild(displayEl);

    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue({
      fontSize: "16px",
    } as CSSStyleDeclaration);

    try {
      fitWideKatexDisplays(root);

      expect(displayEl.getAttribute("data-katex-fitted")).toBe("true");
      expect(currentContentWidth()).toBeLessThanOrEqual(655);
      expect(katexEl.style.transform).toBe("");
    } finally {
      styleSpy.mockRestore();
    }
  });

  it("falls back to transform scale when browser min font-size or extreme width prevents full fit", () => {
    const root = document.createElement("div");
    const { displayEl, katexEl } = createMockKatexDisplay({
      clientWidth: 655,
      baseContentWidth: 1800,
      baseFontSizePx: 16,
      minEffectiveFontSizePx: 12,
    });
    root.appendChild(displayEl);

    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue({
      fontSize: "16px",
    } as CSSStyleDeclaration);

    try {
      fitWideKatexDisplays(root);

      expect(displayEl.getAttribute("data-katex-fitted")).toBe("true");
      expect(displayEl.style.textAlign).toBe("left");
      expect(katexEl.style.display).toBe("inline-block");
      expect(katexEl.style.transformOrigin).toBe("left center");
      expect(katexEl.style.transform).toMatch(/^scale\(0\.\d+\)$/);
    } finally {
      styleSpy.mockRestore();
    }
  });

  it("is idempotent when called multiple times on the same rendered DOM", () => {
    const root = document.createElement("div");
    const { displayEl, katexEl } = createMockKatexDisplay({
      clientWidth: 655,
      baseContentWidth: 1178,
      baseFontSizePx: 16,
    });
    root.appendChild(displayEl);

    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue({
      fontSize: "16px",
    } as CSSStyleDeclaration);

    try {
      fitWideKatexDisplays(root);
      const firstFontSize = katexEl.style.fontSize;

      fitWideKatexDisplays(root);
      expect(katexEl.style.fontSize).toBe(firstFontSize);
      expect(katexEl.style.transform).toBe("");
    } finally {
      styleSpy.mockRestore();
    }
  });

  it("falls back to em units when computed fontSize is unavailable", () => {
    const root = document.createElement("div");
    const { katexEl } = createMockKatexDisplay({
      clientWidth: 655,
      baseContentWidth: 1178,
      staticScrollWidth: true,
    });
    root.appendChild(katexEl.parentElement!);

    const styleSpy = vi.spyOn(window, "getComputedStyle").mockReturnValue({
      fontSize: "",
    } as CSSStyleDeclaration);

    try {
      fitWideKatexDisplays(root);
      expect(katexEl.style.fontSize).toMatch(/^0\.\d+em$/);
    } finally {
      styleSpy.mockRestore();
    }
  });
});
