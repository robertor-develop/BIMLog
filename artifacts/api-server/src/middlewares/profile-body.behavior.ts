import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { parseProfileBody } from "./profile-body";

const app = express();
app.patch("/users/me", (req, res, next) => {
  if (!req.headers.authorization) { res.sendStatus(401); return; }
  next();
}, parseProfileBody, express.json({ limit: "1mb" }), (req, res) => {
  res.json({ size: Buffer.byteLength(req.body.avatarUrl.split(",")[1], "base64") });
});
const server = app.listen(0, "127.0.0.1");
try {
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const send = (size: number, authorized = true) => fetch("http://127.0.0.1:" + address.port + "/users/me", {
    method: "PATCH", headers: { "Content-Type": "application/json", ...(authorized ? { Authorization: "fixture" } : {}) },
    body: JSON.stringify({ avatarUrl: "data:image/png;base64," + Buffer.alloc(size).toString("base64") }),
  });
  const mb = 1024 * 1024;
  for (const size of [2 * mb, 5 * mb]) {
    const response = await send(size);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {size});
  }
  for (const size of [5 * mb + 1, 7 * mb]) {
    const response = await send(size);
    assert.equal(response.status, 413);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/);
    assert.equal((await response.json() as {code:string}).code, "PROFILE_IMAGE_TOO_LARGE");
  }
  assert.equal((await send(2 * mb, false)).status, 401);
  console.log("PASS profile request 2 and 5 MiB, oversized JSON responses and anonymous denial");
} finally { server.close(); }
