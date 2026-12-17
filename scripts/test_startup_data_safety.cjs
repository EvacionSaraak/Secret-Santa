const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('script.js', 'utf8');
const start = source.indexOf('// Load the seed file only when a new event');
const end = source.indexOf('// Wrapper function to save state to Firebase with logging',start);
assert(start >= 0 && end > start, 'Protected startup routines must exist');
const functions = source.slice(start,end);
const original = {
  metadata: {participants: ['Dr. Saeed', 'Alice', 'Bob'],totalBoxes:3,lastUpdated:'2026-12-17'},
  boxes: {
    1:{picker:'Alice',assigned:'Bob'},
    2:{picker:'Bob',assigned:'Dr. Saeed'},
    3:{picker:'Dr. Saeed',assigned:'Alice'}
  },
  nameRenames:{n_64_72_2e:'Dr. Saeed'},
  siteContent:{welcome:{title:'Existing event'}}
};
function harness({
  event=original,
  seed='Alice\nBob\nCara',
  readError=false,
  failSeed=false,
  raceEvent=null
}={}) {
  let dbValue=event===null?null:structuredClone(event);
  let writes=0;
  let transactions=0;
  let seedReads=0;
  let shuffles=0;
  const ctx = {
    participants: [], boxes: {}, TOTAL_BOXES:0,
    firebaseInitialized:true, console, Date, Object, Set, structuredClone,
    toCamelCase:s=>s,
    fetch:async()=>{
      seedReads++;
      if (failSeed) throw new Error('Seed unavailable');
      return {ok:true,text:async()=>seed};
    },
    initializeAssignments(){
      shuffles++;
      ctx.boxes = Object.fromEntries(ctx.participants.map((name,i)=>[
        i+1,{picker:'',assigned:name}
      ]));
    },
    database:{
      ref(path){
        assert.equal(path,'secretSanta');
        return {
          async transaction(callback){
            transactions++;
            const pending=callback(dbValue === null ? null : structuredClone(dbValue));
            if (raceEvent) {
              dbValue=structuredClone(raceEvent);
              return {committed:false};
            }
            if (pending===undefined) return {committed:false};
            writes++;
            dbValue=structuredClone(pending);
            return {committed:true};
          },
          async once(){
            if(readError) throw new Error('PERMISSION_DENIED');
            return {val:()=>structuredClone(dbValue)};
          }
        };
      }
    }
  };
  vm.createContext(ctx);
  vm.runInContext(functions,ctx);
  return {ctx, getWrites:()=>writes, getTransactions:()=>transactions,
    getSeedReads:()=>seedReads,getShuffles:()=>shuffles,getEvent:()=>dbValue};
}
(async()=>{
  const full=harness();
  const before=JSON.stringify(full.getEvent());
  await full.ctx.loadBoxesFromFirebase(structuredClone(original));
  assert.equal(JSON.stringify(full.getEvent()),before,'A fully picked event must remain exactly unchanged');
  assert.deepEqual(Object.values(full.ctx.boxes).map(b=>b.picker),
    ['Alice','Bob','Dr. Saeed']);
  assert.equal(full.getWrites(),0);
  assert.equal(full.getTransactions(),0);
  assert.equal(full.getSeedReads(),0);
  assert.equal(full.getShuffles(),0);

  const missing=harness();
  await assert.rejects(missing.ctx.loadBoxesFromFirebase({
    metadata:original.metadata
  }),/incomplete/);
  assert.equal(missing.getWrites(),0);

  const mismatch=harness();
  await assert.rejects(mismatch.ctx.loadBoxesFromFirebase({
    metadata:{participants:['Alice'],totalBoxes:1},boxes:original.boxes
  }),/do not match/);
  assert.equal(mismatch.getWrites(),0);

  const originalNoBoxes=harness();
  await assert.rejects(originalNoBoxes.ctx.loadBoxesFromFirebase({
    metadata:{participants:['Alice'],totalBoxes:1},siteContent:{}
  }),/incomplete/);
  assert.equal(originalNoBoxes.getWrites(),0);

  const newEvent=harness({event:null});
  await newEvent.ctx.loadBoxesFromFirebase(null);
  assert.equal(newEvent.getWrites(),1,'Only a genuinely null event may be initialized');
  assert.equal(newEvent.getTransactions(),1);
  assert.equal(newEvent.getEvent().metadata.totalBoxes,3);

  const seedFailure=harness({event:null,failSeed:true});
  await assert.rejects(seedFailure.ctx.loadBoxesFromFirebase(null),/Seed unavailable/);
  assert.equal(seedFailure.getWrites(),0,'Seed errors must not create an empty event');

  const raced=harness({event:null,raceEvent:original});
  await raced.ctx.loadBoxesFromFirebase(null);
  assert.equal(raced.getWrites(),0,'A concurrent event creation must not be overwritten');
  assert.equal(JSON.stringify(raced.getEvent()),before);
  assert.equal(raced.ctx.boxes[3].picker,'Dr. Saeed');

  const readFail=harness({event:null,raceEvent:original,readError:true});
  await assert.rejects(readFail.ctx.loadBoxesFromFirebase(null),/PERMISSION_DENIED/);
  assert.equal(readFail.getWrites(),0);

  console.log('PASS: existing fully picked event is read-only; mismatches fail closed; first setup uses conditional transaction; races and read failures never overwrite.');
})().catch(error=>{console.error(error);process.exitCode=1;});
