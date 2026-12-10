(() => {
  const registry = Object.create(null);
  const cache = Object.create(null);

  function define(id, factory) {
    registry[id] = factory;
  }

  function require(id) {
    if (cache[id]) {
      return cache[id].exports;
    }
    const factory = registry[id];
    if (!factory) {
      throw new Error(`MBBIDE module not found: ${id}`);
    }
    const module = { exports: {} };
    cache[id] = module;
    factory(require, module.exports, module);
    return module.exports;
  }

  window.__MBB = { define, require };
})();
