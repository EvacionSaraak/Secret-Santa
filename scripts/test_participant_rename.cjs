const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const script = fs.readFileSync("script.js", "utf8");
const startSort = script.indexOf("function sortedParticipantNames(");
const endSort = script.indexOf("// Show participants list in a modal", startSort);
const startRename = script.indexOf("// Renames are identity changes");
const endRename = script.indexOf("// Add a pasted roster", startRename);
assert(startSort >= 0 && endSort > startSort && startRename >= 0 && endRename > startRename);

const original = ["Zoe", "alice", "Bob"];
const ctx = {
  isAdmin: true,
  participants: ["Alice", "Bob", "Cara"],
  TOTAL_BOXES: 3,
  boxes: {
    1: { picker: "Bob", assigned: "Cara" },
    2: { picker: "Alice", assigned: "Bob" },
    3: { picker: "", assigned: "Alice" }
  },
  selectedParticipantNames: new Set(["Bob"]),
  firebaseInitialized: true,
  currentUserName: "ADMIN",
  toCamelCase: s => s.toLowerCase().split(" ").map(x => x.charAt(0).toUpperCase()+x.slice(1)).join(" "),
  alert(message) { throw new Error("Unexpected alert: " + message); },
  console,
  updateBoxDisplay() { this.updated = true; },
  showParticipants() { this.shown = true; },
  Date, Set, Object
};
const event = {
  metadata: { participants: ["Alice", "Bob", "Cara"], totalBoxes: 3 },
  boxes: structuredClone(ctx.boxes)
};
ctx.database = { ref(path) {
  assert.equal(path, "secretSanta");
  return {
    async transaction(fn) {
      const output=fn(event);
      if (!output) return {committed:false};
      return {committed:true,snapshot:{val:()=>structuredClone(output)}};
    }
  };
}};
ctx.updateBoxDisplay=()=>{ctx.updated=true;};
ctx.showParticipants=()=>{ctx.shown=true;};
vm.createContext(ctx);
vm.runInContext(script.slice(startSort,endSort)+script.slice(startRename,endRename),ctx);
const sorted=Array.from(ctx.sortedParticipantNames(original,"az"));
assert.deepEqual(sorted,["alice","Bob","Zoe"]);
assert.deepEqual(Array.from(ctx.sortedParticipantNames(original,"za")),["Zoe","Bob","alice"]);
assert.deepEqual(original,["Zoe","alice","Bob"]);

const input={dataset:{originalName:"Bob"},value:"Robert",disabled:false,isConnected:true};
(async()=>{
 await ctx.renameParticipant(input);
 assert.deepEqual(Array.from(event.metadata.participants),["Alice","Robert","Cara"]);
 assert.equal(event.boxes[1].picker,"Robert");
 assert.equal(event.boxes[2].assigned,"Robert");
 assert.equal(event.boxes[1].assigned,"Cara");
 assert.equal(event.boxes[2].picker,"Alice");
 assert.deepEqual(Object.keys(event.boxes),["1","2","3"]);
 assert.equal(event.metadata.totalBoxes,3);
 assert.equal(ctx.selectedParticipantNames.has("Robert"),true);
 assert.equal(ctx.selectedParticipantNames.has("Bob"),false);
 assert.equal(ctx.updated,true);
 assert.equal(ctx.shown,true);
 assert.equal(ctx.resolveParticipantAlias("Bob",event.metadata.participants,event.nameRenames),"Robert");
 assert.equal(ctx.resolveParticipantAlias("Robert",event.metadata.participants,event.nameRenames),"Robert");
 assert.deepEqual(Array.from(ctx.sortedParticipantNames(event.metadata.participants,"az")),["Alice","Cara","Robert"]);
 console.log("PASS: alphabetical sort, persisted rename, claim/recipient preservation, alias restoration");
})().catch(e=>{console.error(e);process.exitCode=1;});
