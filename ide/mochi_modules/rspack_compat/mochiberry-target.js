/*
 * mochi_modules/rspack_compat/mochiberry-target.js
 *
 * Rspack/rsbuild helpers for bundles that TARGET MochiBerry (mbjs). Pure JS with no
 * mochi imports, so it can be loaded by rspack.config.js running on plain Node.js.
 *
 * What it does: keeps mochiberry's own modules OUT of the bundle, because they exist
 * on the mbjs runtime at execution time, exactly like Node's builtins:
 *
 *   import std from "mbjs:std"            ->  external (stays an import in the output)
 *   import net from "mbjs:net"            ->  external
 *   import napi from "mochi_modules/napi" ->  external (resolved by the mochi node layer)
 *   import "node:fs" / "node:*"           ->  external (provided by mochi_modules/node)
 *
 * Usage in rspack.config.js:
 *   import { mochiberryExternals } from "./mochi_modules/rspack_compat/mochiberry-target.js";
 *   export default { ...config, externals: [...(config.externals ?? []), ...mochiberryExternals()] };
 *
 * or simply, when MOCHI_TARGET=mochiberry is set in the environment, the IDE's
 * rspack.config.js does this itself.
 */

export const MOCHI_EXTERNAL_PREFIXES = ["mbjs:", "mochiberry:", "mochi_modules/", "mochi-modules/"];

export function isMochiberryRequest(request) {
  if (typeof request !== "string") return false;
  if (request === "mbjs") return true;
  if (request.startsWith("node:")) return true;
  return MOCHI_EXTERNAL_PREFIXES.some((p) => request.startsWith(p));
}

/* rspack `externals` entry: every mochiberry module stays an external ESM import. */
export function mochiberryExternals() {
  return [
    function mochiberryExternalsPlugin({ request }, callback) {
      if (isMochiberryRequest(request)) return callback(null, `module ${request}`);
      return callback();
    },
  ];
}

/* Merge into a config object (does not mutate the argument). */
export function withMochiberry(config = {}) {
  const externals = config.externals === undefined
    ? []
    : Array.isArray(config.externals) ? [...config.externals] : [config.externals];
  return {
    ...config,
    externals: [...externals, ...mochiberryExternals()],
  };
}
