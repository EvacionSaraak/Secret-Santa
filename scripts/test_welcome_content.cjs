const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync("script.js", "utf8");
const start = source.indexOf("// Public welcome-page copy");
const end = source.indexOf("// Connection state", start);
assert(start >= 0 && end > start, "Welcome feature not found");
const elements = new Map();
function get(id) {
    if (!elements.has(id)) elements.set(id, {
        textContent: "", value: "", disabled: false, attributes: {},
        setAttribute(k,v) {this.attributes[k]=v;},
        classList: {add(){},remove(){}}
    });
    return elements.get(id);
}
const nameInput = get("userNameInput");
const submit = get("submitNameBtn");
const ctx = {
    document: {getElementById:get},
    submitNameBtn: submit, userNameInput: nameInput,
    participants: ["Alice","Bob"], JSON, Object,
    alert() {throw new Error("Unexpected alert")}
};
vm.createContext(ctx);
vm.runInContext(source.slice(start,end), ctx);
ctx.refreshNameSubmitButton();
assert.equal(submit.disabled, true);
assert.equal(get("welcomeButtonLabel").textContent, "Please find your name");
nameInput.value = "ali";
ctx.refreshNameSubmitButton();
assert.equal(submit.disabled, true);
nameInput.value = "  aLiCe ";
ctx.refreshNameSubmitButton();
assert.equal(submit.disabled, false);
assert.equal(get("welcomeButtonLabel").textContent, "Open the gift exchange");
ctx.applyWelcomeContent({
    icon:"🎅", eyebrow:"Happy holidays",title:"Our exchange",
    subtitle:"A subtitle",description:"Choose your name",button:"Join the event"
});
assert.equal(get("welcomeTitle").textContent,"Our exchange");
assert.equal(get("welcomeIcon").textContent,"🎅");
assert.equal(get("welcomeButtonLabel").textContent,"Join the event");
nameInput.value = "Not in roster";
ctx.refreshNameSubmitButton();
assert.equal(submit.disabled,true);
assert.equal(get("welcomeButtonLabel").textContent,"Please find your name");
console.log("PASS: empty, partial and matching names; welcome copy applied; disabled label remains fixed");
