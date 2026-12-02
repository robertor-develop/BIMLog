import sharp from "sharp";

export type LensReportImageKind = "annotated" | "capture" | "unavailable";

export type LensReportImageEvidence = {
  kind: LensReportImageKind;
  dataUrl: string | null;
  hasRedlines: boolean;
  message: string;
};

export type PreparedLensReportImageEvidence = LensReportImageEvidence & {
  /** Bounded, PDF-ready bytes. The verified source data URL is not retained. */
  renderBuffer: Buffer | null;
};

const MAX_PDF_SOURCE_BYTES = 512 * 1024;
const MAX_PDF_IMAGE_WIDTH = 1600;
const MAX_PDF_IMAGE_HEIGHT = 1200;

const imageDataUrl = /^data:image\/(png|jpe?g);base64,[a-z0-9+/=\r\n]+$/i;

function readField(record: Record<string, unknown>, pascal: string, camel: string): unknown {
  return record[pascal] ?? record[camel];
}

function nonEmptyPayload(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0 && value.trim() !== "null" && value.trim() !== "[]" && value.trim() !== "{}";
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value && typeof value === "object" && Object.keys(value as Record<string, unknown>).length > 0);
}

/**
 * Selects report imagery only from a previously verified Lens visual package.
 * A raw issue thumbnail is intentionally not accepted here: when redlines exist,
 * silently falling back to an unrelated/unmarked thumbnail would make the report
 * materially misleading.
 */
export function selectLensReportImage(verifiedVisualState: unknown): LensReportImageEvidence {
  if (!verifiedVisualState || typeof verifiedVisualState !== "object" || Array.isArray(verifiedVisualState)) {
    return {
      kind: "unavailable",
      dataUrl: null,
      hasRedlines: false,
      message: "Verified Lens capture unavailable.",
    };
  }

  const state = verifiedVisualState as Record<string, unknown>;
  const hasRedlines = nonEmptyPayload(readField(state, "RedlinesJson", "redlinesJson"));
  const screenshot = String(readField(state, "ScreenshotDataUrl", "screenshotDataUrl") ?? "").trim();

  if (!imageDataUrl.test(screenshot)) {
    return {
      kind: "unavailable",
      dataUrl: null,
      hasRedlines,
      message: hasRedlines
        ? "Annotated Lens capture unavailable; the unmarked image was not substituted."
        : "Verified Lens capture unavailable.",
    };
  }

  return {
    kind: hasRedlines ? "annotated" : "capture",
    dataUrl: screenshot,
    hasRedlines,
    message: hasRedlines ? "Verified Lens capture with markups." : "Verified Lens capture; no markups were recorded.",
  };
}

/**
 * Converts verified capture evidence into bounded PDF-rendering bytes.
 *
 * Small captures are preserved byte-for-byte. Larger captures are decoded and
 * re-encoded one at a time so a project with hundreds of marked-up viewpoints
 * cannot retain hundreds of multi-megabyte base64 strings while PDFKit is also
 * buffering pages. The evidence classification and visual-state digest remain
 * bound to the original verified package; this only prepares its presentation
 * copy for the report.
 */
export async function prepareLensReportImageForPdf(
  evidence: LensReportImageEvidence,
): Promise<PreparedLensReportImageEvidence> {
  if (!evidence.dataUrl) return { ...evidence, renderBuffer: null };

  const comma = evidence.dataUrl.indexOf(",");
  const source = Buffer.from(evidence.dataUrl.slice(comma + 1), "base64");
  if (source.length <= MAX_PDF_SOURCE_BYTES) {
    return { ...evidence, dataUrl: null, renderBuffer: source };
  }

  const renderBuffer = await sharp(source, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize({
      width: MAX_PDF_IMAGE_WIDTH,
      height: MAX_PDF_IMAGE_HEIGHT,
      fit: "inside",
      withoutEnlargement: true,
    })
    .jpeg({ quality: 82, progressive: true, chromaSubsampling: "4:4:4" })
    .toBuffer();

  return { ...evidence, dataUrl: null, renderBuffer };
}

