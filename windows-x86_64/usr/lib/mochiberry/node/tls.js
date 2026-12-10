// node:tls — no TLS backend (named error).
import { unsupported } from "./_internal/errors.js";
import { Socket } from "./net.js";
const no = (n) => () => { throw unsupported(`tls.${n}`, "TLS is not available"); };
export const connect = no("connect"), createServer = no("createServer"), createSecureContext = no("createSecureContext"), createSecurePair = no("createSecurePair");
export function TLSSocket() { throw unsupported("tls.TLSSocket", "TLS is not available"); }
Object.setPrototypeOf(TLSSocket.prototype, Socket.prototype);
export function Server() { throw unsupported("tls.Server", "TLS is not available"); }
export const checkServerIdentity = () => undefined;
export const getCiphers = () => [];
export const rootCertificates = [];
export const DEFAULT_ECDH_CURVE = "auto", DEFAULT_MIN_VERSION = "TLSv1.2", DEFAULT_MAX_VERSION = "TLSv1.3", DEFAULT_CIPHERS = "";
export default { connect, createServer, createSecureContext, createSecurePair, TLSSocket, Server, checkServerIdentity, getCiphers, rootCertificates, DEFAULT_ECDH_CURVE, DEFAULT_MIN_VERSION, DEFAULT_MAX_VERSION, DEFAULT_CIPHERS };
