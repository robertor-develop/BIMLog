import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { sendLensInventory } from "./lens-inventory-response";

async function verifyInventory() {
  const app = express();
  const inventory = {
    success: true as const,
    publishing: { contractVersion: "lens-next-publish.v1", allowed: false, actions: ["status", "comment", "assignment"] },
    viewpoints: Array.from({ length: 228 }, (_, index) => ({
      projectId: 7, id: index + 1, viewpointId: "test-" + index,
      note: 'Coordinación \n "revisión" ' + index, status: "open", revisionNumber: 1,
      screenshotUrl: "data:image/jpeg;base64," + randomBytes(111000).toString("base64"),
    })),
  };
  const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
  const expected = hash(JSON.stringify(inventory));
  app.get("/inventory", (req, res) => sendLensInventory(req, res, inventory));
  app.get("/empty", (req, res) => sendLensInventory(req, res, { ...inventory, viewpoints: [] }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    const base = "http://127.0.0.1:" + address.port;
    for (const encoding of ["identity", "gzip"]) {
      const response = await fetch(base + "/inventory", { headers: { "Accept-Encoding": encoding } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.match(response.headers.get("vary") ?? "", /Accept-Encoding/i);
      assert.equal(response.headers.get("content-encoding"), encoding === "gzip" ? "gzip" : null);
      assert.equal(response.headers.get("content-length"), null);
      assert.equal(response.headers.get("transfer-encoding"), "chunked");
      const bytes = Buffer.from(await response.arrayBuffer());
      assert(bytes.length > 32 * 1024 * 1024);
      assert.equal(hash(bytes), expected);
      console.log("PASS", encoding, bytes.length, "bytes, all 228 entries byte-identical");
    }
    const empty = await fetch(base + "/empty");
    assert.deepEqual(await empty.json(), { ...inventory, viewpoints: [] });
    const refused = await fetch(base + "/empty", { headers: { "Accept-Encoding": "gzip;q=0, identity;q=0" } });
    assert.equal(refused.status, 406);
    console.log("PASS empty inventory and unsupported encoding");
  } finally {
    server.close();
  }
}
verifyInventory().catch(error => { console.error(error); process.exitCode = 1; });
