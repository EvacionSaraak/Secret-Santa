const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const script=fs.readFileSync("script.js","utf8");
const a=script.indexOf("function inspectEventNameData(");
const b=script.indexOf("async function auditStoredNamesAndBoxes()",a);
assert(a>=0&&b>a);
const ctx={Set,Object,Array};
vm.createContext(ctx);
vm.runInContext(script.slice(a,b),ctx);
const normal={metadata:{participants:["Dr. Saeed","O'Neil / [MD]","# Alice","Bob"]},
  boxes:{1:{picker:"Bob",assigned:"Dr. Saeed"},2:{picker:"Dr. Saeed",assigned:"O'Neil / [MD]"},
    3:{picker:"",assigned:"# Alice"},4:{picker:"",assigned:"Bob"}},
  nameRenames:{"n_64_72_2e_20_73_61_65_65_64":"Dr. Saeed"}};
assert.equal(ctx.inspectEventNameData(normal).length,0,"Punctuation inside name values must be valid");
assert.equal(normal.boxes[1].picker,"Bob","Audit must not change the original objects");
const broken=structuredClone(normal);
broken.boxes[1].assigned="Unknown";
broken.boxes[2].picker="Bob";
const issues=ctx.inspectEventNameData(broken);
assert(issues.some(x=>x.includes("unknown recipient")));
assert(issues.some(x=>x.includes("Multiple boxes")));
console.log("PASS: safe participant values, no-mutation audit, orphan & duplicate detection");
