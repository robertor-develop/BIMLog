import assert from "node:assert/strict";
import { readInventory } from "./inventory-pages";
import { createLensNextApiClient } from "./lens-next-client";

const rows = Array.from({length: 5001}, (_, index) => ({
  id: 5001-index, projectId: 91, viewpointId: "fixture-"+index, revisionNumber: 1,
  mutationVersion: 2, lifecycleStatus: "active", status: "open", priority: 3,
  hasCapture: true, screenshotUrl: null,
}));
const snapshot = {success:true,streamedMetadata:true,viewpoints:rows,nextBefore:null};
assert.equal((await readInventory(91,async suffix=>{
  assert.equal(suffix,"?inventory=metadata&stream=1");
  return snapshot;
})).viewpoints.length,5001);
for (const nextBefore of [undefined,1]) {
  await assert.rejects(readInventory(91,async()=>({...snapshot,nextBefore})),/snapshot/);
}
await assert.rejects(readInventory(91,async()=>({...snapshot,viewpoints:[rows[0],rows[0]]})),/identity/);
let pages = 0, images = 0;
const api = createLensNextApiClient({token:"fixture", fetchImpl: async (input, init) => {
  const url = new URL(String(input), "https://fixture.invalid");
  assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer fixture");
  if (url.pathname.endsWith("/lens-capture/5001")) {
    images++;
    assert.equal(url.searchParams.get("version"), "2");
    return Response.json({id:5001,projectId:91,version:2,screenshotUrl:"data:image/png;base64,AAAA"});
  }
  assert.equal(url.searchParams.get("inventory"), "metadata");
  pages++;
  const before = Number(url.searchParams.get("before") ?? Infinity);
  const viewpoints = rows.filter(r => r.id < before).slice(0,100);
  return Response.json({success:true,viewpoints,nextBefore:viewpoints.at(-1)?.id === 1 ? null : viewpoints.at(-1)?.id});
}});
const issues = await api.loadIssues(91);
assert.equal(issues.length,5001);
assert.equal(pages,51);
assert.equal(images,0);
const issue = issues.find(i => i.identity.serverId === 5001)!;
assert.equal(await issue.loadCapture!(new AbortController().signal),"data:image/png;base64,AAAA");
assert.equal(images,1);
for (const invalid of [[rows[0], rows[0]], [{...rows[0], projectId:92}]]) {
  await assert.rejects(readInventory(91,async()=>({success:true,viewpoints:invalid})),/legacy identity/);
}
for (const altered of [{id:12},{projectId:92},{version:3}]) {
  const scoped = createLensNextApiClient({token:"fixture", fetchImpl: async input =>
    Response.json(String(input).includes("lens-capture")
      ? {id:5001,projectId:91,version:2,screenshotUrl:"data:image/png;base64,AAAA",...altered}
      : {success:true,viewpoints:[rows[0]],nextBefore:null})});
  const [row] = await scoped.loadIssues(91);
  await assert.rejects(row.loadCapture!(new AbortController().signal));
}
const page = {success:true,viewpoints:[rows[0]],nextBefore:5001};
await assert.rejects(readInventory(91,async () => page),/identity/);
await assert.rejects(readInventory(92,async () => page),/identity/);
await assert.rejects(readInventory(91,async suffix => {
  if (suffix.includes("before")) throw Error("HTTP 500");
  return page;
}), /HTTP 500/);
assert.deepEqual((await readInventory(91,async()=>({success:true,viewpoints:[],nextBefore:null}))).viewpoints,[]);
assert.equal((await readInventory(91,async()=>({success:true,viewpoints:rows}))).viewpoints.length,5001);
console.log("PASS 5001 issues, 51 pages, one requested capture, scope, cursor, mid-read failure, empty, legacy");
