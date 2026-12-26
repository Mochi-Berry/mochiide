window.__MBB.define("services/hostInfo", (_require, exports) => {
  /* Real host platform/binary label, injected by the server bootstrap.
   * The UI used to hard-code "mbjs.exe" / "win32", so a Linux host still
   * showed Windows labels everywhere. Fallback is the neutral "mbjs",
   * never a guessed ".exe". */
  function host() {
    const boot = (typeof window !== "undefined" && window.__MBBIDE_BOOTSTRAP__) || {};
    return boot.host || {};
  }
  exports.hostPlatform = () => String(host().platform || "");
  exports.binaryName = () => String(host().binaryName || "mbjs");
  exports.ownerAccess = () => {
    const boot = (typeof window !== "undefined" && window.__MBBIDE_BOOTSTRAP__) || {};
    return boot.ownerAccess || { mode: "owner" };
  };
});
