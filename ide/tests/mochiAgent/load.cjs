// Load public/src/services/mochiAgent.js in Node regardless of package "type": "module".
const fs = require("fs");
const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "../../public/src/services/mochiAgent.js"), "utf8");
const mod = { exports: {} };
new Function("module", "exports", "window", src)(mod, mod.exports, undefined);
module.exports = mod.exports;
