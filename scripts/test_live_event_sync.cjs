const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync("script.js", "utf8");
const start = source.indexOf("function applyFirebaseEventState(");
const end = source.indexOf("function connectToFirebase()", start);
assert(start >= 0 && end > start, "Cannot locate Firebase UI sync function");
const counts = { rebuild: 0, repaint: 0, modal: 0 };
const context = {
  participants: ["Alice", "Bob", "Cara"],
  TOTAL_BOXES: 3,
  isAdmin: true,
  currentUserName: "ADMIN",
  resolveParticipantAlias: () => null,
  applyWelcomeContent: () => {},
  refreshNameSubmitButton: () => {},
  boxes: {
    1: { picker: "", assigned: "Bob" },
    2: { picker: "", assigned: "Cara" },
    3: { picker: "", assigned: "Alice" }
  },
  selectedParticipantNames: new Set(["Bob"]),
  boxGrid: { children: { length: 3 } },
  participantsModal: { classList: { contains: () => true } },
  toCamelCase: name => name.replace(/\b\w/g, letter => letter.toUpperCase()),
  generateBoxes() { counts.rebuild++; this.boxGrid.children.length = this.TOTAL_BOXES; },
  updateBoxDisplay() { counts.repaint++; },
  showParticipants() { counts.modal++; },
  updateSyncStatus() {},
  console: { log() {}, warn() {} },
  isConnected: true,
  JSON, Object, Array, Number, Set
};
// Use lexical closures, not this, for the test functions.
context.generateBoxes = function() { counts.rebuild++; context.boxGrid.children.length = context.TOTAL_BOXES; };
vm.createContext(context);
vm.runInContext(source.slice(start, end), context);
const send = event => context.applyFirebaseEventState(event);
const baseline = { metadata: { participants: ["Alice", "Bob", "Cara"], totalBoxes: 3 },
  boxes: { 1: { picker: "", assigned: "Bob" }, 2: { picker: "", assigned: "Cara" }, 3: { picker: "", assigned: "Alice" } } };
// No changes: do not touch DOM, even when a server timestamp changes.
send(baseline);
send({ ...baseline, metadata: { ...baseline.metadata, lastUpdated: "later" } });
assert.deepEqual(counts, { rebuild: 0, repaint: 0, modal: 0 });
// Another person claims a box: update the grid but do not rebuild it.
const claimed = structuredClone(baseline);
claimed.boxes[2].picker = "Bob";
send(claimed);
assert.equal(counts.repaint, 1);
assert.equal(counts.rebuild, 0);
assert.equal(counts.modal, 0); // Participant modal is closed in this test fixture.
// Participant removed: use a fresh shorter grid, pruning selection.
send({ metadata: { participants: ["Alice", "Cara"], totalBoxes: 2 },
  boxes: { 1: { picker: "", assigned: "Cara" }, 2: { picker: "", assigned: "Alice" } } });
assert.equal(context.TOTAL_BOXES, 2);
assert.equal(context.boxGrid.children.length, 2);
assert.equal(counts.rebuild, 1);
assert.equal(context.selectedParticipantNames.has("Bob"), false);
// Firebase may encode an empty array as null.
send({ metadata: { participants: null, totalBoxes: 0 }, boxes: null });
assert.equal(context.TOTAL_BOXES, 0);
assert.equal(counts.rebuild, 2);
// Repeating the empty event should do nothing.
send({ metadata: { participants: null, totalBoxes: 0, lastUpdated: "later" }, boxes: null });
assert.equal(counts.rebuild, 2);
console.log("PASS: live claim update, roster reduction, empty roster, and no-op updates");
