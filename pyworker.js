/* Stepframe: runs CPython (Pyodide) in a worker. Every file comes from this page's own address, and no code leaves the browser.
   The standard library arrives as plain source text and is packed here into the archive that Python expects. */
const VERSION = "314.0.8-1",
  BASE = new URL("./", import.meta.url).href,
  SIZES = { "pyodide/pyodide.asm.wasm": 9597892, "pylib/core.json": 4705477 };
/* numpy is a third download, only for programs that import it */
const NUMPY = {
  path: "pylib/numpy.zip",
  size: 2717815,
  name: /^[ \t]*(?:import|from)[ \t]+(?:[\w. \t]+,[ \t]*)*numpy\b/m,
};
let run = null,
  addNumpy = null, // hands numpy to Python; empty once that is done
  store = null, // the copies kept in this browser
  what = "", // the package on its way, if it is not Python itself
  got = {},
  total = Object.values(SIZES).reduce((a, b) => a + b);

const progress = () =>
  postMessage({ what, tick: Math.min(99, Math.round((Object.values(got).reduce((a, b) => a + b, 0) / total) * 100)) });

/* Downloads one of the large files, keeping a copy in this browser so later visits start faster.
   Change VERSION when one of them changes. */
const download = fetch.bind(self); // lock() takes the public one away
async function load(path) {
  const url = BASE + path;
  let r = store && (await store.match(url).catch(() => null));
  if (!r) {
    const net = await download(url);
    if (!net.ok) throw new Error(`${path} did not download (${net.status}).`);
    const parts = [],
      rd = net.body.getReader();
    let n = 0;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      parts.push(value);
      n += value.length;
      got[path] = n;
      progress();
    }
    const body = new Blob(parts),
      type = net.headers.get("content-type") || "application/octet-stream";
    r = new Response(body, { headers: { "content-type": type } });
    if (store) store.put(url, r.clone()).catch(() => {});
  }
  if (SIZES[path]) got[path] = SIZES[path];
  progress();
  return r;
}

/* ---------- a minimal zip writer: stored entries, no compression ---------- */
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n >>> 0;
});
const crc = (b) => {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function zip(files) {
  const enc = new TextEncoder(),
    out = [],
    dir = [];
  let at = 0,
    dirLen = 0;
  const push = (l, b) => {
    l.push(b);
    return b.length;
  };
  const head = (sig, size, name, sum, len, extra) => {
    const d = new DataView(new ArrayBuffer(size));
    d.setUint32(0, sig, true);
    let o = 4;
    if (extra != null) {
      d.setUint16(o, 20, true);
      o += 2;
    }
    d.setUint16(o, 20, true);
    d.setUint16(o + 2, 0x800, true);
    d.setUint16(o + 6, 0, true);
    d.setUint16(o + 8, 0x21, true);
    d.setUint32(o + 10, sum, true);
    d.setUint32(o + 14, len, true);
    d.setUint32(o + 18, len, true);
    d.setUint16(o + 22, name.length, true);
    if (extra != null) d.setUint32(42, extra, true);
    return new Uint8Array(d.buffer);
  };
  for (const [n, text] of Object.entries(files)) {
    const name = enc.encode(n),
      b = enc.encode(text),
      sum = crc(b);
    dirLen += push(dir, head(0x02014b50, 46, name, sum, b.length, at)) + push(dir, name);
    at += push(out, head(0x04034b50, 30, name, sum, b.length)) + push(out, name) + push(out, b);
  }
  const e = new DataView(new ArrayBuffer(22)),
    n = Object.keys(files).length;
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, n, true);
  e.setUint16(10, n, true);
  e.setUint32(12, dirLen, true);
  e.setUint32(16, at, true);
  return new Blob([...out, ...dir, new Uint8Array(e.buffer)]);
}

/* Python can reach JavaScript, and a program may come from a share link. So before any program runs, everything that could
   touch the network, or what this site keeps in the browser (the saved copy of Python included), is taken out of this worker. */
function lock() {
  const gone =
    "fetch XMLHttpRequest WebSocket WebSocketStream EventSource WebTransport caches indexedDB importScripts Worker SharedWorker BroadcastChannel webkitRequestFileSystem webkitRequestFileSystemSync webkitResolveLocalFileSystemURL webkitResolveLocalFileSystemSyncURL".split(
      " ",
    );
  const strip = (o, names) => {
    for (; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
      for (const n of names) {
        try {
          delete o[n];
        } catch {} // the check below reports it
      }
  };
  strip(self, gone);
  strip(self.navigator, ["storage", "locks", "serviceWorker", "storageBuckets", "sendBeacon"]);
  const left = gone.filter((n) => n in self);
  if (left.length) throw new Error("this browser would not let Stepframe shut off " + left.join(", "));
}

async function boot() {
  try {
    store = await caches.open("stepframe-python-" + VERSION);
  } catch {}
  const wasm = load("pyodide/pyodide.asm.wasm"),
    core = load("pylib/core.json"),
    text = async (p) => {
      const r = await fetch(BASE + p);
      if (!r.ok) throw new Error(`${p} did not download (${r.status}).`);
      return r.text();
    };
  const [{ loadPyodide }, w, c, names, src] = await Promise.all([
    import("./pyodide/pyodide.mjs"),
    wasm,
    core,
    text("pylib/extra-names.json"),
    text("pytrace.txt" + new URL(import.meta.url).search),
  ]);
  const lib = URL.createObjectURL(zip(await c.json())),
    real = self.fetch,
    Request = XMLHttpRequest;
  self.fetch = (u, o) => (String(u.url || u).endsWith("pyodide.asm.wasm") ? Promise.resolve(w) : real(u, o)); // already downloaded above
  const py = await loadPyodide({
    indexURL: BASE + "pyodide/",
    stdLibURL: lib,
    env: { PYTHONHASHSEED: "0" }, // sets keep their order when a program is run again with more input
    lockFileContents: {
      info: {
        abi_version: "2026_0",
        arch: "wasm32",
        platform: "emscripten_5_0_3",
        python: "3.14.2",
        version: "314.0.8",
      },
      packages: {},
    },
    packageBaseUrl: BASE,
  });
  self.fetch = real;
  URL.revokeObjectURL(lib);
  py.FS.writeFile("/stepframe_trace.py", src);
  const mod = py.runPython(
    "import sys; sys.path.insert(0, '/')\nimport stepframe_trace\nsys.path.remove('/')\nstepframe_trace",
  );
  mod.install(names, () => {
    // runs inside an import statement, so it has to be synchronous
    const x = new Request();
    x.open("GET", BASE + "pylib/extra.json", false);
    x.send();
    if (x.status !== 200) throw new Error("The rest of the standard library did not download.");
    const z = new FileReaderSync().readAsArrayBuffer(zip(JSON.parse(x.responseText)));
    py.FS.writeFile("/lib/extra.zip", new Uint8Array(z));
    return "/lib/extra.zip";
  });
  run = mod.run;
  addNumpy = (bytes) => mod.add_numpy(bytes);
  lock();
  return py.version;
}

onmessage = async (e) => {
  const d = e.data;
  try {
    if (d.boot) return postMessage({ ready: await boot() });
    if (addNumpy && NUMPY.name.test(d.code)) {
      what = "numpy";
      got = {};
      total = NUMPY.size;
      progress();
      let file;
      try {
        file = await (await load(NUMPY.path)).arrayBuffer();
      } catch {
        postMessage({ compile: "numpy did not download. Check your connection, then press Run again." });
        return postMessage({ idle: true });
      }
      addNumpy(new Uint8Array(file));
      addNumpy = null;
      postMessage({ running: true });
    }
    run(d.code, d.stdin, d.steps, d.secs, (json) => postMessage({ json }), d.open, d.now / 1000, d.args || []);
    postMessage({ idle: true });
  } catch (x) {
    postMessage({
      compile:
        (d.boot ? "Python could not load: " : "Python stopped unexpectedly. ") +
        String(x?.message || x)
          .trim()
          .split("\n")
          .slice(-3)
          .join("\n"),
      dead: true,
    });
  }
};
