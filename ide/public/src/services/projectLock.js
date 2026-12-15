window.__MBB.define("services/projectLock", (_require, exports) => {
  /*
   * The password prompt of locked projects (server: src/server/projectSandbox.js). useWorkspace calls
   * ask(name) when the server answers 423 LOCKED; the App shows the prompt (ProjectPasswordPrompt)
   * and the promise gives the password, or "" when the user cancels. A wrong password asks again.
   */
  const { reactive } = window.Vue;
  const prompt = reactive({ open: false, name: "", wrong: false });
  let resolver = null;

  function ask(name, { wrong = false } = {}) {
    if (resolver) resolver("");
    prompt.open = true;
    prompt.name = String(name || "");
    prompt.wrong = Boolean(wrong);
    return new Promise((resolve) => { resolver = resolve; });
  }
  function answer(password) {
    const r = resolver;
    resolver = null;
    prompt.open = false;
    if (r) r(String(password || ""));
  }
  /** call fn(password) until it is not LOCKED / WRONG_PASSWORD or the user cancels */
  async function withUnlock(name, fn) {
    let password = "";
    let wrong = false;
    for (;;) {
      try {
        return await fn(password);
      } catch (err) {
        if (!err || (err.code !== "LOCKED" && err.code !== "WRONG_PASSWORD")) throw err;
        wrong = err.code === "WRONG_PASSWORD";
        password = await ask(name, { wrong });
        if (!password) {
          const e = new Error("The project is locked.");
          e.code = "CANCELLED";
          throw e;
        }
      }
    }
  }

  exports.prompt = prompt;
  exports.ask = ask;
  exports.answer = answer;
  exports.withUnlock = withUnlock;
});
