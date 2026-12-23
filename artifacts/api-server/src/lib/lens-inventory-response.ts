import type { Request, Response } from "express";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

type Inventory = {
  success: true;
  publishing: object;
  viewpoints: readonly object[] | AsyncIterable<object>;
  nextBefore?: number | null;
  streamedMetadata?: boolean;
};

// Keep the existing JSON contract for installed clients. Serialize one row at a
// time so the HTTP stack can forward the body without buffering every image.
async function* inventoryChunks({ viewpoints, ...header }: Inventory) {
  yield JSON.stringify(header).slice(0, -1) + ',"viewpoints":[';
  let first = true;
  for await (const row of viewpoints) {
    yield (first ? "" : ",") + JSON.stringify(row);
    first = false;
  }
  yield "]}";
}

export async function sendLensInventory(req: Request, res: Response, inventory: Inventory) {
  res.set("Cache-Control", "private, no-store").vary("Accept-Encoding").type("json");
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const encoding = req.acceptsEncodings("gzip", "identity");
  if (!encoding) {
    res.status(406).end();
    return;
  }
  // pipeline respects socket backpressure and stops on disconnect. A truncated
  // inventory must fail JSON parsing rather than appear to be a smaller project.
  if (encoding === "gzip") {
    res.set("Content-Encoding", "gzip");
    await pipeline(inventoryChunks(inventory), createGzip({ level: 1 }), res);
  } else {
    await pipeline(inventoryChunks(inventory), res);
  }
}
