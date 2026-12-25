import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { createServer, get, type ClientRequest } from "node:http";
import { once } from "node:events";
import { sendLensInventory } from "./lens-inventory-response";
import express from "express";

const target = new URL(process.env.PROD_DATABASE_URL || "postgres://invalid/invalid");
if (target.hostname !== "127.0.0.1" || target.port !== "55439" || target.pathname !== "/bimlog_p147_fixture")
  throw Error("Only the disposable P147 fixture is allowed");
const {inventoryDb, inventoryMetadataDb} = await import("@workspace/db");
const pending: Promise<void>[] = [];
let active = 0;
const app=express();
const server=createServer(app);
app.use((req,res)=>{
  const list = req.url === "/list";
  const work = (list ? inventoryMetadataDb : inventoryDb).transaction(async tx=>{
    await tx.execute(sql`select 1`);
    async function* rows(){
      if (list) { yield {id:7};return; }
      active++;
      try {
        for(let i=0;i<512;i++) yield {id:i,screenshotUrl:"x".repeat(128*1024)};
      } finally { active--; }
    }
    await sendLensInventory(req,res,{success:true,publishing:{},viewpoints:rows()});
  },{accessMode:"read only"}).catch(e=>{if(!res.destroyed){res.destroy();throw e;}});
  pending.push(work);
});
server.listen(0,"127.0.0.1");
await once(server,"listening");
const address=server.address();
assert(address && typeof address==="object");
const base="http://127.0.0.1:"+address.port;
const readers:ClientRequest[]=[];
try {
  await Promise.all([1,2,3].map(()=>new Promise<void>((resolve,reject)=>{
    const request=get(base+"/legacy",{headers:{"Accept-Encoding":"identity"}},response=>{response.pause();resolve();});
    readers.push(request);request.on("error",reject);request.setTimeout(10000,()=>request.destroy(Error("fixture timeout")));
  })));
  assert.equal(active,3);
  const start=performance.now();
  const response=await fetch(base+"/list",{signal:AbortSignal.timeout(3000)});
  assert.deepEqual((await response.json() as {viewpoints:unknown}).viewpoints,[{id:7}]);
  assert.equal(active,3);
  const elapsed=performance.now()-start;
  assert(elapsed<3000);
  console.log("PASS three paused downloads, independent list in",Math.round(elapsed),"ms");
} finally {
  readers.forEach(r=>r.destroy());server.closeAllConnections();server.close();
  await Promise.all(pending);
}
