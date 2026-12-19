import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const IDE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = fs.readFileSync(
  path.join(IDE, "extensions/default/mochibrowser-extide/web/core.js"),
  "utf8"
);
let core;
class TestFormData {
  constructor(form) { this.entries = form.entries || []; }
  forEach(callback) {
    for (const [name, value] of this.entries) callback(value, name);
  }
}

vm.runInNewContext(source, {
  URL,
  URLSearchParams,
  FormData: TestFormData,
  window: {
    __MBB: {
      define(_name, factory) {
        const module = { exports: {} };
        factory(() => {}, {}, module);
        core = module.exports;
      }
    }
  }
}, { filename: "mochibrowser-core.js" });

const form = {
  entries: [["q", "hello world"]],
  getAttribute(name) {
    return ({ method: "post", action: "/legacy-search?client=browser" })[name] || null;
  }
};
const submitter = {
  name: "btnK",
  value: "Google Search",
  getAttribute(name) {
    return ({
      formmethod: "get",
      formaction: "https://www.google.com/search?source=homepage"
    })[name] || null;
  }
};

assert.equal(
  core.formUrl(form, "https://www.google.com/", submitter),
  "https://www.google.com/search?source=homepage&q=hello+world&btnK=Google+Search"
);
assert.equal(core.formUrl(form, "https://www.google.com/"), null);
console.log("MochiBrowser form tests passed.");
