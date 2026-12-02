import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import sharp from "sharp";
import { prepareLensReportImageForPdf, selectLensReportImage } from "./lens-report-image";

const tiny = await sharp({
  create: { width: 8, height: 8, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
}).png().toBuffer();
const tinyEvidence = selectLensReportImage({
  ScreenshotDataUrl: `data:image/png;base64,${tiny.toString("base64")}`,
  RedlinesJson: '[{"Tool":"arrow"}]',
});
const preparedTiny = await prepareLensReportImageForPdf(tinyEvidence);
assert.equal(preparedTiny.kind, "annotated");
assert.equal(preparedTiny.dataUrl, null);
assert.deepEqual(preparedTiny.renderBuffer, tiny, "small verified captures remain byte-identical");

const raw = randomFillSync(Buffer.alloc(2400 * 1800 * 3));
const oversized = await sharp(raw, { raw: { width: 2400, height: 1800, channels: 3 } })
  .png({ compressionLevel: 0 })
  .toBuffer();
assert.ok(oversized.length > 512 * 1024, "fixture must exercise the bounded rendering path");
const preparedOversized = await prepareLensReportImageForPdf({
  kind: "annotated",
  dataUrl: `data:image/png;base64,${oversized.toString("base64")}`,
  hasRedlines: true,
  message: "Verified Lens capture with markups.",
});
assert.equal(preparedOversized.dataUrl, null, "raw base64 must not remain retained");
assert.ok(preparedOversized.renderBuffer);
assert.ok(preparedOversized.renderBuffer.length < oversized.length / 3, "PDF presentation copy must be materially bounded");
const metadata = await sharp(preparedOversized.renderBuffer).metadata();
assert.ok((metadata.width ?? 0) <= 1600);
assert.ok((metadata.height ?? 0) <= 1200);

console.log("Lens report image memory bounding: verified markup classification, byte-preserving small captures, bounded oversized captures PASS");
