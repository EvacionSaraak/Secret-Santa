const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync("firebase-integration.js", "utf8");
const start = source.indexOf("function hasValidRemainingAssignment(");
const end = source.indexOf("/**\n * Subscribe to the entire event state",start);
assert(start >= 0 && end > start);
const context = {Set, Map, Object, Array, console, firebaseInitialized: true};
vm.createContext(context);
vm.runInContext(source.slice(start,end),context);
const {hasValidRemainingAssignment:feasible,canParticipantClaimBox:allowed}=context;

// Three recipients, with a dangerous last-person outcome.
// Alice cannot claim #2, as that would leave Bob with the self-assigned #1.
const p=["Alice","Bob","Cara"];
const b={
  1:{picker:"",assigned:"Bob"},
  2:{picker:"",assigned:"Cara"},
  3:{picker:"Cara",assigned:"Alice"}
};
assert.equal(feasible(b,p),true);
assert.equal(allowed(2,"Alice",b,p),false,"must hide box that would strand Bob");
assert.equal(allowed(1,"Alice",b,p),true);
assert.equal(allowed(1,"Bob",b,p),false,"must hide self-gift box");
assert.equal(allowed(2,"Bob",b,p),true);
assert.equal(b[2].picker,"","feasibility must not mutate boxes");
// With Alice claiming #1, Bob can still claim #2.
const next={...b,1:{...b[1],picker:"Alice"}};
assert.equal(allowed(2,"Bob",next,p),true);
assert.equal(allowed(1,"Bob",next,p),false);
assert.equal(feasible({...next,2:{...b[2],picker:"Bob"}},p),true);
// No second selection by the same participant.
assert.equal(allowed(2,"Alice",next,p),false);
assert.equal(feasible({...next,2:{...b[2],picker:"Alice"}},p),false);
// Missing box, invalid picker and duplicate recipients fail closed.
assert.equal(feasible({1:b[1]},p),false);
assert.equal(feasible({1:b[1],2:{...b[2],assigned:"Bob"},3:b[3]},p),false);
assert.equal(allowed(2,"Unknown",b,p),false);

function fakeDb(initial) {
  let current=structuredClone(initial);
  return {
    ref(path) {
      assert.equal(path,"secretSanta","all claims must transact on full event");
      return {
        async transaction(fn) {
          // Simulates Firebase re-running transaction callback against current state.
          const before=structuredClone(current);
          const after=fn(before);
          if(after===undefined) return {committed:false,snapshot:{val:()=>current}};
          current=structuredClone(after);
          return {committed:true,snapshot:{val:()=>structuredClone(current)}};
        }
      };
    },
    snapshot:()=>structuredClone(current)
  };
}
(async()=>{
  const db=fakeDb({metadata:{participants:p,totalBoxes:3},boxes:b});
  context.database=db;
  const bad=await context.claimBoxAtomic(2,"Alice");
  assert.equal(bad.success,false,"atomic server check rejects lockout-causing claim");
  const yes=await context.claimBoxAtomic(1,"Alice");
  assert.equal(yes.success,true);
  assert.equal(yes.assigned,"Bob");
  const duplicate=await context.claimBoxAtomic(2,"Alice");
  assert.equal(duplicate.success,false,"reject double claim across box IDs");
  const last=await context.claimBoxAtomic(2,"Bob");
  assert.equal(last.success,true);
  assert.equal(db.snapshot().boxes[3].picker,"Cara");
  assert.deepEqual(Object.values(db.snapshot().boxes).map(x=>x.picker),["Alice","Bob","Cara"]);

  // Two racing requests for different boxes by the same participant:
  // the first can commit, the next must be rejected by the full-event check.
  const fresh=fakeDb({metadata:{participants:p,totalBoxes:3},boxes:b});
  context.database=fresh;
  const simultaneous=await Promise.all([
    context.claimBoxAtomic(1,"Alice"),
    context.claimBoxAtomic(2,"Alice")
  ]);
  assert.equal(simultaneous.filter(x=>x.success).length,1);
  assert.equal(Object.values(fresh.snapshot().boxes).filter(x=>x.picker==="Alice").length,1);
  console.log("PASS: no lockouts, no self-gifts, no duplicate claims, atomic full-event checks");
})().catch(error=>{console.error(error);process.exitCode=1;});
