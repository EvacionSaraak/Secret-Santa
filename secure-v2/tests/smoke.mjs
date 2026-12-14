import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
globalThis.crypto = webcrypto;
const { SecureSantaRoom } = await import(pathToFileURL(new URL("../worker.js", import.meta.url).pathname).href);
class Storage {
  constructor(){this.map=new Map();}
  async get(k){return this.map.get(k);}
  async put(k,v){this.map.set(k,structuredClone(v));}
  async delete(k){this.map.delete(k);}
  async transaction(fn){return fn(this);}
}
const adminPassword="a-very-long-private-secret-for-testing";
const storage=new Storage();
const room=new SecureSantaRoom({storage},{ADMIN_PASSWORD:adminPassword});
const request=async(path,body,token)=>{
  const headers={"x-client-ip":"127.0.0.1"};
  if(body!==undefined)headers["content-type"]="application/json";
  if(token)headers.authorization="Bearer "+token;
  const resp=await room.fetch(new Request("https://example.com/api/"+path,{method:body===undefined?"GET":"POST",headers,body:body===undefined?undefined:JSON.stringify(body)}));
  return {status:resp.status,...await resp.json()};
};
assert.equal((await request("status")).configured,false);
assert.equal((await request("admin/login",{password:"incorrect"})).status,401);
const admin=await request("admin/login",{password:adminPassword});
assert.equal(admin.role,"admin");
assert.equal((await request("admin/reset",{confirm:"RESET EVENT",names:"Alice\nBob\nCarol"},null)).status,401);
const reset=await request("admin/reset",{eventName:"Test",confirm:"RESET EVENT",names:"Alice\nBob\nCarol"},admin.token);
assert.equal(reset.count,3);
assert.equal(reset.access.length,3);
const publicStatus=await request("status");
assert.equal(publicStatus.count,3);
assert.equal((await request("view")).status,401);
const a=reset.access.find(x=>x.name==="Alice"),b=reset.access.find(x=>x.name==="Bob");
assert.equal((await request("participant/login",{name:"Alice",code:"wrong"})).status,401);
const alice=await request("participant/login",a);
const bob=await request("participant/login",b);
assert.equal(alice.role,"participant");
const aliceView=await request("view",undefined,alice.token);
assert(aliceView.boxes.every(box=>!box.assigned && !box.pickedBy));
const choose=aliceView.boxes.find(box=>!box.claimed && box.available);
assert(choose,"Alice should have a valid box");
const result=await request("claim",{number:choose.number},alice.token);
assert.equal(result.success,true);
assert.notEqual(result.assigned,"Alice");
assert.equal((await request("claim",{number:choose.number},alice.token)).status,409);
const bobView=await request("view",undefined,bob.token);
assert(bobView.boxes.every(box=>!box.assigned));
const bobPick=bobView.boxes.find(box=>box.available);
assert(bobPick,"Bob should have at least one safe remaining choice");
const bobResult=await request("claim",{number:bobPick.number},bob.token);
assert.equal(bobResult.success,true);
assert.notEqual(bobResult.assigned,"Bob");
const adminView=await request("view",undefined,admin.token);
assert.equal(adminView.boxes.filter(box=>box.claimed).length,2);
assert.equal((await request("admin/unclaim",{number:choose.number},alice.token)).status,401);
assert.equal((await request("admin/unclaim",{number:choose.number},admin.token)).success,true);
const replacement=await request("admin/reset",{confirm:"RESET EVENT",names:"Delta\nEcho"},admin.token);
assert.equal(replacement.count,2);
assert.equal((await request("view",undefined,alice.token)).status,401);
assert.equal((await request("admin/clear",{confirm:"DELETE EVENT"},admin.token)).success,true);
assert.equal((await request("status")).configured,false);
console.log("PASS: admin auth, reset, participant codes, private assignments, claim, duplicate guard, admin controls, session invalidation and clear");
