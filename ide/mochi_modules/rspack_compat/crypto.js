/*
 * rspack_compat/crypto.js — node:crypto over mochicrypto (E:/bcf/sevm).
 *
 * mochicrypto already exposes a Node-shaped surface (createHash, createHmac,
 * randomBytes, timingSafeEqual, createCipheriv) backed by mochiossil/mochicrypto
 * native plugins — so nothing here reimplements a primitive. What mochicrypto
 * does not provide fails by name.
 */
import { missingCapability } from "./errors.js";

let native = null;
let nativeError = "";

try {
  const mod = await import("E:/bcf/sevm/node_modules/mochicrypto/index.js");
  native = mod.default || mod;
  if (typeof mod.createHash === "function") native = { ...mod, ...(mod.default || {}) };
} catch (err) {
  nativeError = err instanceof Error ? err.message : String(err);
}

function ensure(api) {
  if (!native) {
    throw missingCapability(`crypto.${api}`, "rspack_compat", nativeError || "mochicrypto did not load");
  }
  return native;
}

const cryptoMod = {
  createHash(alg) {
    const mod = ensure("createHash");
    if (typeof mod.createHash === "function") return mod.createHash(alg);
    throw missingCapability(`crypto.createHash(${alg})`, "rspack_compat");
  },

  createHmac(alg, key) {
    const mod = ensure("createHmac");
    if (typeof mod.createHmac === "function") return mod.createHmac(alg, key);
    throw missingCapability(`crypto.createHmac(${alg})`, "rspack_compat");
  },

  randomBytes(size) {
    const mod = ensure("randomBytes");
    return mod.randomBytes(Number(size));
  },

  randomUUID() {
    const mod = ensure("randomUUID");
    if (typeof mod.randomUUID === "function") return mod.randomUUID();
    throw missingCapability("crypto.randomUUID", "rspack_compat");
  },

  timingSafeEqual(a, b) {
    const mod = ensure("timingSafeEqual");
    return mod.timingSafeEqual(a, b);
  },

  createCipheriv(alg, key, iv) {
    const mod = ensure("createCipheriv");
    if (typeof mod.createCipheriv === "function") return mod.createCipheriv(alg, key, iv);
    throw missingCapability("crypto.createCipheriv", "rspack_compat", "streaming ciphers are not shimmed");
  },

  createDecipheriv(alg, key, iv) {
    const mod = ensure("createDecipheriv");
    if (typeof mod.createDecipheriv === "function") return mod.createDecipheriv(alg, key, iv);
    throw missingCapability("crypto.createDecipheriv", "rspack_compat");
  },

  createSign() {
    throw missingCapability("crypto.createSign", "rspack_compat", "asymmetric signing is not shimmed");
  },

  getRandomValues(array) {
    const mod = ensure("getRandomValues");
    return mod.getRandomValues(array);
  },

  get constants() {
    return {};
  }
};

export default cryptoMod;
export const { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } = cryptoMod;
export const nativeAvailable = () => Boolean(native);
