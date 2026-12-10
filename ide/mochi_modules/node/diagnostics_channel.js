// node:diagnostics_channel
const channels = new Map();
export class Channel {
    constructor(name) { this.name = name; this._subs = []; this._stores = new Map(); }
    get hasSubscribers() { return this._subs.length > 0 || this._stores.size > 0; }
    subscribe(fn) { this._subs.push(fn); }
    unsubscribe(fn) { const i = this._subs.indexOf(fn); if (i < 0) return false; this._subs.splice(i, 1); return true; }
    publish(msg) { for (const fn of this._subs.slice()) { try { fn(msg, this.name); } catch (e) { queueMicrotask(() => { throw e; }); } } }
    bindStore(store, transform) { this._stores.set(store, transform); }
    unbindStore(store) { return this._stores.delete(store); }
    runStores(data, fn, thisArg, ...args) {
        let run = () => fn.apply(thisArg, args);
        for (const [store, tf] of this._stores) { const inner = run; run = () => store.run(tf ? tf(data) : data, inner); }
        this.publish(data);
        return run();
    }
}
export function channel(name) { let c = channels.get(name); if (!c) { c = new Channel(name); channels.set(name, c); } return c; }
export function hasSubscribers(name) { const c = channels.get(name); return !!c && c.hasSubscribers; }
export function subscribe(name, fn) { channel(name).subscribe(fn); }
export function unsubscribe(name, fn) { return channel(name).unsubscribe(fn); }

class TracingChannel {
    constructor(nameOrChannels) {
        const n = typeof nameOrChannels === "string" ? nameOrChannels : null;
        for (const k of ["start", "end", "asyncStart", "asyncEnd", "error"]) this[k] = n ? channel(`tracing:${n}:${k}`) : nameOrChannels[k];
    }
    get hasSubscribers() { return ["start", "end", "asyncStart", "asyncEnd", "error"].some((k) => this[k].hasSubscribers); }
    subscribe(h) { for (const k of Object.keys(h)) this[k] && this[k].subscribe(h[k]); }
    unsubscribe(h) { let ok = true; for (const k of Object.keys(h)) ok = (this[k] && this[k].unsubscribe(h[k])) && ok; return ok; }
    traceSync(fn, ctx = {}, thisArg, ...args) {
        return this.start.runStores(ctx, () => {
            try { const r = fn.apply(thisArg, args); ctx.result = r; return r; }
            catch (e) { ctx.error = e; this.error.publish(ctx); throw e; }
            finally { this.end.publish(ctx); }
        });
    }
    tracePromise(fn, ctx = {}, thisArg, ...args) {
        return this.start.runStores(ctx, () => {
            try {
                const p = Promise.resolve(fn.apply(thisArg, args));
                return p.then((r) => { ctx.result = r; this.asyncStart.publish(ctx); this.asyncEnd.publish(ctx); return r; },
                    (e) => { ctx.error = e; this.error.publish(ctx); this.asyncStart.publish(ctx); this.asyncEnd.publish(ctx); throw e; });
            } catch (e) { ctx.error = e; this.error.publish(ctx); throw e; }
            finally { this.end.publish(ctx); }
        });
    }
    traceCallback(fn, position = -1, ctx = {}, thisArg, ...args) {
        const i = position < 0 ? args.length + position : position;
        const cb = args[i];
        args[i] = (err, res) => { if (err) { ctx.error = err; this.error.publish(ctx); } else ctx.result = res; this.asyncStart.publish(ctx); try { return cb(err, res); } finally { this.asyncEnd.publish(ctx); } };
        return this.traceSync(fn, ctx, thisArg, ...args);
    }
}
export function tracingChannel(n) { return new TracingChannel(n); }
export default { channel, hasSubscribers, subscribe, unsubscribe, tracingChannel, Channel };
