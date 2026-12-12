#ifndef MB_MOCHICHROMIUM_ABI_H
#define MB_MOCHICHROMIUM_ABI_H
#ifdef __cplusplus
extern "C" {
#endif

/* ABI for mochichromium — engine plugin. Entry point: mbjs_init_module().
   Runtime exports (verified via mbjs loadNative): */
/*   - connect(wsUrl) -> handle (number)                open a CDP WebSocket      */
/*   - send(handle, json) -> 1|0                        emit one CDP command      */
/*   - recv(handle, timeoutMs) -> json|null|undefined   next CDP message          */
/*   - nextId(handle) -> int                            monotonic command id      */
/*   - close(handle) -> undefined                       close the session         */
/*   - isOpen(handle) -> bool                           socket still up?          */
/*   - httpGet(host, port, path) -> string              target discovery (/json)  */
#ifdef __cplusplus
}
#endif
#endif