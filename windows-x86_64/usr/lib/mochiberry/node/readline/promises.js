import { Interface as CbInterface } from "../readline.js";

export class Interface extends CbInterface {
    constructor(...a) { super(...a); }
    question(query, options = {}) {
        return new Promise((resolve, reject) => {
            if (options.signal && options.signal.aborted) { const e = new Error("The operation was aborted"); e.name = "AbortError"; reject(e); return; }
            CbInterface.prototype.question.call(this, query, options, resolve);
        });
    }
}
export class Readline {
    constructor(stream) { this.stream = stream; this.todo = []; }
    clearLine(dir) { this.todo.push(dir < 0 ? "\x1b[1K" : dir > 0 ? "\x1b[0K" : "\x1b[2K"); return this; }
    clearScreenDown() { this.todo.push("\x1b[0J"); return this; }
    cursorTo(x, y) { this.todo.push(y === undefined ? `\x1b[${x + 1}G` : `\x1b[${y + 1};${x + 1}H`); return this; }
    moveCursor(dx, dy) { if (dx) this.todo.push(dx < 0 ? `\x1b[${-dx}D` : `\x1b[${dx}C`); if (dy) this.todo.push(dy < 0 ? `\x1b[${-dy}A` : `\x1b[${dy}B`); return this; }
    commit() { this.stream.write(this.todo.join("")); this.todo = []; return Promise.resolve(); }
    rollback() { this.todo = []; return this; }
}
export function createInterface(...a) { return new Interface(...a); }
export default { Interface, Readline, createInterface };
