import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { uploadLimitError, parseProfileBody } from "./profile-body";

const app = express();
app.patch("/users/me", (req, res, next) => {
  if (!req.headers.authorization) { res.sendStatus(401); return; }
  next();
}, parseProfileBody, express.json({ limit: "1mb" }), (req, res) => {
  res.json({ size: Buffer.byteLength(req.body.avatarUrl.split(",")[1], "base64") });
});
import { singleFileUpload } from "./multipart";
app.post("/logo", express.json({limit:"1mb"}), singleFileUpload({fileSize:2*1024*1024},"logo"), (_req,res)=>res.sendStatus(200));
app.use(uploadLimitError);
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
  const logo = "http://127.0.0.1:" + address.port + "/logo";
  const json = await fetch(logo,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({logo:"a".repeat(mb)})});
  assert.equal(json.status,413);
  assert.equal((await json.json() as {code:string}).code,"PAYLOAD_TOO_LARGE");
  for(const size of [mb+1,2*mb,3*mb]){
    const body=new FormData();
    body.append("logo",new Blob([new Uint8Array(size)],{type:"image/png"}),"logo.png");
    const response=await fetch(logo,{method:"POST",body});
    assert.equal(response.status,size<=2*mb?200:413);
    if(size>2*mb) assert.equal((await response.json() as {code:string}).code,"MULTIPART_FILE_TOO_LARGE");
  }
  console.log("PASS profile request 2 and 5 MiB, oversized JSON responses and anonymous denial");
} finally { server.close(); }
