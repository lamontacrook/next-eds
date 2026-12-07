// Node built-ins that Next's edge chunks pull in via `require("node:*")` (the Vercel Edge
// Runtime provides these; @fastly/js-compute does not).
import { Buffer } from 'buffer';

const STICKY = true;

// The `buffer` npm polyfill rejects plain Uint8Array needles; Node accepts them.
for (const m of ['indexOf', 'lastIndexOf', 'includes']) {
  const orig = Buffer.prototype[m];
  Buffer.prototype[m] = function (val, ...rest) {
    return orig.call(this, val instanceof Uint8Array && !Buffer.isBuffer(val) ? Buffer.from(val.buffer, val.byteOffset, val.byteLength) : val, ...rest);
  };
}

// Fastly Compute runs one request per Wasm instance, so a "current store" that survives
// across awaits is close to correct; nested `run` calls restore the outer store when their
// callback settles. Concurrent interleaved runs inside one request can observe the wrong
// store — this is the main correctness gap vs. a real AsyncLocalStorage.
export class AsyncLocalStorage {
  #store;
  getStore() { return this.#store; }
  run(store, fn, ...args) {
    // STICKY mode: keep the store after `run` returns, because React/Next continue work for
    // this store in later macrotasks that a userland ALS cannot follow. Correct only while a
    // single request owns the instance and stores are entered outer→inner (no re-entry).
    if (STICKY) {
      this.#store = store;
      return fn(...args);
    }
    const prev = this.#store;
    this.#store = store;
    let result;
    try {
      result = fn(...args);
    } catch (err) {
      this.#store = prev;
      throw err;
    }
    if (result && typeof result.then === 'function') {
      return result.finally(() => { if (this.#store === store) this.#store = prev; });
    }
    this.#store = prev;
    return result;
  }
  exit(fn, ...args) { return this.run(undefined, fn, ...args); }
  enterWith(store) { this.#store = store; }
  disable() { this.#store = undefined; }
  static bind(fn) { return fn; }
  static snapshot() { return (fn, ...args) => fn(...args); }
}

const util = {
  inspect: (v) => { try { return JSON.stringify(v); } catch { return String(v); } },
  format: (...a) => a.map(String).join(' '),
  promisify: (fn) => (...a) => new Promise((res, rej) => fn(...a, (e, v) => (e ? rej(e) : res(v)))),
  TextEncoder,
  TextDecoder,
  types: { isPromise: (v) => v instanceof Promise },
  deprecate: (fn) => fn,
  inherits: (c, p) => Object.setPrototypeOf(c.prototype, p.prototype),
};

const modules = {
  'node:async_hooks': { AsyncLocalStorage },
  'node:buffer': { Buffer },
  'node:util': util,
};

export function nodeRequire(id) {
  const mod = modules[id] ?? modules[`node:${id}`];
  if (!mod) throw new Error(`[fastly-spike] unsupported module ${id}`);
  return mod;
}

export class AbortSignal {
  aborted = false;
  reason = undefined;
  onabort = null;
  #listeners = new Set();
  addEventListener(type, fn) { if (type === 'abort') this.#listeners.add(fn); }
  removeEventListener(type, fn) { this.#listeners.delete(fn); }
  throwIfAborted() { if (this.aborted) throw this.reason; }
  _abort(reason) {
    if (this.aborted) return;
    this.aborted = true;
    this.reason = reason ?? new Error('AbortError');
    const ev = { type: 'abort', target: this };
    this.onabort?.(ev);
    for (const fn of this.#listeners) fn(ev);
  }
  static abort(reason) { const s = new AbortSignal(); s._abort(reason); return s; }
  static timeout() { return new AbortSignal(); }
  static any() { return new AbortSignal(); }
}

export class AbortController {
  signal = new AbortSignal();
  abort(reason) { this.signal._abort(reason); }
}
