// Loads the drawing kernel (map.wasm, built from the Blood source in wasm/) and hands out its memory.

// Compiles the kernel, or gives null where WebAssembly or its SIMD instructions are missing.
export async function fetchKernel() {
  try {
    const r = await fetch(new URL('../map.wasm', import.meta.url));
    return r.ok ? await WebAssembly.compile(await r.arrayBuffer()) : null;
  } catch (e) {
    return null;
  }
}
// One running copy of the kernel. `make` and `put` give blocks of its memory: { p: address, n: length, a: typed array }.
export async function startKernel(module) {
  const fn = (await WebAssembly.instantiate(module, {})).exports;
  fn.__wasm_call_ctors?.();
  const make = (Type, n) => {
    const p = fn.blood_alloc(Math.max(1, n) * Type.BYTES_PER_ELEMENT, 16) >>> 0;
    if (!p) throw new Error('out of memory');
    return {
      p,
      n,
      // a new view each time, since growing the memory detaches the old ones
      get a() {
        return new Type(fn.memory.buffer, p, n);
      },
    };
  };
  return {
    fn,
    make,
    // A block of zeros.
    zeros(Type, n) {
      const block = make(Type, n);
      new Uint8Array(fn.memory.buffer, block.p, block.a.byteLength).fill(0);
      return block;
    },
    put(array) {
      const block = make(array.constructor, array.length);
      block.a.set(array);
      return block;
    },
    free(block) {
      fn.blood_free(block.p, block.n * block.a.BYTES_PER_ELEMENT);
    },
    // Calls a kernel function: blocks turn into the address and length it expects.
    call(name, ...args) {
      return fn[name](...args.flatMap(x => (typeof x === 'object' ? [x.p, x.n] : [x])));
    },
  };
}
