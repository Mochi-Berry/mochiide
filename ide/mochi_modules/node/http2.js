// node:http2 — not available on MochiBerry (named error); constants are provided.
import { unsupported } from "./_internal/errors.js";
const no = (n) => () => { throw unsupported(`http2.${n}`); };
export const createServer = no("createServer"), createSecureServer = no("createSecureServer"), connect = no("connect");
export const getDefaultSettings = () => ({ headerTableSize: 4096, enablePush: true, initialWindowSize: 65535, maxFrameSize: 16384, maxConcurrentStreams: 4294967295, maxHeaderListSize: 65535, enableConnectProtocol: false });
export const getPackedSettings = () => new Uint8Array(0);
export const getUnpackedSettings = () => ({});
export const sensitiveHeaders = Symbol("nodejs.http2.sensitiveHeaders");
export class Http2ServerRequest {}
export class Http2ServerResponse {}
export const constants = {
    NGHTTP2_SESSION_SERVER: 0, NGHTTP2_SESSION_CLIENT: 1, HTTP2_HEADER_STATUS: ":status", HTTP2_HEADER_METHOD: ":method", HTTP2_HEADER_AUTHORITY: ":authority",
    HTTP2_HEADER_SCHEME: ":scheme", HTTP2_HEADER_PATH: ":path", HTTP2_HEADER_PROTOCOL: ":protocol", HTTP2_HEADER_CONTENT_TYPE: "content-type",
    HTTP2_HEADER_CONTENT_LENGTH: "content-length", HTTP2_METHOD_GET: "GET", HTTP2_METHOD_POST: "POST", HTTP_STATUS_OK: 200, HTTP_STATUS_NOT_FOUND: 404,
    NGHTTP2_NO_ERROR: 0, NGHTTP2_CANCEL: 8,
};
export default { createServer, createSecureServer, connect, getDefaultSettings, getPackedSettings, getUnpackedSettings, sensitiveHeaders, constants, Http2ServerRequest, Http2ServerResponse };
