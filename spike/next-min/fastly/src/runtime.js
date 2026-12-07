import { AbortController, AbortSignal, AsyncLocalStorage, nodeRequire } from './shims.js';

const realGlobal = globalThis;
realGlobal.AsyncLocalStorage ??= AsyncLocalStorage;
realGlobal.self ??= realGlobal;
realGlobal.AbortController ??= AbortController;
realGlobal.AbortSignal ??= AbortSignal;
realGlobal.setImmediate ??= (fn, ...a) => setTimeout(fn, 0, ...a);
realGlobal.clearImmediate ??= (id) => clearTimeout(id);
realGlobal.FinalizationRegistry ??= class { register() {} unregister() {} };

if (!ReadableStream.prototype[Symbol.asyncIterator]) {
  ReadableStream.prototype.values = async function* values({ preventCancel = false } = {}) {
    const reader = this.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      if (!preventCancel) reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  };
  ReadableStream.prototype[Symbol.asyncIterator] = ReadableStream.prototype.values;
}

// StarlingMonkey: "tee() for readable byte streams is not yet implemented"; React Flight
// streams are byte streams. Fall back to a manual (unbounded-buffer) tee.
const nativeTee = ReadableStream.prototype.tee;
ReadableStream.prototype.tee = function tee() {
  try {
    return nativeTee.call(this);
  } catch (err) {
    if (!/not yet implemented/.test(String(err))) throw err;
    const reader = this.getReader();
    const ctrls = [];
    let pulling = null;
    const pump = () => (pulling ??= reader.read().then(({ done, value }) => {
      pulling = null;
      for (const c of ctrls) {
        if (!c) continue;
        if (done) c.close(); else c.enqueue(value.slice ? value.slice() : value);
      }
    }, (e) => { for (const c of ctrls) c?.error(e); }));
    let cancelled = 0;
    const branch = (i) => new ReadableStream({
      start(c) { ctrls[i] = c; },
      pull() { return pump(); },
      cancel(reason) { ctrls[i] = null; if (++cancelled === 2) return reader.cancel(reason); },
    });
    return [branch(0), branch(1)];
  }
};

const entries = new Map();

export function registerFunction(entryKey, env, factory) {
  const g = Object.create(realGlobal);
  // Own data properties: the inherited global accessors (e.g. `self`) reject non-global receivers.
  const own = (k, value) => Object.defineProperty(g, k, { value, writable: true, configurable: true, enumerable: true });
  own('globalThis', g);
  own('self', g);
  own('process', { env: { ...env, NEXT_RUNTIME: 'edge' }, versions: {}, nextTick: (fn, ...a) => queueMicrotask(() => fn(...a)) });
  own('AsyncLocalStorage', AsyncLocalStorage);
  own('_ENTRIES', {});
  factory.call(g, g, g, nodeRequire, g.process, g._ENTRIES);
  entries.set(entryKey, () => g._ENTRIES[entryKey]);
}

export function getEntry(entryKey) {
  const get = entries.get(entryKey);
  return get && get();
}
