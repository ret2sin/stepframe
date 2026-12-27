"use strict";
/* Stepframe, the page. In order: helpers, editor (with the flow line), running, steps and messages, grids, C drawing, Python drawing,
   layout and arrows, wiring. The engines are cvm.js (C) and pyworker.js with pytrace.txt (Python). */

/* ---------- helpers ---------- */
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
  num = (n) => n.toLocaleString("en-US"),
  plural = (n, w) => `${num(n)} ${w}${n === 1 ? "" : "s"}`;
/* Browser storage is a convenience: it can be missing, full or blocked. */
const store = {
  get(k, d) {
    try {
      return localStorage.getItem("sf." + k) ?? d;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem("sf." + k, v);
    } catch {}
  },
};
const LIMIT = 20; // seconds a program may run
const STEPS = 5000, // steps recorded at first
  MOST = 50000; // and at most, when the reader asks for more
const VERSION = "1.5.0",
  REPO = "https://github.com/ret2sin/stepframe";

/* ---------- editor: a transparent text box on top of highlighted text ---------- */
const code = $("#code"),
  ed = $("#ed"),
  KW = {
    c: "auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef typeof union unsigned void volatile while bool true false NULL size_t ssize_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t uintptr_t intptr_t FILE",
    python:
      "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self",
  };
const WORDS = { c: new Set(KW.c.split(" ")), python: new Set(KW.python.split(" ")) };
const TOKEN = {
  // groups: comment, string, number, word
  c: /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|^[ \t]*#[^\n]*)|("(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|\b(\d[\w.]*)|([A-Za-z_]\w*)/gm,
  python:
    /(#[^\n]*)|([rbfutRBFUT]{0,2}(?:"""[\s\S]*?(?:"""|$)|'{3}[\s\S]*?(?:'{3}|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?))|\b(\d[\w.]*)|([A-Za-z_]\w*)/g,
};
let lang = "c",
  toks = [],
  starts = [0],
  LH = 20,
  marks = {},
  stops = { c: new Set(), python: new Set() };

/* The whole file is tokenised, but only the lines on screen are drawn, so very large files stay fast. */
function paint() {
  const s = code.value;
  toks = [];
  for (const m of s.matchAll(TOKEN[lang])) {
    const c = m[1] != null ? "c" : m[2] != null ? "s" : m[3] != null ? "n" : WORDS[lang].has(m[0]) ? "k" : "";
    if (c) toks.push([m.index, m.index + m[0].length, c]);
  }
  starts = [0];
  let longest = 0,
    from = 0;
  for (let i = s.indexOf("\n"); ; i = s.indexOf("\n", i + 1)) {
    const b = starts.at(-1),
      e = i < 0 ? s.length : i;
    if (e - b >= longest) {
      longest = e - b;
      from = b;
    }
    if (i < 0) break;
    starts.push(i + 1);
  }
  $("#wide").textContent = s.slice(from, from + longest);
  $("#wrap").style.minHeight = starts.length * LH + 12 + "px";
  $("#gut").style.width = `calc(${String(starts.length).length}ch + 48px)`;
  paintView();
  flow.settle();
}
function paintView() {
  const s = code.value,
    a = Math.max(0, Math.floor(ed.scrollTop / LH) - 15),
    z = Math.min(starts.length, a + Math.ceil(ed.clientHeight / LH) + 32),
    p0 = starts[a] ?? 0,
    p1 = z < starts.length ? starts[z] - 1 : s.length;
  let lo = 0,
    hi = toks.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (toks[m][1] <= p0) lo = m + 1;
    else hi = m;
  }
  let html = "",
    p = p0;
  for (let k = lo; k < toks.length && toks[k][0] < p1; k++) {
    const [b, e, c] = toks[k],
      B = Math.max(b, p0),
      E = Math.min(e, p1);
    html += esc(s.slice(p, B)) + `<span class="${c}">${esc(s.slice(B, E))}</span>`;
    p = E;
  }
  $("#hl").innerHTML = html + esc(s.slice(p, p1)) + "\n";
  $("#hl").style.top = (hlTop = a * LH) + "px";
  let nums = "";
  for (let i = a + 1; i <= z; i++)
    nums += `<button tabindex="-1" data-line="${i}" class="${lineClass(i)}" style="top:${lineY(i)}px" aria-label="Breakpoint, line ${i}" aria-pressed="${stops[lang].has(i)}">${i}</button>`;
  $("#nums").innerHTML = nums;
  painted = ed.scrollTop;
}
let painted = -1,
  hlTop = 0; // the scroll position that is drawn now, and where its text starts
const lineY = (l) => 6 + (l - 1) * LH,
  lineClass = (i) =>
    (marks.err === i ? "err" : marks.next === i ? "next" : marks.ran === i ? "ran" : "") +
    (stops[lang].has(i) ? " bp" : "");
/* m: {ran, next, err, past}, the lines to point at, and the ones that ran before them, newest first. Leave one out to hide it. */
function mark(m) {
  marks = m;
  for (const b of $("#nums").children) b.className = lineClass(+b.dataset.line);
  flow.aim(m.ran || 0, m.err || m.next || 0, !!m.err, m.past || []);
}

/* The marks on the line that just ran (the tail) and the line that runs next (the head). MARKS lists the ways to draw them.
   The two marks, and the editor's scrolling, are springs: a new step only moves their goals, so quick stepping bends the
   motion and never restarts it. The head's spring is stiffer than the tail's, so the head leads and the tail catches up. */
const MARKS = [
  ["flow", "Flow line", "One line from ran to next"],
  ["two", "Two arrows", "Like Python Tutor"],
  ["box", "Boxes", "Outlines around the code"],
  ["band", "Highlight", "Color only, no arrows"],
  ["trail", "Trail", "Recent lines fade out"],
  ["spot", "Spotlight", "Everything else dims"],
];
const flow = (() => {
  const calm = matchMedia("(prefers-reduced-motion: reduce)"),
    end = (w) => ({ w, y: 0, v: 0, l: 0, x: { w, y: 0, v: 0 }, n: { w, y: 0, v: 0 } }),
    tail = end(19),
    head = end(30), // y: height, x: left edge of the box, n: its width
    nudge = { w: 26, y: 0, v: 0 },
    view = { w: 22, y: 0, v: 0, on: false };
  const RAIL = 6,
    DOT = 17,
    TIP = 22;
  let raf = 0,
    last = 0,
    style = "flow",
    glide = true,
    past = [];
  const pen = document.createElement("canvas").getContext("2d"),
    ghosts = new Map();
  /* one step of a critically damped spring: the fastest move that never overshoots */
  function pull(s, goal, dt) {
    const d = s.y - goal,
      k = s.v + s.w * d,
      e = Math.exp(-s.w * dt);
    s.y = goal + (d + k * dt) * e;
    s.v = (s.v - s.w * k * dt) * e;
    if (Math.abs(s.y - goal) > 0.2 || Math.abs(s.v) > 4) return true;
    s.y = goal;
    s.v = 0;
    return false;
  }
  /* where a box around the code of one line starts, and how wide it is */
  function hug(l) {
    let t = "";
    for (const c of code.value.slice(starts[l - 1], starts[l] ? starts[l] - 1 : undefined))
      t += c === "\t" ? " ".repeat(4 - (t.length % 4)) : c;
    const f = getComputedStyle(code);
    pen.font = `${f.fontSize} ${f.fontFamily}`;
    return [4 + pen.measureText(t.match(/^ */)[0]).width, Math.max(16, pen.measureText(t.trim()).width) + 12];
  }
  /* Trail: the lines that ran earlier, each a little fainter than the one after it */
  function haunt() {
    const want = new Map(
      style === "trail" && (tail.l || head.l)
        ? [...new Set(past)].map((l, k) => [l, [0.8, 0.62, 0.46, 0.32, 0.2, 0.12][k]])
        : [],
    );
    for (const [l, pair] of ghosts)
      if (!want.has(l)) {
        ghosts.delete(l);
        for (const e of pair) {
          e.style.opacity = 0;
          setTimeout(() => e.remove(), 200);
        }
      }
    for (const [l, o] of want) {
      let pair = ghosts.get(l);
      if (!pair) {
        pair = ["#gut", "#wrap"].map((q) => {
          const e = el("i", "ghost");
          $(q).prepend(e);
          return e;
        });
        ghosts.set(l, pair);
      }
      for (const e of pair) {
        e.style.top = lineY(l) + "px";
        e.style.opacity = o;
      }
    }
  }
  function draw() {
    const mid = LH / 2,
      a = tail.y + mid,
      b = head.y + mid,
      dir = b < a ? -1 : 1,
      r = Math.min(6, Math.abs(b - a) / 2),
      x = nudge.y,
      one = head.l ? Math.max(0, 8 - Math.abs(b - a)) : 0; // one: how far the two ends have merged on one line
    for (const e of $$(".band.ran")) e.style.transform = `translateY(${tail.y}px)`;
    for (const e of $$(".band.next")) e.style.transform = `translateY(${head.y}px)`;
    $("#dot").setAttribute("cy", a);
    $("#dot").setAttribute("r", 3.5 * (1 - one / 8));
    $("#tip").setAttribute("transform", `translate(${TIP + x} ${b})`);
    $("#tip0").setAttribute("transform", `translate(${TIP} ${a}) scale(${1 - one / 8})`);
    const stub = head.l ? `M${RAIL} ${b}H${TIP - 7 + x}` : "";
    $("#rail").setAttribute(
      "d",
      style === "two"
        ? (tail.l && one < 8 ? `M${RAIL} ${a}H${TIP - 7}` : "") + stub
        : style !== "trail" && tail.l && head.l
          ? `M${DOT} ${a}H${RAIL + r}Q${RAIL} ${a} ${RAIL} ${a + dir * r}V${b - dir * r}Q${RAIL} ${b} ${RAIL + r} ${b}H${TIP - 7 + x}`
          : stub,
    );
    if (style === "box")
      for (const [q, s] of [
        [".box.ran", tail],
        [".box.next", head],
      ]) {
        const e = $(q).style;
        e.transform = `translate(${s.x.y + (s === head ? x : 0)}px,${s.y}px)`;
        e.width = s.n.y + "px";
      }
    if (style === "spot") {
      const h = $("#hl").style;
      h.setProperty("--a", (tail.l ? tail.y - hlTop : -99) + "px");
      h.setProperty("--b", (head.l ? head.y - hlTop : -99) + "px");
    }
    const g = $("#fade");
    g.setAttribute("y1", tail.l ? a - dir * one : b - 2);
    g.setAttribute("y2", tail.l ? b - dir * one : b - 1);
  }
  function frame(now) {
    const dt = Math.min(0.034, Math.max(0.001, (now - last) / 1000));
    last = now;
    let busy = false;
    for (const s of [tail, head])
      if (s.l) {
        busy = pull(s, lineY(s.l), dt) || busy;
        if (style === "box") {
          busy = pull(s.x, s.goal[0], dt) || busy;
          busy = pull(s.n, s.goal[1], dt) || busy;
        }
      }
    busy = pull(nudge, 0, dt) || busy;
    if (view.on) {
      view.on = pull(view, view.goal, dt);
      busy ||= view.on;
      ed.scrollTop = view.y;
      if (ed.scrollTop !== painted) paintView();
    }
    draw();
    raf = busy ? requestAnimationFrame(frame) : 0;
  }
  function start() {
    if (!glide || calm.matches || document.hidden) return settle();
    if (!raf) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }
  function settle() {
    cancelAnimationFrame(raf);
    raf = 0;
    for (const s of [tail, head]) {
      if (s.l) {
        s.y = lineY(s.l);
        size(s, true);
      }
      s.v = 0;
    }
    haunt();
    nudge.y = nudge.v = 0;
    if (view.on) {
      view.on = false;
      ed.scrollTop = view.goal;
      if (ed.scrollTop !== painted) paintView();
    }
    draw();
  }
  function size(s, now) {
    if (style !== "box") return;
    s.goal = hug(s.l);
    if (now) {
      s.x.y = s.goal[0];
      s.n.y = s.goal[1];
      s.x.v = s.n.v = 0;
    }
  }
  /* a long trip starts one screen away from its goal, so it takes no longer than a short one */
  function near(s, goal) {
    const far = Math.max(200, ed.clientHeight);
    if (Math.abs(s.y - goal) > far) {
      s.y = goal + Math.sign(s.y - goal) * far;
      s.v = 0;
    }
  }
  function aim(from, to, bad, before) {
    const newTail = !tail.l,
      newHead = !head.l;
    past = before;
    if (from) {
      if (!tail.l) {
        tail.y = head.l ? head.y : lineY(from);
        tail.v = 0;
      }
      near(tail, lineY(from));
    }
    if (to) {
      if (!head.l) {
        head.y = lineY(to);
        head.v = 0;
      } else if (head.l === to) nudge.v = 230;
      near(head, lineY(to));
    }
    tail.l = from;
    head.l = to;
    if (from) size(tail, newTail && newHead);
    if (to) size(head, newHead);
    if (from && newTail && !newHead) {
      tail.x.y = head.x.y;
      tail.n.y = head.n.y;
    }
    haunt();
    const c = document.querySelector("#edin").classList;
    c.toggle("has-ran", !!from);
    c.toggle("has-next", !!to);
    c.toggle("bad", bad);
    start();
  }
  function reveal(line) {
    const y = lineY(line),
      top = view.on ? view.goal : ed.scrollTop,
      h = ed.clientHeight;
    if (y >= top + LH && y <= top + h - 2.5 * LH) return;
    if (!view.on) {
      view.y = ed.scrollTop;
      view.v = 0;
    }
    view.goal = clamp(Math.round(y - h / 2), 0, Math.max(0, ed.scrollHeight - h));
    view.on = true;
    near(view, view.goal);
    start();
  }
  /* Changes the style or the motion, then plays the last step again to show it. */
  function set(name, move) {
    style = name;
    glide = move;
    $("#edin").dataset.mark = name;
    settle();
    if (!T || !head.l) return;
    const was = [T.steps[at - 2]?.l, T.steps[at - 1]?.l];
    [tail, head].forEach((s, i) => {
      if (s.l && was[i]) {
        const l = s.l;
        s.l = was[i];
        s.y = lineY(s.l);
        size(s, true);
        s.l = l;
        size(s);
        near(s, lineY(l));
      }
    });
    if (was[1] === head.l) nudge.v = 230;
    start();
  }
  /* the reader's own scrolling always wins */
  for (const t of ["wheel", "touchstart", "pointerdown", "keydown"])
    ed.addEventListener(
      t,
      () => {
        view.on = false;
      },
      { passive: true },
    );
  return { aim, settle, reveal, set, calm };
})();
const reveal = flow.reveal;
function toggleStop(line) {
  const b = stops[lang];
  b.has(line) ? b.delete(line) : b.add(line);
  store.set("stops." + lang, [...b].join());
  paintView();
  controls();
}

let queued = 0;
function edited() {
  /* keep breakpoints on their lines when lines are added or removed above them */
  let n = 1;
  for (let i = code.value.indexOf("\n"); i >= 0; i = code.value.indexOf("\n", i + 1)) n++;
  const d = n - starts.length;
  if (d && stops[lang].size) {
    const at = code.value.slice(0, code.selectionStart).split("\n").length;
    stops[lang] = new Set(
      [...stops[lang]]
        .filter((l) => d > 0 || l <= at || l > at - d)
        .map((l) => (l > (d > 0 ? at - d : at) ? l + d : l)),
    );
  }
  if (T) $("#stage").classList.add("old");
  $(".ask")?.remove(); // the question belongs to the code as it was
  pause();
  mark({});
  queued ||= requestAnimationFrame(() => {
    queued = 0;
    paint();
    store.set("code." + lang, code.value);
    store.set("stops." + lang, [...stops[lang]].join());
  });
}
code.addEventListener("input", edited);
const insert = (text) => (text ? document.execCommand("insertText", false, text) : document.execCommand("delete")); // keeps undo working
code.addEventListener("keydown", (e) => {
  if (e.key === "F9") {
    e.preventDefault();
    return toggleStop(code.value.slice(0, code.selectionStart).split("\n").length);
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const a = code.selectionStart,
    b = code.selectionEnd,
    s = code.value,
    ls = s.lastIndexOf("\n", a - 1) + 1;
  if (e.key === "Tab") {
    e.preventDefault();
    if (a === b && !e.shiftKey) return insert(" ".repeat(4 - ((a - ls) % 4)));
    const block = s.slice(ls, b),
      r = e.shiftKey ? block.replace(/^( {1,4}|\t)/gm, "") : block.replace(/^(?=.)/gm, "    ");
    if (r === block) return;
    code.setSelectionRange(ls, b);
    insert(r);
    a === b
      ? code.setSelectionRange(Math.max(ls, a + r.length - block.length), Math.max(ls, a + r.length - block.length))
      : code.setSelectionRange(ls, ls + r.length);
  } else if (e.key === "Escape") code.blur();
  else if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    const l = s.slice(ls, a);
    insert("\n" + l.match(/^[ \t]*/)[0] + (/[{:([]\s*$/.test(l) ? "    " : ""));
  } else if (e.key === "}" && a === b && /^ {4,}$/.test(s.slice(ls, a))) {
    e.preventDefault();
    code.setSelectionRange(a - 4, a);
    insert("}");
  }
});

/* ---------- running: each engine lives in a worker, so the page never freezes and a run can always be stopped ---------- */
let T = null,
  at = 0,
  job = null,
  py = null; // the recording, the current step, the run in progress, the Python worker

function ask(worker, msg, secs) {
  return new Promise((done) => {
    const end = (r) => {
        clearTimeout(timer);
        done(r);
      },
      timer = setTimeout(() => end({ late: true }), secs * 1000);
    if (job) job.cancel = () => end({ stopped: true });
    worker.onerror = (e) => {
      e.preventDefault?.();
      end({
        compile: e.message
          ? `Stepframe stopped unexpectedly (${e.message}). Press Run to try again.`
          : "Part of Stepframe did not download. Check your connection, then press Run again.",
        dead: true,
        missing: !e.message,
      });
    };
    worker.onmessageerror = () => {
      cap = Math.max(10, Math.round(cap / 2));
      end({
        compile: `The recording is too large for this browser. Press Run to try again with ${plural(cap, "step")}.`,
      });
    };
    worker.onmessage = (e) => {
      const d = e.data;
      if (d.idle) worker.idle = true;
      else if (d.tick != null) {
        worker.tick = d.tick;
        loading();
      } else end(d);
    };
    worker.postMessage(msg);
  });
}
const LATE = { compile: `Stopped after ${LIMIT} seconds. One line kept running and never finished.` };
/* index.html asks for this file with a stamp made from its contents (see tests/stamp.js). The engines are asked for with the same
   stamp, so after an update a browser never mixes new files with old ones it had kept. */
const STAMP = new URL(document.currentScript.src).search;
/* The C engine is downloaded once and kept, so later runs need no connection. Its worker is reused until a run has to be cut off. */
let cv = null,
  cvSource = null;
async function engineC() {
  if (cv) return cv;
  cvSource ||= fetch("cvm.js" + STAMP)
    .then((r) => {
      if (!r.ok) throw 0;
      return r.blob();
    })
    .then((b) => URL.createObjectURL(new Blob([b], { type: "text/javascript" })));
  try {
    return (cv = new Worker(await cvSource));
  } catch {
    cvSource = null;
    return (cv = new Worker("cvm.js" + STAMP));
  }
}
async function runC(msg, again) {
  const w = await engineC(),
    r = await ask(w, msg, LIMIT + 10);
  if (r.late || r.dead || r.stopped) {
    w.terminate();
    cv = null;
  }
  if (r.missing && !again) {
    cvSource = null;
    await new Promise((k) => setTimeout(k, 400));
    return runC(msg, true);
  }
  return r.late ? LATE : r;
}

/* Python takes a moment to load, so it starts as soon as the Python tab opens and is reused between runs. */
function bootPython() {
  if (!py) {
    py = new Worker("pyworker.js" + STAMP, { type: "module" });
    py.ready = ask(py, { boot: 1 }, 240);
  }
  return py;
}
function dropPython() {
  py?.terminate();
  py = null;
}
async function runPython(msg, again) {
  if (py && py.idle === false) dropPython(); // the last program is still running somewhere
  const w = bootPython();
  let stop;
  const stopped = new Promise((r) => (stop = r));
  job.cancel = () => stop({ stopped: true });
  loading();
  const boot = await Promise.race([w.ready, stopped]);
  if (boot.stopped) return boot;
  if (boot.missing && !again) {
    dropPython();
    await new Promise((k) => setTimeout(k, 400));
    return runPython(msg, true);
  }
  if (!boot.ready) {
    dropPython();
    return boot.late ? { compile: "Python took too long to load. Check your connection, then press Run again." } : boot;
  }
  w.loaded = true;
  tell(["p", "soft", "Running…"]);
  w.idle = false;
  const turn = (w.turn = (w.turn || 0) + 1),
    r = await ask(w, msg, LIMIT + 5);
  if (r.late || r.dead || r.stopped) {
    dropPython();
    bootPython();
  } else
    setTimeout(() => {
      if (py === w && w.turn === turn && !w.idle) {
        dropPython();
        bootPython();
      }
    }, 1500); // still busy after its recording arrived: it caught the stop signal
  return r.late ? LATE : r.json ? JSON.parse(r.json) : r;
}
function loading() {
  if (job && lang === "python" && py && !py.loaded) {
    const p = el("progress");
    p.max = 100;
    p.value = py.tick || 0;
    p.setAttribute("aria-label", "Loading Python");
    tell(["p", "", "Loading Python. The first visit downloads about 15 MB; later visits are faster."], p);
  }
}

/* next runs after this one ends, when a new run was asked for while it was still going */
let next = null;
/* A program that asks for input stops there. The answer is added to the ones before it, and the program runs again from the
   start with all of them. The clock and the random numbers stay the same, so it comes back to the same place. */
let typed = [], // the lines typed so far
  ended = false, // no more input will come
  earlier = [], // what was typed last time, offered again
  began = 0, // the time of day the program sees
  cap = STEPS; // how many steps to record
const cut = () => !!T && T.end.k === "limit" && T.steps.length >= T.cap; // stopped only because of `cap`
const waiting = () => !!T && T.end.k === "input" && at === T.steps.length - 1;

const lines = (text) => (text ? text.replace(/\n$/, "").split("\n") : []);
/* given: {typed, ended}, input to start with. again: the same run with more input, which then shows step `to`. */
async function run(quietly, { given, again, to = 0 } = {}) {
  quietly = quietly === true;
  next = null;
  if (job) return job.cancel?.();
  if (!quietly) hello = "";
  if (!again) {
    earlier = [...typed, ...earlier.slice(typed.length)];
    typed = given?.typed || [];
    ended = !!given?.ended;
    began = Date.now();
    began -= began % 1000;
  }
  job = {};
  const b = $("#run"),
    for_ = lang,
    busy = () => {
      stale();
      b.textContent = "Stop";
      b.classList.add("busy");
      tell(["p", "soft", "Running…"]);
    };
  const soon = again ? setTimeout(busy, 300) : busy(); // a quick answer should not make the page flicker
  const msg = {
    code: code.value,
    stdin: typed.map((l) => l + "\n").join(""),
    open: !ended,
    now: began,
    steps: cap,
    secs: LIMIT,
  };
  let r;
  try {
    r = await (for_ === "c" ? runC(msg) : runPython(msg));
  } catch (e) {
    r = { compile: `Stepframe could not run this (${e.message || e}).` };
  }
  clearTimeout(soon);
  job = null;
  b.textContent = "Run";
  b.classList.remove("busy");
  if (r.stopped || lang !== for_) {
    if (r.stopped && lang === for_) tell(["p", "soft", "Stopped. Press Run to start again."]);
    return next?.();
  }
  if (r.compile != null || !r.steps?.length) {
    clear();
    const p = el("pre", "", r.compile ?? r.end?.m ?? "Nothing ran.");
    $("#msg").replaceChildren(p, ...(/hit a bug|bug in Stepframe|unexpectedly/.test(p.textContent) ? [bugNote()] : []));
    if (r.line) {
      mark({ err: r.line });
      reveal(r.line);
    }
    return controls();
  }
  T = r;
  T.cap = msg.steps;
  T.outb = typeof T.out === "string" ? Uint8Array.from(atob(T.out), (c) => c.charCodeAt(0)) : T.out;
  /* the step whose next line asks for input: an extra step after it may only show the question */
  T.ask = T.end.k === "input" ? T.steps.length - (T.steps.at(-1).e === "input" ? 2 : 1) : -1;
  seen.clear();
  $("#stage").classList.remove("old");
  if (T.lang === "c") prepareC();
  go(to);
  if (again) return;
  if (document.activeElement === code && matchMedia("(pointer:fine)").matches) code.blur();
  if (!quietly && matchMedia("(max-width:860px)").matches)
    $(".key").scrollIntoView({
      block: "start",
      behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth",
    });
}
/* Runs the same program again with room for more steps, and stays at the step where the recording had stopped. */
async function longer(to) {
  if (job || !cut()) return;
  cap = to;
  await run(true, { again: true, to: at });
  $("#go-next").focus({ preventScroll: true });
}
/* text: what was typed, one or more lines. Without text, the input ends here. */
async function answer(text) {
  if (job || !T || T.ask < 0) return;
  const from = T.ask,
    on = resume;
  if (text == null) ended = true;
  else typed.push(...text.replace(/\r\n?/g, "\n").split("\n"));
  store.set("stdin", typed.join("\n"));
  await run(true, { again: true, to: from + 1 });
  if (on && !waiting()) play();
  else if (!waiting()) $("#go-next").focus({ preventScroll: true });
}
function stale() {
  pause();
  if (T) $("#stage").classList.add("old");
  mark({});
}
function clear(text) {
  pause();
  T = null;
  at = 0;
  $("#stage").classList.remove("old");
  $("#stage").replaceChildren(...(text ? [el("p", "empty", text)] : []));
  $("#out").textContent = "";
  $("#msg").replaceChildren();
  $("#now").textContent = "";
  $("#peek").hidden = true;
  earlier = [...typed, ...earlier.slice(typed.length)];
  typed = [];
  ended = false;
  mark({});
  controls();
}

/* ---------- steps and messages ---------- */
/* Fills the message area. Each part is [tag, class, text] or an element. */
function tell(...parts) {
  $("#msg").replaceChildren(...parts.filter(Boolean).map((p) => (Array.isArray(p) ? el(...p) : p)));
}
const isStop = (i) => {
  const s = T.steps[i];
  return (
    stops[lang].has(s.l) && !/return|yield|exit|crash|exception/.test(s.e) && !(T.lang === "c" && s.f.at(-1).r != null)
  );
};
function findStop(dir) {
  for (let i = at + dir; i >= 0 && i < T.steps.length; i += dir) if (isStop(i)) return i;
  return -1;
}
function controls() {
  const n = T ? T.steps.length : 0,
    more = !!T && T.end.k === "input",
    part = !!T && T.end.k === "limit",
    sl = $("#sl");
  $("#pos").textContent = n ? `Step ${num(at + 1)} of ${num(n)}${more || part ? "+" : ""}` : "";
  $("#pos").title = more
    ? "There is more to come: the program will stop and ask for input."
    : part
      ? "The program had not finished when the run was stopped."
      : "";
  sl.max = Math.max(0, n - 1);
  sl.value = at;
  sl.disabled = !n;
  $("#play").disabled = n < 2;
  if (n) sl.setAttribute("aria-valuetext", `Step ${at + 1} of ${n}, line ${T.steps[at].l}`);
  for (const b of $$("[data-go]")) {
    const k = b.dataset.go,
      bp = /bp/.test(k);
    b.hidden = bp && !stops[lang].size;
    b.disabled =
      !n ||
      (bp
        ? findStop(k === "nbp" ? 1 : -1) < 0
        : /first|prev/.test(k)
          ? at === 0
          : at === n - 1 && !(more && k === "next"));
  }
}
function go(i, played) {
  if (!T) return;
  if (!played) {
    pause();
    resume = false;
  }
  at = clamp(i, 0, T.steps.length - 1);
  render();
  if (waiting()) askNow();
}
/* Play moves on by itself until the end or a breakpoint. Any other move, a run or an edit pauses it. */
let playing = 0,
  resume = false; // Play reached a question, and goes on after the answer
function pause() {
  if (!playing) return;
  clearTimeout(playing);
  playing = 0;
  $("#play").textContent = "Play";
  say();
}
function play() {
  if (playing || !T) return pause();
  if (waiting()) {
    resume = true;
    return askNow();
  }
  if (at === T.steps.length - 1) go(0);
  $("#play").textContent = "Pause";
  const beat = () => {
    const t = performance.now();
    go(at + 1, true);
    if (at === T.steps.length - 1 || isStop(at)) {
      pause();
      resume = waiting();
      return;
    }
    playing = setTimeout(beat, Math.max(4, 1000 / $("#speed").value - (performance.now() - t)));
  };
  playing = setTimeout(beat, Math.min(400, 1000 / $("#speed").value));
}
function move(k) {
  if (!T) return;
  if (k === "next" && waiting()) return askNow();
  if (/bp/.test(k)) {
    const i = findStop(k === "nbp" ? 1 : -1);
    if (i >= 0) go(i);
  } else go(k === "first" ? 0 : k === "last" ? Infinity : at + (k === "next" ? 1 : -1));
}

const CUT = 50000; // bytes of output drawn
/* What the program printed up to this step, with what was typed put in where a terminal would show it. */
function output(s, p) {
  const o = $("#out"),
    dec = new TextDecoder(),
    from = Math.max(0, s.o - CUT),
    fresh = p ? p.o : 0, // printed by the last step
    parts = from ? ["… earlier output is not shown\n"] : [];
  let done = from;
  const print = (to) => {
    const a = Math.min(Math.max(done, fresh), to);
    if (a > done) parts.push(dec.decode(T.outb.subarray(done, a)));
    if (to > a) parts.push(el("span", "chg", dec.decode(T.outb.subarray(a, to))));
    done = Math.max(done, to);
  };
  for (const [step, printed, line] of T.echo) {
    if ((step > at && !waiting()) || printed > s.o) break;
    if (printed < from) continue;
    print(printed);
    parts.push(el("span", "typed", (typed[line] ?? "") + "\n"));
  }
  print(s.o);
  if (s.o > T.outb.length) parts.push("\n… output after 1 MB is not shown");
  o.replaceChildren(...parts);
  o.scrollTop = o.scrollHeight;
}
/* The prompt that appears where the program stops for input */
function question(s) {
  const f = el("form", "ask"),
    q = $("#out").textContent.split("\n").at(-1).slice(-120),
    line = typed.length,
    box = el("textarea"),
    row = el("div"),
    none = el("button", "link", "No more input"),
    label = el("label", "", `Line ${s.l} is waiting for input`);
  label.htmlFor = box.id = "answer";
  box.rows = 1;
  box.spellcheck = false;
  box.autocomplete = "off";
  box.setAttribute("autocapitalize", "off");
  box.value = earlier[line] ?? "";
  box.placeholder = "Type here, then press Enter";
  none.type = "button";
  none.title = "Tells the program that its input ends here, like Ctrl+D in a terminal";
  none.onclick = () => answer(null);
  f.onsubmit = (e) => {
    e.preventDefault();
    earlier = [...typed, box.value, ...earlier.slice(line + 1)];
    answer(box.value);
  };
  box.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      f.requestSubmit();
    } else if (e.key === "Escape") box.blur();
    else if (e.key === "ArrowLeft" && !box.value) {
      e.preventDefault();
      move("prev");
      $("#go-next").focus({ preventScroll: true });
    }
  };
  box.oninput = () => {
    box.rows = clamp(box.value.split("\n").length, 1, 6);
  };
  if (q.trim()) row.append(el("span", "q", q));
  row.append(box, el("button", "", "Enter"));
  f.append(label, row, none);
  return f;
}
function askNow() {
  const box = $("#answer");
  if (!box) return;
  box.focus({ preventScroll: true });
  box.select();
  const r = box.closest("form").getBoundingClientRect();
  if (r.top < 0 || r.bottom > innerHeight - 150)
    box.closest("form").scrollIntoView({ block: "center", behavior: flow.calm.matches ? "auto" : "smooth" });
}
/* The program has more steps than were recorded: offers to record more. */
function further(text) {
  const p = el("p", "further", text + " "),
    to = T.cap < STEPS ? STEPS : T.cap < 20000 ? T.cap * 2 : MOST;
  if (T.cap >= MOST)
    p.append(
      "That is the most Stepframe records. If the program should have ended by now, look for a loop that never stops.",
    );
  else {
    const b = el("button", "", `Keep going to ${num(to)} steps`);
    b.onclick = () => longer(to);
    p.append(b);
  }
  return p;
}
function messages(s, last) {
  const parts = [...greeting(), ...(s.n || []).map((m) => ["p", "note", m])],
    E = T.end;
  if (last && E.k === "input") parts.push(question(s));
  else if (last) {
    parts.push(cut() ? further(E.m) : ["p", /crash|error/.test(E.k) ? "bad" : "", E.m]);
    if (/bug in Stepframe/.test(E.m)) parts.push(bugNote());
    if (E.hint) parts.push(["p", "", E.hint]);
    else if (E.starved && E.k === "limit")
      parts.push(["p", "", "The program kept asking for input after it had ended."]);
    if (E.leak?.[0])
      parts.push(["p", "soft", `${plural(E.leak[0], "heap block")} (${plural(E.leak[1], "byte")}) never freed.`]);
  } else if (s.e === "exception") parts.push(["p", "bad", "Raised " + s.m]);
  if (last && T.lang === "c" && E.k !== "input") {
    const at = [];
    T.steps.forEach((x, i) => {
      if (x.n) at.push(i);
    });
    if (at.length && !(at.length === 1 && s.n)) {
      const p = el("p", "bad", "Memory mistakes at ");
      at.slice(0, 12).forEach((i, k) => {
        const b = el("button", "link", `step ${num(i + 1)}`);
        b.onclick = () => go(i);
        p.append(k ? ", " : "", b);
      });
      if (at.length > 12) p.append(` and ${at.length - 12} more`);
      parts.push(p);
    }
  }
  if (T.warn && (at === 0 || last)) {
    const d = el("details");
    d.append(el("summary", "", "Compiler warnings"), el("pre", "", T.warn.trim()));
    parts.push(d);
  }
  tell(...parts);
}
/* A few words for someone who has just arrived. They stay until the reader hides them or runs something. */
let hello = "";
function greeting() {
  if (!hello) return [];
  const p = el("p", "hello"),
    b = el("button", "link", "Hide");
  b.onclick = () => {
    hello = "";
    p.remove();
  };
  if (hello !== "link") p.append(el("b", "", "See what every line of C or Python does to memory."), " ");
  p.append(
    hello === "fresh"
      ? "This example has already run. Press Play or Next to watch it, or put in your own code and press Run. "
      : "This program came from a share link. Press Play or Next to watch it, or change it and press Run. ",
    b,
  );
  return [p];
}
/* An issue form with the questions filled in. It never holds the reader's code: they choose what to paste. */
function bugLink(text) {
  const a = el("a", "", text),
    q = `**The code** (paste it, or a share link)\n\n**What you expected**\n\n**What Stepframe did**\n\n---\nStepframe ${VERSION}, ${lang === "c" ? "C" : "Python"}, ${navigator.userAgent}`;
  a.href = `${REPO}/issues/new?title=&body=${encodeURIComponent(q)}`;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}
function bugNote() {
  const p = el("p", "soft", "Your program is not at fault here. ");
  p.append(bugLink("Report this bug"));
  return p;
}
let changes = [],
  sayer = 0;
function render() {
  const s = T.steps[at],
    p = T.steps[at - 1],
    last = at === T.steps.length - 1,
    done = s.e === "exit";
  controls();
  if (!$("#stage").classList.contains("old")) {
    const past = T.steps
      .slice(Math.max(0, at - 7), Math.max(0, at - 1))
      .reverse()
      .map((x) => x.l);
    mark(
      s.e === "input"
        ? { ran: T.steps[at - 2]?.l, next: s.l, past }
        : s.e === "crash"
          ? { ran: (p?.l === s.l ? T.steps[at - 2] : p)?.l, err: s.l, past }
          : { ran: done ? s.l : p?.l, next: done ? 0 : s.l, past },
    );
    reveal(s.l);
  }
  output(s, p);
  messages(s, last);
  $("#peek").hidden = true;
  const src = code.value.slice(starts[s.l - 1], starts[s.l] ? starts[s.l] - 1 : undefined).trim();
  $("#now").textContent = `${s.l}: ${src}`;
  changes = [];
  draw();
  clearTimeout(sayer);
  if (!playing) say();
}
/* Tells screen readers about the step, once stepping has settled. */
function say() {
  if (!T) return;
  const s = T.steps[at],
    done = s.e === "exit",
    src = $("#now").textContent.replace(/^\d+: /, "");
  clearTimeout(sayer);
  sayer = setTimeout(() => {
    $("#say").textContent =
      `Step ${at + 1}. ${done ? "Finished at" : waiting() ? "Waiting for input at" : "Next is"} line ${s.l}: ${src}. ${changes.length ? "Changed: " + changes.slice(0, 4).join(", ") : "Nothing changed"}.`;
  }, 350);
}

/* ---------- grids: wrap to the width available, scroll inside themselves, and draw only the visible cells ---------- */
const RH = 22,
  seen = new Map();
let CH = 7.8,
  grids = [],
  sources = [],
  targets = [],
  mode = "values";
const wide = (chars) => Math.ceil(chars * CH) + 9,
  MAXW = () => (mode === "bytes" ? 24 : 16);
/* A cell value is {s: text, full, to: what it points at, ts: size of that, un: never set, p: pointer, chg: changed, info}. */
const describe = (name, v) => `${name} = ${v.full ?? v.s}${v.info ? "\n" + v.info : ""}`;
/* o: key, name, get, avail, first (index to scroll to), note, and either n + max (a list) or rows + cols + widths (a table) with heads or label */
function grid(o) {
  const st = seen.get(o.key) || {};
  seen.set(o.key, st);
  const table = !!o.rows;
  let rows, cols, cw;
  if (table) {
    rows = o.rows;
    cols = o.cols;
    cw = o.widths.map((w) => wide(clamp(w, 2, 40)));
  } else {
    const w = wide(clamp(Math.max(o.max, String(Math.min(o.n - 1, 99)).length), 2, MAXW())),
      gw = wide(String(o.n).length) + 3;
    cols = o.n;
    if (o.n * w > o.avail - 4) {
      cols = Math.max(1, Math.floor((o.avail - gw - 14) / w));
      cols =
        (o.bytes ? [64, 32, 16, 8, 4, 2] : [50, 40, 30, 20, 16, 10, 8, 6, 5, 4, 3, 2]).find((q) => cols >= q) || cols;
    }
    rows = Math.ceil(o.n / cols);
    cw = Array(cols).fill(w);
  }
  const x = [0];
  for (const w of cw) x.push(x.at(-1) + w);
  const total = x.at(-1),
    gutter = table || rows > 1,
    gw = gutter ? wide(String(table ? rows - 1 : o.n).length) + 3 : 0,
    room = st.tall ? 28 : 8,
    vis = Math.min(rows, room),
    sb = rows > room ? 12 : 0;
  const over = total + gw + sb + 3 > o.avail,
    bw = over ? Math.max(60, o.avail - gw - 3) : total + sb,
    bh = vis * RH + (over ? 12 : 0);
  const box = el("div"),
    g = el("div", "g"),
    hd = el("div", "hd"),
    gu = el("div", "gu"),
    bd = el("div", "bd"),
    space = el("div"),
    hi = el("div"),
    gi = el("div"),
    bi = el("div");
  g.style.gridTemplateColumns = (gutter ? gw + "px " : "") + bw + "px";
  gu.style.height = vis * RH + "px";
  bd.style.height = bh + "px";
  bd.style.overflowX = over ? "scroll" : "hidden";
  bd.style.overflowY = sb ? "scroll" : "hidden";
  space.style.cssText = `width:${total}px;height:${rows * RH}px`;
  for (const e of [hi, gi, bi]) e.style.cssText = "position:absolute;left:0;top:0;width:100%";
  bi.style.width = "0";
  if (sb || over) {
    bd.tabIndex = 0;
    bd.setAttribute("role", "group");
    bd.setAttribute("aria-label", `${o.name}, ${table ? `${rows} rows` : `${o.n} elements`}`);
  }
  hd.append(hi);
  gu.append(gi);
  bd.append(space, bi);
  if (gutter) g.append(el("div", "co"));
  g.append(hd);
  if (gutter) g.append(gu);
  g.append(bd);
  const label = (i) => {
    const r = Math.floor(i / cols),
      c = i % cols;
    return table
      ? o.label
        ? o.label(r, c)
        : o.heads
          ? `${o.name}[${r}].${o.heads[c]}`
          : `${o.name}[${r}][${c}]`
      : `${o.name}[${i}]`;
  };
  const G = {
    bd,
    ptrs: [],
    paint() {
      const t = (st.t = bd.scrollTop),
        l = (st.l = bd.scrollLeft),
        r0 = Math.floor(t / RH),
        r1 = Math.min(rows, Math.ceil((t + bh) / RH));
      let c0 = 0;
      while (c0 < cols - 1 && x[c0 + 1] <= l) c0++;
      let c1 = c0;
      while (c1 < cols && x[c1] < l + bw) c1++;
      hi.replaceChildren();
      gi.replaceChildren();
      bi.replaceChildren();
      G.ptrs = [];
      hi.style.transform = `translateX(${-l}px)`;
      gi.style.transform = `translateY(${-t}px)`;
      for (let c = c0; c < c1; c++) {
        const d = el("div", "", o.heads ? o.heads[c] : c);
        d.style.cssText = `left:${x[c]}px;width:${cw[c]}px`;
        if (o.heads) d.title = o.heads[c];
        hi.append(d);
      }
      for (let r = r0; r < r1; r++) {
        if (gutter) {
          const d = el("div", "", table ? r : r * cols);
          d.style.top = r * RH + "px";
          gi.append(d);
        }
        for (let c = c0; c < c1; c++) {
          const i = r * cols + c;
          if (!table && i >= o.n) break;
          const v = o.get(i, r, c);
          if (!v) continue;
          const d = el(
            "div",
            "cell" +
              (v.un ? " un" : "") +
              (v.chg ? " chg" : "") +
              (v.p && !v.to ? " p" : "") +
              (o.left ? " l" : "") +
              (st.find === i ? " find" : ""),
          );
          d.style.cssText = `left:${x[c]}px;top:${r * RH}px;width:${cw[c]}px`;
          if (v.to) {
            d.append(el("span", "dot"));
            G.ptrs.push({ el: d.firstChild, to: v.to, ts: v.ts, ag: v.ag });
          } else d.textContent = v.s;
          d.title = describe(label(i), v);
          bi.append(d);
        }
      }
    },
    show(i, force) {
      const r = Math.floor(i / cols),
        c = i % cols,
        y = r * RH;
      if (force || y < bd.scrollTop || y + RH > bd.scrollTop + vis * RH)
        bd.scrollTop = Math.max(0, y - Math.floor(vis / 2) * RH);
      if (x[c] < bd.scrollLeft || x[c + 1] > bd.scrollLeft + bd.clientWidth) bd.scrollLeft = Math.max(0, x[c] - bw / 2);
    },
    /* where element i is on screen, held to the edge of the box when it is scrolled out of sight */
    rect(i) {
      const b = bd.getBoundingClientRect(),
        r = Math.floor(i / cols),
        c = i % cols,
        y = b.top + r * RH - bd.scrollTop;
      return {
        left:
          !c && !bd.scrollLeft ? g.getBoundingClientRect().left : clamp(b.left + x[c] - bd.scrollLeft, b.left, b.right),
        right: clamp(b.left + x[c + 1] - bd.scrollLeft, b.left, b.right),
        top: clamp(y, b.top, b.bottom),
        bottom: clamp(y + RH, b.top, b.bottom),
      };
    },
    /* the whole row that holds element i */
    row(i) {
      const e = G.rect(i),
        q = g.getBoundingClientRect();
      return { ...e, left: q.left, right: q.right };
    },
    start() {
      bd.scrollTop = st.t || 0;
      bd.scrollLeft = st.l || 0;
      if (o.first >= 0) G.show(o.first);
      G.paint();
    },
  };
  bd.addEventListener("scroll", () => {
    G.paint();
    arrows();
  });
  if (o.first >= 0) {
    const v = o.get(o.first, Math.floor(o.first / cols), o.first % cols);
    if (v) changes.push(`${label(o.first)} is ${v.s}`);
  }
  if (rows > 8 || over) {
    const t = el("div", "tools"),
      b = el("button", "", st.tall ? "Shorter" : "Taller"),
      n = el("input");
    if (rows > 8) {
      b.onclick = () => {
        st.tall = !st.tall;
        draw();
      };
      t.append(b);
    }
    n.type = "text";
    n.inputMode = "numeric";
    n.placeholder = table && !o.heads ? "row, column" : "Go to index";
    n.setAttribute("aria-label", `${n.placeholder} in ${o.name}`);
    n.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key !== "Enter") return;
      const q = n.value.split(/[ ,]+/).filter(Boolean).map(Number),
        i = table ? q[0] * cols + (q[1] || 0) : q[0];
      if (!q.length || !(i >= 0 && i < (table ? rows * cols : o.n)) || q[1] >= cols) return n.select();
      st.find = i;
      G.show(i, true);
      G.paint();
      arrows();
    };
    t.append(n, o.note || "");
    box.append(t);
  } else if (o.note) box.append(el("div", "tools", o.note));
  box.append(g);
  grids.push(G);
  return [box, G];
}

/* ---------- C: memory arrives as raw bytes, and types say how to read them ---------- */
let M = null,
  now = null,
  before = null; // element types of heap blocks; addresses that exist now; memory at the previous step
/* A list is an array of 64-entry index tables. Each chunk holds up to 256 bytes, then one "was written" flag per byte. */
const chunkId = (l, k) => {
  const s = T.lists[l][k >> 6];
  return s ? (s[k & 63] ?? -1) : -1;
};
/* region: {a: address, m: list id, s: size}. Returns bytes (or flags), or null when they were not kept */
function read(r, off, n, flags) {
  if (r.m < 0 || off < 0 || n <= 0) return null;
  let k = off >> 8,
    o = off & 255,
    i = chunkId(r.m, k);
  if (i < 0) return null;
  let c = T.chunks[i],
    h = c.length / 2;
  if (o + n <= h) return flags ? c.subarray(h + o, h + o + n) : c.subarray(o, o + n);
  const u = new Uint8Array(n);
  for (let q = 0; q < n; q++) {
    if (o >= h) {
      k++;
      o = 0;
      i = chunkId(r.m, k);
      if (i < 0) return null;
      c = T.chunks[i];
      h = c.length / 2;
    }
    if (o >= h) return null;
    u[q] = c[flags ? h + o : o];
    o++;
  }
  return u;
}
const kept = (r) => Math.min(r.s, 1 << 24),
  blank = (r, off, n) => {
    const f = read(r, off, n, 1);
    return !!f && f.includes(0);
  };
const big = (u) => {
  let v = 0n;
  for (let i = u.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(u[i]);
  return v;
};
const addrOf = (u) =>
  u[7] | (u[6] > 31)
    ? NaN
    : u[0] + u[1] * 256 + u[2] * 65536 + u[3] * 16777216 + (u[4] + u[5] * 256 + u[6] * 65536) * 4294967296;
const hex = (n) => "0x" + n.toString(16),
  hexBytes = (u, f) => [...u].map((b, i) => (f && !f[i] ? "??" : b.toString(16).padStart(2, "0"))).join(" ");
const isAgg = (t) => /arr|struct|union/.test(T.types[t].k);
const hasPtr = (t, path = new Set()) => {
  const d = T.types[t];
  if (d.hp != null) return d.hp;
  if (path.has(t)) return false;
  path.add(t);
  return (d.hp =
    d.k === "ptr" || (d.k === "arr" && hasPtr(d.t, path)) || (!!d.f && d.f.some((f) => hasPtr(f[3], path))));
};
function regions(s) {
  const v = [];
  for (const f of s.f) if (f.v) for (const x of f.v) v.push({ a: x[1], t: x[2], m: x[3], s: T.types[x[2]].s });
  for (const x of s.g) v.push({ a: x[1], t: x[2], m: x[3], s: T.types[x[2]].s });
  return v;
}
const byAddress = (s) => [...s.h].sort((a, b) => a[1] - b[1]);
function blockAt(hs, a) {
  let lo = 0,
    hi = hs.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1,
      b = hs[m];
    if (a < b[1]) hi = m - 1;
    else if (a >= b[1] + Math.max(1, b[2])) lo = m + 1;
    else return b;
  }
}

/* malloc returns untyped memory. Its type is taken from the pointers that lead to it. */
function infer(s) {
  const hs = byAddress(s),
    queue = regions(s).map((r) => [r.t, r, 0]),
    done = new Set();
  let fuel = 100000;
  const walk = (t, r, off) => {
    if (fuel-- < 0 || !hasPtr(t)) return;
    const d = T.types[t];
    if (d.k === "ptr") {
      const u = read(r, off, 8);
      if (!u || blank(r, off, 8)) return;
      const a = addrOf(u),
        b = blockAt(hs, a);
      if (!b) return;
      const e = T.types[d.t],
        old = M.block.get(b[0]);
      if (e.s && e.k !== "func" && (a - b[1]) % e.s === 0 && (old == null || (T.types[old].s === 1 && e.s > 1)))
        M.block.set(b[0], d.t);
      const w = M.block.get(b[0]);
      if (w != null && !done.has(b[0] + ":" + w)) {
        done.add(b[0] + ":" + w);
        const z = T.types[w].s,
          R = { a: b[1], m: b[4], s: b[2] };
        for (let i = 0; i < Math.min(4096, Math.floor(b[2] / z)); i++) queue.push([w, R, i * z]);
      }
    } else if (d.k === "arr") {
      const z = T.types[d.t].s;
      for (let i = 0; i < Math.min(d.c, 4096); i++) walk(d.t, r, off + i * z);
    } else if (d.f) for (const f of d.f) walk(f[3], r, off + f[1] / 8);
  };
  for (let i = 0; i < queue.length; i++) walk(...queue[i]);
}
function prepareC() {
  M = { block: new Map() };
  const t0 = performance.now(),
    good = (id) => {
      const t = M.block.get(id);
      return t != null && T.types[t].s > 1;
    };
  for (const s of T.steps) {
    if (performance.now() - t0 > 500) break;
    if (s.h.some((b) => !good(b[0]))) infer(s);
  }
  T.byte = T.types.push({ n: "byte", s: 1, k: "int", u: 1 }) - 1;
}
/* Heap blocks in reading order: depth-first from the variables, so linked nodes sit next to each other. */
function heapOrder(s, rs) {
  const hs = byAddress(s),
    out = [],
    got = new Set(),
    stack = [...rs].reverse().map((r) => [r.t, r, 0]);
  let fuel = 60000;
  while (stack.length && fuel-- > 0) {
    const [t, r, off] = stack.pop(),
      d = T.types[t];
    if (!hasPtr(t)) continue;
    if (d.k === "ptr") {
      const u = !blank(r, off, 8) && read(r, off, 8),
        b = u && blockAt(hs, addrOf(u));
      if (!b || got.has(b[0])) continue;
      got.add(b[0]);
      out.push(b);
      const w = M.block.get(b[0]);
      if (w != null && !b[3] && hasPtr(w)) {
        const z = T.types[w].s,
          R = { a: b[1], m: b[4], s: b[2] };
        for (let i = Math.min(4096, Math.floor(b[2] / z)) - 1; i >= 0; i--) stack.push([w, R, i * z]);
      }
    } else if (d.k === "arr") {
      const z = T.types[d.t].s;
      for (let i = Math.min(d.c, 4096) - 1; i >= 0; i--) stack.push([d.t, r, off + i * z]);
    } else for (let i = d.f.length - 1; i >= 0; i--) stack.push([d.f[i][3], r, off + d.f[i][1] / 8]);
  }
  for (const freed of [0, 1]) for (const b of s.h) if (!got.has(b[0]) && b[3] === freed) out.push(b);
  return out;
}

const ESCAPE = { 0: "\\0", 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 13: "\\r", 27: "\\e", 92: "\\\\" };
const chr = (c, q) =>
  ESCAPE[c] ??
  (c === q
    ? "\\" + String.fromCharCode(c)
    : c >= 32 && c < 127
      ? String.fromCharCode(c)
      : "\\x" + c.toString(16).padStart(2, "0"));
function quoted(u) {
  const e = u.indexOf(0),
    b = e < 0 ? u : u.subarray(0, e);
  try {
    const s = new TextDecoder("utf-8", { fatal: true }).decode(b);
    return '"' + [...s].map((c) => (c.codePointAt(0) < 128 ? chr(c.charCodeAt(0), 34) : c)).join("") + '"';
  } catch {
    return '"' + [...b].map((c) => chr(c, 34)).join("") + '"';
  }
}
function longDouble(u) {
  const e = ((u[9] & 127) << 8) | u[8],
    m = Number(big(u.subarray(0, 8)));
  return !m && !e ? 0 : e === 32767 ? (m > 2 ** 63 ? NaN : Infinity) : (u[9] >> 7 ? -1 : 1) * m * 2 ** (e - 16383 - 63);
}
const real = (x) =>
  Object.is(x, -0)
    ? "-0.0"
    : x !== x
      ? "nan"
      : !isFinite(x)
        ? x < 0
          ? "-inf"
          : "inf"
        : Number.isInteger(x) && Math.abs(x) < 1e15
          ? x + ".0"
          : String(x);

/* One number, character or pointer. f is the field when it might be a bit-field: [name, bit offset, bit width, type]. */
function scalar(t, r, off, f) {
  const d = T.types[t],
    bits = f?.[2],
    shift = bits ? f[1] % 8 : 0,
    n = bits ? Math.ceil((shift + bits) / 8) : d.s || 1,
    info = `${d.n}${bits ? ` : ${bits} bits` : `, ${plural(d.s, "byte")}`} at ${hex(r.a + off)}`;
  const u = read(r, off, n),
    fl = read(r, off, n, 1);
  if (!u) return { s: "—", full: "not kept", un: 1, info };
  if (mode === "bytes") return { s: hexBytes(u, fl), full: hexBytes(u, fl), un: !fl.includes(1), info };
  if (!bits && fl.includes(0)) return { s: "?", full: "not set yet", un: 1, info };
  const out = (s, full) => ({ s: String(s), full, info });
  if (bits) {
    let b = (big(u) >> BigInt(shift)) & ((1n << BigInt(bits)) - 1n);
    if (!d.u && d.k !== "bool") b = BigInt.asIntN(bits, b);
    return out(d.k === "enum" ? (d.e[b] ?? b) : b);
  }
  const int = () => {
    const b = big(u);
    return d.u ? b : BigInt.asIntN(8 * n, b);
  };
  switch (d.k) {
    case "char":
      return out(`'${chr(u[0], 39)}'`, `'${chr(u[0], 39)}' (${(u[0] << 24) >> 24})`);
    case "bool":
      return out(u[0] ? "true" : "false");
    case "int":
      return out(int(), `${int()} (${hex(big(u))})`);
    case "enum": {
      const v = int();
      return out(d.e[v] ?? v, `${d.e[v] ?? "no name"} (${v})`);
    }
    case "float": {
      const w = new DataView(u.buffer, u.byteOffset, n);
      return out(
        real(
          n > 8
            ? +longDouble(u).toPrecision(17)
            : n === 4
              ? +w.getFloat32(0, true).toPrecision(7)
              : w.getFloat64(0, true),
        ),
      );
    }
    case "ptr": {
      const raw = big(u),
        a = addrOf(u),
        h = hex(raw);
      if (!raw) return { ...out("NULL"), p: 1 };
      const fn = T.funcs[a];
      if (fn) return { ...out(fn + "()", `${fn}() at ${h}`), p: 1 };
      const e = T.types[d.t];
      for (const [ra, rs, m] of T.ro)
        if (a >= ra && a < ra + rs && e.s === 1) {
          const x = read({ a: ra, s: rs, m }, a - ra, Math.min(rs - (a - ra), 400));
          if (x) return { ...out(quoted(x), `${quoted(x)} at ${h}`), p: 1 };
        }
      return {
        ...out(h, h),
        p: 1,
        to: now?.(a) ? a : null,
        ts: e.k === "func" ? 0 : e.s,
        ag: /struct|union/.test(e.k),
      };
    }
  }
  return out(hexBytes(u));
}
/* A struct's leaves for a table of structs: [name, byte offset, type, field] */
function leaves(t, off = 0, name = "", out = [], f = null) {
  const d = T.types[t];
  if (d.f)
    for (const g of d.f) leaves(g[3], off + Math.floor(g[1] / 8), name + (name && g[0] ? "." : "") + g[0], out, g);
  else if (d.k !== "arr" || d.s > 0) out.push([name, off, t, f]);
  return out;
}
/* Short text for a value inside a cell */
function brief(t, r, off, f) {
  const d = T.types[t];
  if (d.k !== "arr" && !d.f) return scalar(t, r, off, f);
  const info = `${d.n}, ${plural(d.s, "byte")} at ${hex(r.a + off)}`;
  if (mode === "bytes") {
    const n = Math.min(d.s, 64),
      u = read(r, off, n),
      fl = read(r, off, n, 1);
    return u ? { s: hexBytes(u, fl) + (d.s > n ? " …" : ""), un: !fl.includes(1), info } : { s: "—", un: 1, info };
  }
  if (d.k === "arr" && T.types[d.t].k === "char") {
    const u = read(r, off, d.s),
      fl = read(r, off, d.s, 1);
    if (!u) return { s: "—", un: 1, info };
    const e = u.indexOf(0);
    return fl.subarray(0, e < 0 ? d.s : e + 1).includes(0)
      ? { s: "?", full: "not set yet", un: 1, info }
      : { s: quoted(u), info };
  }
  if (d.f)
    return {
      s: "{…}",
      full:
        "{" +
        leaves(t)
          .slice(0, 24)
          .map((l) => `${l[0]}: ${brief(l[2], r, off + l[1], l[3]).s}`)
          .join(", ") +
        "}",
      info,
    };
  const z = T.types[d.t].s,
    a = [];
  for (let i = 0; i < Math.min(d.c, 24); i++) a.push(brief(d.t, r, off + i * z).s);
  return { s: `{${a.join(", ")}${d.c > 24 ? ", …" : ""}}`, info };
}
function differs(r, off, n) {
  const o = before?.get(r.a + ":" + r.s);
  if (!o || o.m === r.m) return false;
  const a = read(o, off, n),
    b = read(r, off, n);
  if (!a || !b) return false;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return true;
  return !!read(o, off, n, 1)?.includes(0) && !blank(r, off, n);
}
function firstChange(r, off, len) {
  const o = before?.get(r.a + ":" + r.s);
  if (!o || o.m === r.m || o.m < 0 || r.m < 0) return -1;
  const A = T.lists[o.m],
    B = T.lists[r.m];
  for (let k = off >> 8; k << 8 < off + len; k++) {
    if (!(k & 63) && A[k >> 6] === B[k >> 6]) {
      k += 63;
      continue;
    }
    const x = chunkId(o.m, k),
      y = chunkId(r.m, k);
    if (y < 0) return -1;
    if (x !== y) {
      const a = T.chunks[x],
        b = T.chunks[y],
        h = b.length / 2;
      for (let i = 0; i < h; i++) {
        const p = (k << 8) + i;
        if (p >= off && p < off + len && (a[i] !== b[i] || a[h + i] !== b[h + i])) return p - off;
      }
    }
  }
  return -1;
}
const size = (t, f) => (f?.[2] ? Math.ceil(((f[1] % 8) + f[2]) / 8) : T.types[t].s || 1);

/* Column widths measured so far for one array. `same` means its memory has not changed since. */
function widths(key, m) {
  const k = `w ${mode} ${key}`,
    st = seen.get(k) || {};
  seen.set(k, st);
  st.same = st.m === m;
  st.m = m;
  return st;
}
function cArray(t, n, r, off, avail, key, path) {
  const d = T.types[t],
    z = d.s || 1,
    box = el("div"),
    got = Math.min(n, Math.max(0, Math.floor((kept(r) - off) / z)));
  if (!n) {
    box.append(el("span", "un", "empty"));
    return box;
  }
  const inner = d.k === "arr" && !isAgg(d.t) && T.types[d.t].k !== "char",
    note =
      got < n
        ? `First ${num(got)} of ${plural(n, "element")}`
        : inner
          ? `${num(n)} × ${num(d.c)}`
          : n > 50
            ? plural(n, "element")
            : "",
    fc = firstChange(r, off, got * z);
  let G, b;
  if (d.f || inner) {
    const cols = inner ? Array.from({ length: d.c }, (_, i) => [i, i * T.types[d.t].s, d.t, null]) : leaves(t);
    if (!cols.length) return box;
    const st = widths(key, r.m),
      wd = st.wd || cols.map((c) => (inner ? 2 : c[0].length)),
      every = Math.max(1, Math.ceil(got / (inner ? 40 : 200))),
      hop = Math.max(1, Math.ceil(cols.length / 40));
    let mx = st.mx || 2;
    if (!st.same)
      for (let i = 0; i < got; i += every)
        for (let c = 0; c < cols.length; c += hop) {
          const v = brief(cols[c][2], r, off + i * z + cols[c][1], cols[c][3]),
            w = v.to ? 2 : v.s.length;
          if (inner) mx = Math.max(mx, w);
          else wd[c] = Math.max(wd[c], w);
        }
    if (!st.same && fc >= 0) {
      const c = cols.findLastIndex((c) => c[1] <= fc % z),
        v = brief(cols[c][2], r, off + Math.floor(fc / z) * z + cols[c][1], cols[c][3]);
      if (inner) mx = Math.max(mx, v.s.length);
      else wd[c] = Math.max(wd[c], v.to ? 2 : v.s.length);
    }
    st.wd = inner ? null : wd;
    st.mx = mx;
    const at = (o) =>
      Math.floor(o / z) * cols.length +
      Math.max(
        0,
        cols.findLastIndex((c) => c[1] <= o % z),
      );
    [b, G] = grid({
      key,
      name: path,
      rows: got,
      cols: cols.length,
      widths: inner ? wd.map(() => Math.min(mx, MAXW())) : wd,
      heads: inner ? null : cols.map((c) => c[0]),
      avail,
      note,
      first: fc < 0 ? -1 : at(fc),
      get: (_, i, c) => {
        const q = cols[c],
          p = off + i * z + q[1],
          v = brief(q[2], r, p, q[3]);
        v.chg = differs(r, p, size(q[2], q[3]));
        return v;
      },
    });
    targets.push(
      { a: r.a + off, s: got * z, row: z, ag: 1, rect: (a) => G.row(at(a - r.a - off)) },
      {
        a: r.a + off,
        s: got * z,
        row: inner ? T.types[d.t].s : T.types[cols[0][2]].s,
        rect: (a) => (a === r.a + off ? G.row(0) : G.rect(at(a - r.a - off))),
      },
    );
  } else {
    if (d.k === "char" && mode !== "bytes") {
      const u = read(r, off, Math.min(got, 400));
      if (u && u.includes(0) && u[0] && !read(r, off, u.indexOf(0) + 1, 1).includes(0))
        box.append(el("div", "txt", quoted(u)));
    }
    const bare = d.k === "char" && mode !== "bytes",
      one = (i) => {
        const v = brief(t, r, off + i * z);
        if (bare && !v.un && v.s !== "' '") v.s = v.s.slice(1, -1);
        return v;
      };
    const st = widths(key, r.m);
    let mx = st.mx || 1;
    const every = Math.max(1, Math.ceil(got / 1500));
    if (fc >= 0) mx = Math.max(mx, one(Math.floor(fc / z)).s.length);
    if (!st.same)
      for (let i = 0; i < got; i += i + every >= got && i < got - 1 ? got - 1 - i : every) {
        const v = one(i);
        mx = Math.max(mx, v.to ? 2 : v.s.length);
      }
    st.mx = mx;
    [b, G] = grid({
      key,
      name: path,
      n: got,
      max: mx,
      bytes: z === 1,
      avail,
      note,
      first: fc < 0 ? -1 : Math.floor(fc / z),
      get: (i) => {
        const v = one(i);
        v.chg = differs(r, off + i * z, z);
        return v;
      },
    });
    targets.push({
      a: r.a + off,
      s: got * z,
      row: z,
      rect: (a) => (a === r.a + off ? G.row(0) : G.rect(Math.floor((a - r.a - off) / z))),
    });
  }
  box.append(b);
  return box;
}
function cStruct(t, r, off, avail, key, path) {
  const b = el("div", "st"),
    d = T.types[t];
  for (const f of d.f)
    b.append(
      cVar(
        f[0] || "(unnamed)",
        f[3],
        r,
        off + Math.floor(f[1] / 8),
        avail - 20,
        `${key}.${f[0]}`,
        f[0] ? `${path}.${f[0]}` : path,
        f,
      ),
    );
  if (!d.f.length) b.append(el("span", "un", "no fields"));
  targets.push({ a: r.a + off, s: d.s, el: b, row: d.s, ag: 1 });
  return b;
}
function cVar(name, t, r, off, avail, key, path, f) {
  const d = T.types[t],
    row = el("div", "var" + (isAgg(t) ? " big" : "")),
    h = el("span", "nm", name),
    where = mode === "values" ? "" : el("span", "ad", hex(r.a + off));
  h.title = `${name}\n${d.n}, ${plural(d.s, "byte")} at ${hex(r.a + off)}`;
  if (isAgg(t)) {
    const top = el("div");
    top.append(h, " ", el("span", "ty", d.n), " ", where);
    row.append(top);
    let n = d.c;
    if (d.k === "arr" && !n && r.heap && off < r.s) n = Math.floor((r.s - off) / (T.types[d.t].s || 1)); // a flexible array at the end of a heap block
    row.append(d.k === "arr" ? cArray(d.t, n, r, off, avail, key, path) : cStruct(t, r, off, avail, key, path));
    return row;
  }
  const v = scalar(t, r, off, f),
    chg = differs(r, off, size(t, f)),
    x = el("span", "v" + (v.un ? " un" : "") + (v.p ? " p" : "") + (chg ? " chg" : ""));
  x.title = describe(path, v);
  if (chg) changes.push(`${path} is ${v.s}`);
  if (v.to) {
    x.append(el("span", "dot"));
    sources.push({ el: x.firstChild, to: v.to, ts: v.ts, ag: v.ag });
  } else x.textContent = v.s;
  row.append(h, ...(mode === "bytes" ? [] : [el("span", "ty", d.n)]), x, where);
  if (v.to && mode === "addr") where.before(el("span", "ad", v.full), " ");
  targets.push({ a: r.a + off, s: d.s, el: x, row: d.s });
  return row;
}
function drawC(s, p, F, H, fw, hw) {
  const rs = regions(s),
    spans = [...rs.map((r) => [r.a, r.s]), ...s.h.map((b) => [b[1], b[2]])];
  now = (a) => spans.some((q) => a >= q[0] && a < q[0] + Math.max(1, q[1]));
  before = null;
  if (p) {
    before = new Map();
    for (const r of regions(p)) before.set(r.a + ":" + r.s, r);
    for (const b of p.h) if (!b[3]) before.set(b[1] + ":" + b[2], { a: b[1], s: b[2], m: b[4] });
  }
  const list = (vs, box, key) => {
    for (const x of vs)
      box.append(cVar(x[0], x[2], { a: x[1], s: T.types[x[2]].s, m: x[3] }, 0, fw - 28, key + x[0] + x[1], x[0]));
  };
  if (s.g.length) {
    const b = el("section", "frame");
    b.append(el("h3", "", "Globals"));
    list(s.g, b, "g");
    F.append(b);
  }
  s.f.forEach((f, i) => {
    if (f.gap) return F.append(el("div", "gap", `${num(f.gap)} more calls`));
    const b = el("section", "frame" + (i === s.f.length - 1 ? " top" : "")),
      h = el("h3", "", f.n + "() ");
    h.append(el("i", "", "line " + f.l));
    b.append(h);
    list(f.v, b, "f" + i);
    if (f.r != null) {
      const r = el("div", "var");
      r.append(el("span", "nm p", "return value"), el("span", "v", f.r));
      b.append(r);
      changes.push(`${f.n} returns ${f.r}`);
    }
    if (mode !== "values")
      [
        ["saved rbp", 0],
        ["return address", 8],
      ].forEach(([n, o]) => {
        const r = { a: f.fp, s: 16, m: f.s },
          u = read(r, o, 8),
          w = el("div", "var"),
          v = el("span", "v p", mode === "bytes" ? hexBytes(u) : hex(big(u)));
        v.title = `${n} of ${f.n}() = ${hex(big(u))}\n8 bytes at ${hex(f.fp + o)}`;
        if (differs(r, o, 8)) v.classList.add("chg");
        w.append(el("span", "ty", n), v, el("span", "ad", hex(f.fp + o)));
        b.append(w);
      });
    F.append(b);
  });
  capped(heapOrder(s, rs), H, (b) => {
    const o = el("div", "obj" + (b[3] ? " freed" : "")),
      t = M.block.get(b[0]),
      d = t != null && T.types[t],
      n = d ? Math.floor(b[2] / d.s) : 0,
      r = { a: b[1], s: b[2], m: b[4], heap: 1 },
      h = el("h3"),
      key = "h" + b[0],
      path = "heap";
    const flex = d?.f && d.f.length && T.types[d.f.at(-1)[3]].k === "arr" && !T.types[d.f.at(-1)[3]].c,
      one = n && (n === 1 || flex);
    if (b[3]) h.append(el("b", "", "Freed"), " ");
    h.append(el("i", "", `${n ? (one ? d.n : `${d.n} × ${num(n)}`) + ", " : ""}${plural(b[2], "byte")}`));
    if (mode !== "values") h.append(" ", el("span", "ad", hex(b[1])));
    o.append(h);
    o.append(
      one && d.f
        ? cStruct(t, r, 0, hw, key, path)
        : one && d.k === "arr"
          ? cArray(d.t, d.c, r, 0, hw, key, path)
          : n
            ? cArray(t, n, r, 0, hw, key, path)
            : cArray(T.byte, b[2], r, 0, hw, key, path),
    );
    return o;
  });
}
/* Draws the first 120 heap objects, with a button for the rest. */
function capped(items, H, make) {
  const st = seen.get("objects") || {};
  seen.set("objects", st);
  const n = st.all ? items.length : 120;
  for (const x of items.slice(0, n)) {
    const o = make(x);
    if (o) H.append(o);
  }
  if (items.length > n) {
    const b = el("button", "", `Draw ${num(items.length - n)} more`);
    b.onclick = () => {
      st.all = true;
      draw();
    };
    H.append(b);
  }
}

/* ---------- Python: values arrive as [type, text], or as the id of an object on the heap ---------- */
function drawPython(s, p, F, H, fw, hw) {
  const heapOf = (q) => {
      const m = new Map();
      for (const i of q.h) {
        const h = T.heaps[i];
        for (let k = 0; k < h.length; k += 2) m.set(h[k], h[k + 1]);
      }
      return m;
    },
    heap = heapOf(s),
    old = p ? heapOf(p) : null,
    node = (id) => T.nodes[heap.get(id)],
    J = JSON.stringify,
    frames = s.f.map((i) => T.frames[i]),
    oldFrames = p ? p.f.map((i) => T.frames[i]) : [];
  const item = (n, i) => T.chunks[n.c[i >> 6]]?.[i & 63],
    len = (n) => Math.min(n.n, 65536),
    each = (n, f) => {
      if (n.c)
        for (const c of n.c)
          for (const v of T.chunks[c])
            if (n.k === "seq") f(v);
            else {
              f(v[0]);
              f(v[1]);
            }
    };
  const refs = new Map(),
    count = (v) => {
      if (typeof v === "number") refs.set(v, (refs.get(v) || 0) + 1);
    };
  for (const f of frames) if (f.v) for (const v of f.v) count(v[1]);
  for (const id of heap.keys()) each(node(id), count);
  /* a list of plain rows that nothing else refers to is drawn as one table; shared rows keep their arrows */
  const inside = new Set(),
    tables = new Set(),
    isList = (n) => n.k === "seq" && /^(list|tuple)$/.test(n.b);
  for (const id of heap.keys()) {
    const n = node(id);
    if (!isList(n) || n.n < 2) continue;
    let ok = true;
    each(n, (v) => {
      if (!ok) return;
      const q = typeof v === "number" && heap.has(v) ? node(v) : null;
      ok = !!q && isList(q) && q.n > 0 && refs.get(v) === 1;
      if (ok)
        each(q, (w) => {
          if (typeof w === "number") ok = false;
        });
    });
    if (ok) {
      tables.add(id);
      each(n, (v) => inside.add(v));
    }
  }
  const value = (v) =>
    v == null
      ? null
      : typeof v === "number"
        ? heap.has(v)
          ? { s: node(v).t, full: node(v).t, to: "o" + v, info: mode === "addr" ? "id " + hex(v) : "" }
          : { s: "…", full: "not kept: there are too many objects", un: 1 }
        : { s: v[1], full: v[1], info: v[0] };
  const width = (v) => (v == null ? 1 : typeof v === "number" ? 2 : v[1].length);
  const slot = (name, v, chg) => {
    const c = value(v),
      x = el("span", "v" + (chg ? " chg" : "") + (c.un ? " un" : ""));
    x.title = describe(name, c);
    if (chg) changes.push(`${name} is ${c.s}`);
    if (c.to) {
      x.append(el("span", "dot"));
      sources.push({ el: x.firstChild, to: c.to });
    } else x.textContent = c.s;
    return x;
  };
  frames.forEach((f, i) => {
    if (f.gap) return F.append(el("div", "gap", `${num(f.gap)} more calls`));
    const b = el("section", "frame" + (i === frames.length - 1 ? " top" : "")),
      h = el("h3", "", f.n ? f.n + "() " : "Globals "),
      q = oldFrames[i],
      was =
        q?.v && q.n === f.n && oldFrames.length >= frames.length - 1 ? new Map(q.v.map((v) => [v[0], J(v[1])])) : null,
      imports = [];
    h.append(el("i", "", "line " + f.l));
    b.append(h);
    for (const [k, v, ret] of f.v) {
      if (v[0] === "import") {
        imports.push(v[1]);
        continue;
      }
      const r = el("div", "var"),
        n = el("span", "nm" + (ret ? " p" : ""), k);
      n.title = k;
      r.append(n, slot(k, v, was && was.get(k) !== J(v)));
      if (mode === "addr" && typeof v === "number") r.append(el("span", "ad", hex(v)));
      b.append(r);
    }
    if (imports.length) b.append(el("div", "imp", "Imported " + imports.join(", ")));
    F.append(b);
  });
  const order = [],
    got = new Set(),
    stack = [];
  for (const f of frames) if (f.v) for (const v of f.v) if (typeof v[1] === "number") stack.push(v[1]);
  stack.reverse();
  while (stack.length) {
    const id = stack.pop();
    if (got.has(id) || !heap.has(id)) continue;
    got.add(id);
    if (!inside.has(id)) order.push(id);
    const kids = [];
    each(node(id), (v) => {
      if (typeof v === "number" && !got.has(v)) kids.push(v);
    });
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
  capped(order, H, (id) => {
    const n = node(id),
      o = el("div", "obj"),
      h = el("h3"),
      moved = old?.has(id) && old.get(id) !== heap.get(id),
      prev = moved ? T.nodes[old.get(id)] : null,
      key = "o" + id,
      L = n.c ? len(n) : 0,
      name = n.t,
      chg = (a, b) => a !== undefined && J(a) !== J(b);
    h.append(n.t, " ", el("i", "", /seq|dict/.test(n.k) ? plural(n.n, "item") : ""));
    if (mode === "addr") h.append(" ", el("span", "ad", hex(id)));
    o.append(h);
    const note = L < n.n ? `First ${num(L)} shown` : "";
    if (n.k === "repr") {
      const v = el("div", "v", n.v);
      v.title = n.v;
      o.append(v);
    } else if (!n.n) o.append(el("span", "un", "empty"));
    else if (tables.has(id)) {
      const rows = [];
      each(n, (v) => rows.push(v));
      const cs = Math.max(...rows.map((r) => node(r).n)),
        oldAt = (r, c) => {
          const q = old?.has(rows[r]) ? T.nodes[old.get(rows[r])] : null;
          return q?.c && c < q.n ? item(q, c) : null;
        };
      let mx = 2,
        first = -1;
      rows.forEach((r, i) => {
        const q = node(r);
        each(q, (w) => (mx = Math.max(mx, width(w))));
        if (first < 0 && old?.has(r) && old.get(r) !== heap.get(r))
          for (let c = 0; c < q.n; c++)
            if (chg(oldAt(i, c), item(q, c))) {
              first = i * cs + c;
              break;
            }
      });
      const [b, g] = grid({
        key,
        name,
        rows: rows.length,
        cols: Math.min(cs, 65536),
        widths: Array(Math.min(cs, 65536)).fill(Math.min(16, mx)),
        avail: hw,
        first,
        note: `Each row is its own ${node(rows[0]).t}`,
        get: (_, r, c) => {
          const v = value(item(node(rows[r]), c));
          if (v) v.chg = !!old?.has(rows[r]) && chg(oldAt(r, c), item(node(rows[r]), c));
          return v;
        },
      });
      o.append(b);
      rows.forEach((r, i) => targets.push({ id: "o" + r, rect: () => g.row(i * cs) }));
    } else if (n.k === "seq") {
      let mx = 1,
        first = -1;
      each(n, (v) => (mx = Math.max(mx, width(v))));
      const was = (i) => (prev?.c && i < prev.n ? item(prev, i) : prev ? null : undefined);
      if (prev?.c)
        for (let k = 0; k < n.c.length && first < 0; k++)
          if (n.c[k] !== prev.c[k])
            for (let i = k * 64; i < Math.min(L, k * 64 + 64); i++)
              if (chg(was(i), item(n, i))) {
                first = i;
                break;
              }
      const [b] = grid({
        key,
        name,
        n: L,
        max: mx,
        avail: hw,
        note,
        first,
        get: (i) => {
          const v = value(item(n, i));
          if (v) v.chg = chg(was(i), item(n, i));
          return v;
        },
      });
      o.append(b);
    } else {
      const was = new Map();
      if (prev?.c) for (const c of prev.c) for (const q of T.chunks[c]) was.set(J(q[0]), J(q[1]));
      const ch = (q) => !!prev && was.get(J(q[0])) !== J(q[1]);
      if (n.k === "dict") {
        let a = 3,
          b = 5,
          first = -1;
        for (const c of n.c)
          for (const q of T.chunks[c]) {
            a = Math.max(a, width(q[0]));
            b = Math.max(b, width(q[1]));
          }
        if (prev)
          for (let i = 0; i < L; i++)
            if (ch(item(n, i))) {
              first = i * 2 + 1;
              break;
            }
        const [g] = grid({
          key,
          name,
          rows: L,
          cols: 2,
          widths: [a, b],
          heads: ["key", "value"],
          left: 1,
          avail: hw,
          note,
          first,
          label: (r, c) => (c ? `${name}[${value(item(n, r)[0]).s}]` : "key"),
          get: (_, r, c) => {
            const v = value(item(n, r)[c]);
            v.chg = c === 1 && ch(item(n, r));
            return v;
          },
        });
        o.append(g);
      } else {
        const b = el("div", "st");
        for (const c of n.c)
          for (const q of T.chunks[c]) {
            const r = el("div", "var"),
              k = q[0][1].replace(/^['"]|['"]$/g, "");
            r.append(el("span", "nm", k), slot(k, q[1], ch(q)));
            b.append(r);
          }
        o.append(b);
      }
    }
    targets.push({ id: "o" + id, el: o.lastElementChild.querySelector(".g") || o.lastElementChild, head: 1 });
    return o;
  });
}

/* ---------- layout and arrows ---------- */
function draw() {
  if (!T) return;
  const s = T.steps[at],
    p = T.steps[at - 1],
    stage = $("#stage"),
    view = $("#view"),
    F = el("div"),
    H = el("div");
  grids = [];
  sources = [];
  targets = [];
  F.id = "fr";
  H.id = "hp";
  const w = view.clientWidth - 24 - (view.scrollHeight > view.clientHeight ? 0 : 16),
    two = s.h.length > 0,
    stacked = two && w < 560,
    fw = Math.floor(
      two && !stacked ? Math.max(190, (w - 56) * (T.lang === "c" ? (mode === "bytes" ? 0.58 : 0.5) : 0.34)) : w,
    ),
    hw = Math.floor(two && !stacked ? w - 56 - fw : w);
  (T.lang === "c" ? drawC : drawPython)(s, p, F, H, fw, hw);
  stage.style.flexDirection = stacked ? "column" : "row";
  stage.style.gap = stacked ? "28px" : "";
  F.style.maxWidth = fw + "px";
  F.style.minWidth = Math.min(fw, 190) + "px";
  H.style.flex = stacked ? "none" : "1";
  H.style.maxWidth = "100%";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"),
    y = view.scrollTop;
  svg.id = "arrows";
  svg.setAttribute("width", 1);
  svg.setAttribute("height", 1);
  svg.setAttribute("aria-hidden", "true");
  stage.replaceChildren(F, ...(two ? [H] : []), svg);
  for (const g of grids) g.start();
  view.scrollTop = y;
  arrows();
}
/* Prefer the thing that matches the pointer's type (a Node * points at the whole Node), then the smallest. */
const rank = (c, q) =>
  (c.row === q.ts ? 0 : 1e12) + (!c.ag === !q.ag ? 0 : 1e9) + c.row * 1e3 + Math.min(999, c.s / c.row);
/* Finds a way from one point to another along the gaps between the boxes: the shortest one, where every corner counts as extra length.
   Each target has its own lane in a gap, so arrows to different things stay apart and arrows to the same thing join.
   ends: [x, extra, side] for each way into the target. Returns the corners, or null when there is no way through. */
const CORNER = 34;
function route(boxes, wide, x0, y1, ends, y2, lane) {
  const dx = 8 + 5 * lane,
    dy = 4 + 5 * lane,
    x1 = Math.min(x0 + dx, wide),
    order = (a) => [...new Set(a.map(Math.round))].sort((p, q) => p - q),
    xs = order([
      x1,
      ...ends.map((e) => e[0]).filter((x) => x > 2 && x <= wide),
      ...boxes.flatMap((b) => [b.l - dx, Math.min(b.r + dx, wide)]).filter((x) => x > 2),
    ]),
    ys = order([y1, y2, ...boxes.flatMap((b) => [b.t - dy, b.b + dy]).filter((y) => y > 1)]),
    W = xs.length,
    goals = new Map(ends.map((e) => [xs.indexOf(Math.round(e[0])), e])),
    goalY = ys.indexOf(Math.round(y2)),
    shut = (ax, ay, bx, by) => {
      const l = Math.min(ax, bx),
        r = Math.max(ax, bx),
        t = Math.min(ay, by),
        b = Math.max(ay, by);
      return boxes.some((o) => r > o.l - 1 && l < o.r + 1 && b > o.t - 1 && t < o.b + 1);
    },
    cost = new Map(),
    from = new Map(),
    heap = [],
    put = (c, k) => {
      let i = heap.push([c, k]) - 1;
      for (; i && heap[(i - 1) >> 1][0] > c; i = (i - 1) >> 1) heap[i] = heap[(i - 1) >> 1];
      heap[i] = [c, k];
    },
    take = () => {
      const top = heap[0],
        e = heap.pop();
      if (heap.length) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
          if (heap[c][0] >= e[0]) break;
          heap[i] = heap[c];
          i = c;
        }
        heap[i] = e;
      }
      return top;
    };
  /* a place is a crossing of two lanes and the direction it was entered in: 0 right, 1 down, 2 left, 3 up; -1 is the target itself */
  const start = (ys.indexOf(Math.round(y1)) * W + xs.indexOf(Math.round(x1))) * 4;
  cost.set(start, 0);
  put(0, start);
  for (let n = 0; heap.length && n < 20000; n++) {
    const [c, k] = take();
    if (c > cost.get(k)) continue;
    if (k < 0) {
      const path = [];
      for (let q = from.get(k); q != null; q = from.get(q)) path.unshift([xs[(q >> 2) % W], ys[((q >> 2) / W) | 0]]);
      return { path, end: goals.get(-1 - k) };
    }
    const d = k & 3,
      i = (k >> 2) % W,
      j = ((k >> 2) / W) | 0;
    const step = (to, w) => {
      if (w < (cost.get(to) ?? Infinity)) {
        cost.set(to, w);
        from.set(to, k);
        put(w, to);
      }
    };
    if (j === goalY && goals.has(i)) {
      const e = goals.get(i),
        way = e[2] === "left" ? 0 : 2;
      if (d !== (way ^ 2)) step(-1 - i, c + e[1] + (d === way ? 0 : CORNER));
    }
    for (let e = 0; e < 4; e++) {
      if (e === (d ^ 2)) continue;
      const a = i + [1, 0, -1, 0][e],
        b = j + [0, 1, 0, -1][e];
      if (a < 0 || b < 0 || a >= W || b >= ys.length || shut(xs[i], ys[j], xs[a], ys[b])) continue;
      step((b * W + a) * 4 + e, c + Math.abs(xs[a] - xs[i]) + Math.abs(ys[b] - ys[j]) + (e === d ? 0 : CORNER));
    }
  }
  return null;
}
/* Whether a curve made below runs over a box on its way: any but the one it ends at, and its own once it has left. */
function through(d, boxes, a, b) {
  const [x0, y0, X, ax, ay, bx, by, x, y] = d.match(/-?[\d.]+(?:e-?\d+)?/g).map(Number),
    near = boxes.filter((o) => o !== a && o !== b);
  for (let i = 0; i <= 24; i++) {
    const t = i / 24,
      u = 1 - t,
      px = u * u * u * X + 3 * u * u * t * ax + 3 * u * t * t * bx + t * t * t * x,
      py = u * u * u * y0 + 3 * u * u * t * ay + 3 * u * t * t * by + t * t * t * y;
    if (near.some((o) => px > o.l && px < o.r && py > o.t && py < o.b)) return true;
    if (px > a.l && px < X - 2 && py > a.t && py < a.b) return true;
  }
  return false;
}
/* A line through these points with its corners rounded. */
function rounded(p) {
  p = p.filter((q, i) => !i || q[0] !== p[i - 1][0] || q[1] !== p[i - 1][1]);
  p = p.filter((q, i) => {
    const a = p[i - 1],
      b = p[i + 1];
    return !a || !b || !((a[0] === q[0] && q[0] === b[0]) || (a[1] === q[1] && q[1] === b[1]));
  });
  let d = `M${p[0]}`;
  for (let i = 1; i < p.length - 1; i++) {
    const near = (o) => {
      const len = Math.hypot(o[0] - p[i][0], o[1] - p[i][1]),
        r = Math.min(10, len / 2) / len;
      return [p[i][0] + (o[0] - p[i][0]) * r, p[i][1] + (o[1] - p[i][1]) * r];
    };
    d += `L${near(p[i - 1])}Q${p[i]} ${near(p[i + 1])}`;
  }
  return d + "L" + p.at(-1);
}
function arrows() {
  const svg = $("#arrows");
  if (!svg) return;
  svg.replaceChildren();
  const o = $("#stage").getBoundingClientRect(),
    box = (e) => e.getBoundingClientRect(),
    list = [...sources],
    byId = new Map(targets.filter((t) => t.id).map((t) => [t.id, t])),
    parts = [...$$("#fr>*,#hp>*")],
    around = parts.length <= 60, // past this it would take too long, and there is no room between the lines anyway
    boxes = around
      ? parts.map((e) => {
          const r = box(e);
          return { e, l: r.left - o.left, r: r.right - o.left, t: r.top - o.top, b: r.bottom - o.top };
        })
      : [],
    wide = o.width - 3,
    lanes = new Map(),
    whole = (e) => boxes.find((b) => b.e.contains(e));
  for (const g of grids) {
    if (!g.ptrs.length) continue;
    const b = box(g.bd);
    for (const q of g.ptrs) {
      const r = box(q.el);
      if (r.top >= b.top - 4 && r.bottom <= b.bottom + 4 && r.left >= b.left && r.right <= b.right) list.push(q);
    }
  }
  for (const q of list.slice(0, 400)) {
    let t = null;
    if (typeof q.to === "string") t = byId.get(q.to);
    else
      for (const c of targets)
        if (c.a != null && q.to >= c.a && q.to < c.a + Math.max(1, c.s) && (!t || rank(c, q) < rank(t, q))) t = c;
    if (!t) continue;
    /* run along the pointer's own row to the edge of its frame or object, then curve through the gap */
    const a = box(q.el),
      b = t.rect ? t.rect(q.to) : box(t.el),
      home = q.el.closest(".frame,.st,.g"),
      x1 = (a.left + a.right) / 2 - o.left,
      y1 = (a.top + a.bottom) / 2 - o.top,
      out = Math.max(x1, (home ? box(home).right : a.right) - o.left);
    const y2 =
        (t.head || (t.ag && t.el) ? b.top + Math.min(14, (b.bottom - b.top) / 2) : (b.top + b.bottom) / 2) - o.top,
      L = b.left - o.left,
      R = b.right - o.left;
    let d,
      x2 = R,
      dir = -1;
    if (L > out + 12) {
      x2 = L;
      dir = 1;
      const k = clamp((L - out) / 2, 14, 90);
      d = `M${x1} ${y1}H${out}C${out + k} ${y1} ${L - k} ${y2} ${L - 7} ${y2}`;
    } else {
      const k = Math.min(o.width - 3, Math.max(out, R) + 22 + Math.min(26, Math.abs(y2 - y1) / 8));
      d = `M${x1} ${y1}H${out}C${k} ${y1} ${k} ${y2} ${R + 7} ${y2}`;
    }
    if (around) {
      const mine = whole(q.el),
        its = t.el ? whole(t.el) : boxes.find((c) => (L + R) / 2 > c.l && (L + R) / 2 < c.r && y2 > c.t && y2 < c.b);
      if (mine && its && through(d, boxes, mine, its)) {
        if (!lanes.has(its)) lanes.set(its, lanes.size % 4);
        const r = route(
          boxes,
          wide,
          Math.max(out, mine.r),
          y1,
          [
            [its.l - 13, Math.max(0, L - its.l) * 3, "left"],
            [its.r + 13, Math.max(0, its.r - R) * 3, "right"],
          ],
          y2,
          lanes.get(its),
        );
        if (r) {
          dir = r.end[2] === "left" ? 1 : -1;
          x2 = dir > 0 ? L : R;
          d = rounded([
            [x1, y1],
            ...r.path.map(([x, y]) => [x, y === Math.round(y1) ? y1 : y === Math.round(y2) ? y2 : y]),
            [x2 - 7 * dir, y2],
          ]);
        }
      }
    }
    const line = document.createElementNS(svg.namespaceURI, "path"),
      tip = document.createElementNS(svg.namespaceURI, "path"),
      host = q.el.parentElement;
    line.setAttribute("d", d);
    tip.setAttribute("class", "tip");
    tip.setAttribute("d", `M${x2} ${y2}l${-8 * dir} -4.5v9z`);
    svg.append(line, tip);
    host.onmouseenter = () => line.classList.add("hot");
    host.onmouseleave = () => line.classList.remove("hot");
  }
}

/* ---------- wiring ---------- */
/* The last code of the reader's own that something else replaced stays in the Examples list. */
function listExamples() {
  $("#examples").replaceChildren(
    new Option("Examples", ""),
    ...(store.get("kept." + lang) ? [new Option("Your last code", "kept")] : []),
    ...EXAMPLES[lang].map((x, i) => new Option(x[0], i)),
  );
}
const isOwn = (text) => text.trim() && !EXAMPLES[lang].some((x) => x[1] === text);
function keep(old, now) {
  if (old !== now && isOwn(old)) {
    store.set("kept." + lang, old);
    listExamples();
  }
}
function setLang(l, keep) {
  lang = l;
  cap = STEPS;
  store.set("lang", l);
  for (const b of $$("[data-l]")) b.setAttribute("aria-pressed", b.dataset.l === l);
  listExamples();
  const m = $("#mode"),
    opts =
      l === "c"
        ? [
            ["values", "Values"],
            ["addr", "Values and addresses"],
            ["bytes", "Bytes and addresses"],
          ]
        : [
            ["values", "Values"],
            ["addr", "Values and ids"],
          ];
  m.replaceChildren(...opts.map(([v, t]) => new Option(t, v)));
  mode = opts.some((o) => o[0] === store.get("mode." + l)) ? store.get("mode." + l) : "values";
  m.value = mode;
  if (!keep) {
    code.value = store.get("code." + l, EXAMPLES[l][0][1]);
    stops[l] = new Set(
      store
        .get("stops." + l, "")
        .split(",")
        .filter(Boolean)
        .map(Number),
    );
    ed.scrollTop = 0;
    ed.scrollLeft = 0;
    paint();
    clear("Press Run to step through this code.");
  }
  if (l === "python") bootPython();
}
/* Puts new code in the editor. The old code stays reachable through Undo, and through the button in the message. */
function replaceCode(text, name) {
  const old = code.value,
    touch = matchMedia("(pointer:coarse)").matches;
  job?.cancel?.();
  cap = STEPS;
  if (old !== text) {
    if (!touch && text.length < 20000) {
      code.focus();
      code.select();
      insert(text);
    }
    if (code.value !== text) {
      code.value = text;
      edited();
    }
  }
  stops[lang] = new Set();
  ed.scrollTop = 0;
  paint();
  clear("Press Run to step through this code.");
  keep(old, text);
  if (old !== text && isOwn(old)) {
    const p = el("p", "", `Loaded ${name}. `),
      b = el("button", "link", "Bring back my code");
    b.onclick = () => replaceCode(old, "your code");
    p.append(b);
    tell(p);
  }
}
async function openFile(f) {
  if (!f) return;
  if (f.size > 4 << 20) return tell(["p", "bad", `${f.name} is larger than 4 MB, which is too big to open here.`]);
  const text = (await f.text()).replace(/\r\n?/g, "\n"),
    l = /\.pyw?$/i.test(f.name) ? "python" : /\.[ch]$/i.test(f.name) ? "c" : lang;
  if (l !== lang) setLang(l);
  replaceCode(text, f.name);
}
$("#run").onclick = () => run();
$("#more").onclick = (e) =>
  e.target.setAttribute("aria-expanded", document.querySelector("header").classList.toggle("open"));
for (const b of $$("[data-l]"))
  b.onclick = () => {
    if (b.dataset.l === lang) return;
    job?.cancel?.();
    setLang(b.dataset.l);
  };
for (const b of $$("[data-go]")) b.onclick = () => move(b.dataset.go);
let slid = 0;
$("#sl").oninput = (e) => {
  at = clamp(+e.target.value, 0, T ? T.steps.length - 1 : 0);
  slid ||= requestAnimationFrame(() => {
    slid = 0;
    if (T) render();
  });
  pause();
  resume = false;
};
$("#sl").onchange = () => waiting() && askNow();
$("#examples").onchange = (e) => {
  const mine = e.target.value === "kept" && store.get("kept." + lang),
    x = mine ? ["your last code", mine] : EXAMPLES[lang][e.target.value];
  e.target.value = "";
  if (x) {
    replaceCode(x[1], mine ? x[0] : `“${x[0]}”`);
    if (!mine) earlier = lines(x[2]); // offered when the example asks
    job ? (next = () => run()) : run();
  }
};
$("#mode").onchange = (e) => {
  mode = e.target.value;
  store.set("mode." + lang, mode);
  draw();
};
earlier = lines(store.get("stdin", ""));
$("#open").onclick = () => $("#file").click();
$("#file").onchange = (e) => {
  openFile(e.target.files[0]);
  e.target.value = "";
};
ed.addEventListener("dragover", (e) => {
  if ([...e.dataTransfer.types].includes("Files")) {
    e.preventDefault();
    ed.classList.add("drop");
  }
});
ed.addEventListener("dragleave", () => ed.classList.remove("drop"));
ed.addEventListener("drop", (e) => {
  ed.classList.remove("drop");
  if (e.dataTransfer.files.length) {
    e.preventDefault();
    openFile(e.dataTransfer.files[0]);
  }
});
$("#gut").onclick = (e) => {
  const l = e.target.closest("[data-line]");
  if (l) toggleStop(+l.dataset.line);
};
ed.addEventListener("scroll", () => {
  if (ed.scrollTop !== painted) paintView();
});
ed.addEventListener("mousedown", (e) => {
  if (e.target === ed || e.target.id === "wrap") {
    e.preventDefault();
    code.focus();
  }
});
$("#stage").addEventListener("click", (e) => {
  const x = e.target.closest(".v,.cell,.nm");
  if (!x?.title) return;
  const k = $("#peek"),
    b = el("button", "", "Close");
  b.onclick = () => (k.hidden = true);
  k.replaceChildren(x.title, b);
  k.hidden = false;
});
/* The Arrow style menu, under the editor. Picking a style closes it. The arrow keys only try styles out, so for a keyboard it is Enter or Space that closes it. */
{
  const b = $("#pick"),
    menu = $("#styles"),
    bar = (y, w, c) =>
      `<path d="M24 ${y}h${w}" stroke="var(--${c || "dim"})" stroke-width="3" stroke-linecap="round" fill="none"/>`,
    tip = (y, c) => `<path d="M19 ${y}l-7 4.5q1.8-4.5 0-9z" fill="var(--${c})"/>`,
    line = (d, c) => `<path d="${d}" stroke="var(--${c})" stroke-width="2" fill="none" stroke-linecap="round"/>`;
  const fill = (y, c, o = 1) => `<rect y="${y - 7}" width="48" height="14" fill="var(--${c})" opacity="${o}"/>`,
    frame = (y, w, c) =>
      `<rect x="19" y="${y - 6}" width="${w}" height="12" rx="3" stroke="var(--${c})" stroke-width="1.6" fill="none"/>`,
    text = bar(9, 16) + bar(25, 12);
  const art = {
    flow:
      text +
      line("M15 9H10Q5 9 5 14V17", "ran") +
      line("M5 17V20Q5 25 10 25H13", "next") +
      `<circle cx="15" cy="9" r="3" fill="var(--ran)"/>` +
      tip(25, "next"),
    two: text + line("M4 9h9", "ran") + tip(9, "ran") + line("M4 25h9", "next") + tip(25, "next"),
    box: text + frame(9, 26, "ran") + frame(25, 22, "next"),
    band: fill(9, "ranbg") + fill(25, "nextbg") + text,
    trail:
      fill(3, "ranbg", 0.4) +
      fill(14, "ranbg") +
      fill(27, "nextbg") +
      bar(4, 16) +
      bar(14, 12) +
      bar(27, 14) +
      line("M4 27h9", "next") +
      tip(27, "next"),
    spot:
      `<g opacity=".3">${bar(3, 16)}${bar(31, 18)}</g>` +
      bar(12, 12, "ink") +
      bar(22, 15, "ink") +
      line("M15 12H10Q5 12 5 17", "ran") +
      line("M5 17Q5 22 10 22H13", "next") +
      `<circle cx="15" cy="12" r="2.6" fill="var(--ran)"/>` +
      tip(22, "next"),
  };
  menu.innerHTML =
    MARKS.map(
      ([id, name, about]) =>
        `<label><input type="radio" name="mark" value="${id}"><svg viewBox="0 0 48 34" width="48" height="34" aria-hidden="true">${art[id]}</svg><span>${name}<small>${about}</small></span></label>`,
    ).join("") +
    `<label class="glide"><input type="checkbox" id="glide"><span>Glide between lines<small></small></span></label>`;
  const open = (on) => {
      menu.hidden = !on;
      b.setAttribute("aria-expanded", on);
      if (on) menu.querySelector(":checked").focus({ preventScroll: true });
    },
    g = $("#glide"),
    saved = store.get("mark"),
    radios = [...menu.querySelectorAll("[name=mark]")];
  const still = () => {
    g.disabled = flow.calm.matches;
    g.checked = !g.disabled && store.get("glide") !== "0";
    menu.querySelector(".glide small").textContent = g.disabled ? "Off, because your system asks for less motion" : "";
  };
  still();
  flow.calm.addEventListener("change", still);
  (radios.find((r) => r.value === saved) || radios[0]).checked = true;
  /* the button shows the style in use; its spoken name also says what the button is for */
  const apply = () => {
    const id = menu.querySelector("[name=mark]:checked").value,
      name = MARKS.find((m) => m[0] === id)[1];
    b.innerHTML = `<svg viewBox="0 0 48 34" width="27" height="19" aria-hidden="true">${art[id]}</svg><span>${name}</span>`;
    b.setAttribute("aria-label", "Arrow style: " + name);
    flow.set(id, g.checked);
  };
  apply();
  menu.onchange = (e) => {
    if (e.target === g) store.set("glide", g.checked ? "1" : "0");
    else store.set("mark", e.target.value);
    apply();
  };
  const done = () => {
      open(false);
      b.focus({ preventScroll: true });
    },
    style = (e) => e.target.name === "mark";
  menu.addEventListener("click", (e) => {
    if (e.target.tagName !== "INPUT" && e.target.closest("label:not(.glide)")) setTimeout(done);
  }); // a real click lands on the label; the arrow keys click the radio button itself
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && style(e)) {
      e.preventDefault();
      done();
    }
  });
  menu.addEventListener("keyup", (e) => {
    if (e.key === " " && style(e)) done();
  });
  b.onclick = () => open(menu.hidden);
  addEventListener("pointerdown", (e) => {
    if (!menu.hidden && !e.target.closest(".pick")) open(false);
  });
  $(".pick").addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.hidden) {
      e.stopPropagation();
      open(false);
      b.focus();
    }
  });
  $(".pick").addEventListener("focusout", (e) => {
    if (e.relatedTarget && !e.relatedTarget.closest(".pick")) open(false);
  });
}
/* The sun and moon button. The page follows the viewer's theme until the reader picks the other one; picking the viewer's own theme again goes back to following it. */
{
  const page = document.documentElement,
    system = matchMedia("(prefers-color-scheme: dark)"),
    b = $("#theme");
  const given = () =>
      /^(light|dark)$/.test(page.dataset.theme) ? page.dataset.theme : system.matches ? "dark" : "light",
    shown = () => page.dataset.look || given(),
    other = () => (shown() === "dark" ? "light" : "dark");
  const show = () => {
    b.classList.toggle("dark", shown() === "dark");
    b.title = `Switch to ${other()} theme`;
    b.setAttribute("aria-label", b.title);
  };
  b.onclick = () => {
    const to = other();
    if (to === given()) delete page.dataset.look;
    else page.dataset.look = to;
    store.set("theme", page.dataset.look || "");
    show();
  };
  system.addEventListener("change", show);
  new MutationObserver(show).observe(page, { attributeFilter: ["data-theme"] });
  show();
}
$("#play").onclick = play;
$("#speed").value = [...$("#speed").options].some((o) => o.value === store.get("speed")) ? store.get("speed") : "2";
$("#speed").onchange = (e) => store.set("speed", e.target.value);
$("#help").onclick = () => {
  $("#bug").replaceChildren(bugLink("Report a bug"));
  $("#about").showModal();
};
$("#version").textContent = VERSION;
$("#source").href = REPO;
$("#shut").onclick = () => $("#about").close();
$("#about").onclick = (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close();
};
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    return run();
  }
  if (e.key === "Escape") $("#peek").hidden = true;
  if (
    !T ||
    $("#about").open ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    (/^(TEXTAREA|INPUT|SELECT)$/.test(e.target.tagName) && e.target.id !== "sl") ||
    e.target.id === "split" ||
    e.target.id === "tall" ||
    e.target.classList?.contains("bd")
  )
    return;
  if (e.key === " " && !e.target.closest?.("button,a,summary,label")) {
    e.preventDefault();
    return play();
  }
  const k = e.shiftKey
    ? { ArrowLeft: "pbp", ArrowRight: "nbp" }[e.key]
    : { ArrowLeft: "prev", ArrowRight: "next", Home: "first", End: "last" }[e.key];
  if (k) {
    e.preventDefault();
    move(k);
  }
});
/* ---------- share links: the program, its input and the step, squeezed into the part of the address after #, which browsers never send to a server ---------- */
const MAXLINK = 4e6; // bytes a link may unpack to
async function squeeze(bytes, how) {
  const out = [],
    rd = new Blob([bytes]).stream().pipeThrough(how).getReader();
  let n = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) return new Uint8Array(await new Blob(out).arrayBuffer());
    if ((n += value.length) > MAXLINK) {
      rd.cancel();
      throw new Error("too large");
    }
    out.push(value);
  }
}
async function makeLink() {
  const d = { l: lang, c: code.value };
  if (typed.length) d.i = typed.map((l) => l + "\n").join("");
  if (ended) d.e = 1;
  if (T && !$("#stage").classList.contains("old")) d.s = at;
  if (cap !== STEPS) d.m = cap;
  const raw = new TextEncoder().encode(JSON.stringify(d));
  if (raw.length > MAXLINK) throw new Error("too large");
  const b = await squeeze(raw, new CompressionStream("deflate-raw"));
  let s = "";
  for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768));
  return (
    location.origin + location.pathname + "#s=" + btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  );
}
/* Returns what a link holds, or null when it is damaged. Nothing in it is trusted: each part is checked. */
async function readLink(s) {
  try {
    const b = await squeeze(
        Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)),
        new DecompressionStream("deflate-raw"),
      ),
      d = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(b));
    if (!/^(c|python)$/.test(d.l) || typeof d.c !== "string") return null;
    return {
      l: d.l,
      c: d.c.replace(/\r\n?/g, "\n"),
      i: typeof d.i === "string" ? d.i.replace(/\r\n?/g, "\n") : "",
      e: d.e === 1,
      s: Number.isInteger(d.s) ? d.s : 0,
      m: Number.isInteger(d.m) ? clamp(d.m, 10, MOST) : STEPS,
    };
  } catch {
    return null;
  }
}
async function openLink() {
  const m = /^#s=([\w-]+)$/.exec(location.hash);
  if (!m) return false;
  const d = await readLink(m[1]);
  history.replaceState(null, "", location.pathname + location.search); // so a reload keeps later edits instead of bringing the link back
  if (!d) {
    tell(["p", "bad", "This share link is damaged or was cut short. Ask for it again."]);
    return true;
  }
  job?.cancel?.();
  if (d.l !== lang) setLang(d.l);
  keep(code.value, d.c);
  code.value = d.c;
  edited();
  stops[lang] = new Set();
  store.set("stops." + lang, "");
  ed.scrollTop = 0;
  paint();
  clear();
  cap = d.m;
  hello = store.get("met") ? "link" : "link-fresh";
  store.set("met", "1");
  const start = () => run(true, { given: { typed: lines(d.i), ended: d.e }, to: d.s });
  job ? (next = start) : await start();
  return true;
}
addEventListener("hashchange", openLink);
{
  const b = $("#share"),
    box = $("#sharebox"),
    field = $("#link"),
    say = (t) => {
      $("#shared").textContent = t;
    },
    shut = () => {
      box.hidden = true;
      b.setAttribute("aria-expanded", "false");
    };
  $("#shareit").hidden = !("CompressionStream" in self);
  b.onclick = async () => {
    if (!box.hidden) return shut();
    let url;
    try {
      url = await makeLink();
    } catch {
      url = "";
    }
    box.hidden = false;
    b.setAttribute("aria-expanded", "true");
    field.hidden = !url;
    if (!url) return say("This code is too large for a link. Send the file instead.");
    field.value = url;
    field.focus();
    field.select();
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {}
    say(
      `${ok ? "Copied." : "Copy this link."} It opens this code${typed.length ? " and its input" : ""}${T && !$("#stage").classList.contains("old") ? ` at step ${num(at + 1)}` : ""}. The code is in the link itself and is not stored anywhere.${url.length > 8000 ? ` At ${num(url.length)} characters, some chat apps will cut it short.` : ""}`,
    );
  };
  addEventListener("pointerdown", (e) => {
    if (!box.hidden && !e.target.closest("#shareit")) shut();
  });
  $("#shareit").addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !box.hidden) {
      e.stopPropagation();
      shut();
      b.focus();
    }
  });
}

/* the divider between code and memory */
const split = $("#split"),
  setSplit = (p) => {
    p = clamp(p, 20, 75);
    $("#left").style.width = p + "%";
    store.set("split", p);
  };
if (+store.get("split", 0)) setSplit(+store.get("split"));
split.onpointerdown = (e) => {
  split.setPointerCapture(e.pointerId);
  split.onpointermove = (m) => setSplit(((m.clientX - 12) / (innerWidth - 24)) * 100);
};
split.onpointerup = split.onpointercancel = () => (split.onpointermove = null);
split.onkeydown = (e) => {
  const d = { ArrowLeft: -3, ArrowRight: 3 }[e.key];
  if (d) {
    e.preventDefault();
    setSplit(($("#left").offsetWidth / (innerWidth - 24)) * 100 + d);
  }
};
split.ondblclick = () => {
  $("#left").style.width = "";
  store.set("split", "");
};
/* the divider between code and output: the size is a height in pixels, and the code always keeps some room */
const tall = $("#tall"),
  io = $(".io"),
  setTall = (h) => {
    h = Math.round(clamp(h, 72, Math.max(72, io.offsetHeight + ed.offsetHeight - 130)));
    io.style.setProperty("--out", h + "px");
    store.set("out", h);
  };
if (+store.get("out", 0)) io.style.setProperty("--out", clamp(+store.get("out"), 72, 4000) + "px");
tall.onpointerdown = (e) => {
  const from = io.offsetHeight + e.clientY;
  tall.setPointerCapture(e.pointerId);
  tall.onpointermove = (m) => setTall(from - m.clientY);
};
tall.onpointerup = tall.onpointercancel = () => (tall.onpointermove = null);
tall.onkeydown = (e) => {
  const d = { ArrowUp: 18, ArrowDown: -18 }[e.key];
  if (d) {
    e.preventDefault();
    setTall(io.offsetHeight + d);
  }
};
tall.ondblclick = () => {
  io.style.removeProperty("--out");
  store.set("out", "");
};
addEventListener("error", (e) => {
  if (e.message && !/ResizeObserver/.test(e.message))
    tell(["p", "bad", `Stepframe hit a problem (${e.message}). Reload the page to carry on; your code is saved.`]);
});

function measure() {
  const p = el("div", "g"),
    c = el("span", "", "0".repeat(100));
  p.style.cssText = "position:absolute;visibility:hidden";
  p.append(c);
  document.body.append(p);
  CH = c.getBoundingClientRect().width / 100 || 7.8;
  p.remove();
  LH = parseFloat(getComputedStyle(ed).lineHeight) || 20;
}
measure();
let lastW = 0,
  resized = 0;
new ResizeObserver(() => {
  const w = $("#view").clientWidth;
  if (w === lastW) return;
  lastW = w;
  clearTimeout(resized);
  resized = setTimeout(() => {
    changes = [];
    draw();
  }, 60);
}).observe($("#view"));
new ResizeObserver(paintView).observe(ed);
document.fonts?.ready.then(() => {
  measure();
  paint();
  draw();
});
const fresh = store.get("code.c") == null && store.get("lang") == null;
setLang(store.get("lang") === "python" ? "python" : "c");
/* A first visit opens on an example that has already run, just before it adds to its list, so Play has something to show. */
openLink().then((opened) => {
  if (opened) return;
  if (fresh) {
    hello = "fresh";
    store.set("met", "1");
    run(true).then(() => {
      if (T) go(T.steps.length - 12);
    });
  }
});
