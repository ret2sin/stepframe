/* The panel for one value: what it is now, and every step at which it changed.
   A place says where a value lives, in a way that holds for the whole run: the number of a call and a name, a heap block and an offset,
   or an object and a key. at(step) reads that place at any step. Everything here is worked out when a value is clicked, not before. */
let look = null; // the open panel: {place, all, box, ...}

/* ---------- C: a place is {c: call} or {g: 1} or {h: heap block}, with an address, an offset and a type ---------- */
function regionAt(p, s) {
  if (p.h != null) {
    const b = s.h.find((b) => b[0] === p.h);
    return b ? { a: b[1], s: b[2], m: b[4], heap: 1 } : null;
  }
  const find = (vs) => vs?.find((x) => x[1] === p.a && x[0] === p.n);
  let x = null;
  if (p.g) x = find(s.g);
  else if (p.fixed) for (const f of s.f) x ??= find(f.v);
  else {
    const f = s.f.find((f) => f.c === p.c);
    if (f && p.saved) return { a: f.fp, s: 16, m: f.s };
    x = f && find(f.v);
  }
  return x ? { a: x[1], s: T.types[x[2]].s, m: x[3] } : null;
}
/* true when n bytes, and which of them are set, are the same in two recordings of one region */
function equal(a, b, off, n) {
  if (a.m === b.m) return true;
  if (a.m < 0 || b.m < 0) return false;
  const A = T.lists[a.m],
    B = T.lists[b.m];
  for (let k = off >> 8; k << 8 < off + n; k++) {
    if (!(k & 63) && A[k >> 6] === B[k >> 6]) {
      k += 63;
      continue;
    }
    const i = chunkId(a.m, k),
      j = chunkId(b.m, k);
    if (i === j) continue;
    if (i < 0 || j < 0) return false;
    const x = T.chunks[i],
      y = T.chunks[j],
      h = y.length / 2,
      from = Math.max(0, off - (k << 8)),
      to = Math.min(h, off + n - (k << 8));
    for (let q = from; q < to; q++) if (x[q] !== y[q] || x[x.length / 2 + q] !== y[h + q]) return false;
  }
  return true;
}
/* what a pointer leads to, in a few words */
function pointee(p, s, u) {
  const a = addrOf(u),
    e = T.types[T.types[p.t].t];
  if (!e?.s || mode === "addr") return null;
  const hit =
    regions(s).find((r) => a >= r.a && a < r.a + r.s) ||
    s.h.filter((b) => !b[3] && a >= b[1] && a < b[1] + b[2]).map((b) => ({ a: b[1], s: b[2], m: b[4] }))[0];
  if (!hit || a - hit.a + e.s > hit.s) return null;
  const v = brief(T.types[p.t].t, hit, a - hit.a);
  return "to " + (v.s === "{…}" ? v.full : v.s);
}
function historyC(p) {
  const n = p.saved ? 8 : size(p.t, p.f),
    out = [];
  let last = null;
  T.steps.forEach((s, i) => {
    const r = regionAt(p, s);
    if (!r) return;
    if (last && equal(last, r, p.off, n)) return void (last = r);
    const same = last && p.f?.[2] && scalar(p.t, last, p.off, p.f).s === scalar(p.t, r, p.off, p.f).s; // a neighbour in the same byte changed
    last = r;
    if (!same) out.push(i);
  });
  /* a variable starts out with nothing in it, which is not a value */
  const r = out.length > 1 && n <= 4096 && regionAt(p, T.steps[out[0]]);
  if (r && !read(r, p.off, n, 1)?.includes(1)) out.shift();
  return out;
}
function textC(p, i) {
  const s = T.steps[i],
    r = regionAt(p, s);
  if (!r) return null;
  if (p.saved) return { s: hex(big(read(r, p.off, 8))) };
  const v = brief(p.t, r, p.off, p.f);
  if (v.un) return { s: v.s === "?" ? "not set" : v.s, full: v.full };
  return v.p && v.s.startsWith("0x") ? { ...v, s: pointee(p, s, read(r, p.off, 8)) ?? v.s } : v;
}

/* ---------- Python: a place is {c: call, n: name} or {id: object, k: index, key or field} ---------- */
const where = new Map(); // object ids in each part of the heap that was looked through
function indexAt(id, s) {
  for (const h of s.h) {
    let m = where.get(h);
    if (!m) {
      where.set(h, (m = new Map()));
      const t = T.heaps[h];
      for (let k = 0; k < t.length; k += 2) m.set(t[k], t[k + 1]);
    }
    const n = m.get(id);
    if (n != null) return n;
  }
}
const nodeAt = (id, s) => T.nodes[indexAt(id, s)];
/* the raw value at a place, or undefined when the place does not exist at this step */
function rawAt(p, s) {
  if (p.id == null) {
    const f = s.f.map((i) => T.frames[i]).find((f) => f.c === p.c);
    return f?.v?.find((v) => v[0] === p.n)?.[1];
  }
  const n = nodeAt(p.id, s);
  if (!n?.c || n.t !== p.t) return;
  if (n.k === "seq" || n.k === "grid") return T.chunks[n.c[p.k >> 6]]?.[p.k & 63];
  for (const c of n.c) for (const q of T.chunks[c]) if (JSON.stringify(q[0]) === p.k) return q[1];
}
function shortPy(v, s, deep) {
  if (typeof v !== "number") return v[1];
  const n = nodeAt(v, s);
  if (!n) return "…";
  if (n.k === "repr") return n.v;
  if (n.k === "grid" && (deep || n.h.length !== 1)) return `${n.t}(${shapeOf(n)})`;
  if (deep) return n.k === "seq" && !n.n ? "[]" : n.t;
  const items = [];
  for (const c of n.c || [])
    for (const q of T.chunks[c]) {
      if (items.length > 4) break;
      if (n.k === "seq" || n.k === "grid") items.push(shortPy(q, s, 1));
      else {
        const k = shortPy(q[0], s, 1);
        items.push(
          n.k === "dict" ? `${k}: ${shortPy(q[1], s, 1)}` : `${k.replace(/^['"]|['"]$/g, "")}=${shortPy(q[1], s, 1)}`,
        );
      }
    }
  const inner = items.slice(0, 4).join(", ") + (n.n > 4 || items.length > 4 ? ", …" : "");
  return n.k === "seq"
    ? { tuple: `(${inner})`, set: `{${inner}}` }[n.b] || (n.b === "list" ? `[${inner}]` : `${n.t}(${inner})`)
    : n.k === "dict"
      ? `{${inner}}`
      : `${n.t}(${inner})`;
}
function historyPy(p) {
  const out = [];
  let last;
  T.steps.forEach((s, i) => {
    const v = rawAt(p, s);
    if (v === undefined) return;
    const t = JSON.stringify(v) + (typeof v === "number" ? ":" + indexAt(v, s) : ""); // a list that changes is a change of the name that holds it
    if (t !== last) out.push(i);
    last = t;
  });
  return out;
}
/* An object's id can be used again after the object is gone, so only the unbroken stretch around the current step counts. */
function lifetime(p, all) {
  if (p.id == null) return all;
  const here = (i) => nodeAt(p.id, T.steps[i])?.t === p.t;
  let a = at,
    b = at;
  while (a > 0 && here(a - 1)) a--;
  while (b < T.steps.length - 1 && here(b + 1)) b++;
  const inside = all.filter((i) => i >= a && i <= b);
  if (inside[0] !== a && rawAt(p, T.steps[a]) !== undefined) inside.unshift(a);
  return inside;
}

/* ---------- the panel ---------- */
function openLook(cell) {
  const k = $("#peek"),
    head = el("div", "now"),
    text = el("pre", ""),
    said = el("p", "said"),
    chips = el("div", "chips"),
    back = el("button", "", "Previous change"),
    on = el("button", "", "Next change"),
    shut = el("button", "close", "Close"),
    place = cell.place;
  back.onclick = () => back.to != null && go(back.to);
  on.onclick = () => on.to != null && go(on.to);
  shut.onclick = closeLook;
  head.append(text, shut);
  k.replaceChildren(head);
  look = { place, title: cell.title, text, said, chips, back, on };
  if (place) {
    const row = el("div", "moves");
    row.append(said, back, on);
    k.append(row, chips);
  }
  k.hidden = false;
  k.scrollTop = 0;
  showLook();
}
function closeLook() {
  look = null;
  $("#peek").hidden = true;
}
/* Fills the panel for the current step. The buttons stay the same elements, so the keyboard focus is not lost on the way. */
function showLook() {
  const L = look,
    p = L?.place;
  if (!L) return;
  if (!p) {
    L.text.textContent = L.title;
    return;
  }
  const c = T.lang === "c",
    read = (i) =>
      c ? textC(p, i) : rawAt(p, T.steps[i]) === undefined ? null : { s: shortPy(rawAt(p, T.steps[i]), T.steps[i]) };
  L.all ??= c ? historyC(p) : lifetime(p, historyPy(p));
  const all = L.all,
    v = read(at),
    d = c && !p.saved ? T.types[p.t] : null,
    r = c && regionAt(p, T.steps[at]);
  L.text.textContent = !v
    ? `${p.name} does not exist at this step`
    : `${p.name} = ${c && !p.saved ? long(p, r, v) : v.s}` +
      (d ? `\n${d.n}, ${p.f?.[2] ? `${p.f[2]} bits` : plural(d.s, "byte")} at ${hex(r.a + p.off)}` : "");
  const k = v ? all.findLastIndex((i) => i <= at) : -1,
    near =
      k < 0
        ? Math.max(
            0,
            all.findLastIndex((i) => i <= at),
          )
        : k;
  const before = all.findLast((i) => i < at),
    after = all.find((i) => i > at);
  for (const [b, to] of [
    [L.back, before],
    [L.on, after],
  ]) {
    b.to = to;
    b.setAttribute("aria-disabled", to == null);
  }
  const times = all.length - 1;
  L.said.textContent =
    times > 0
      ? `Changed ${times === 1 ? "once" : `${num(times)} times`}${p.c != null && !p.all ? " in this call" : ""}`
      : `Never changes${p.c != null && !p.all ? " in this call" : ""}`;
  /* the nearest few values, with the current one among them */
  const most = 9,
    from = clamp(near - 4, 0, Math.max(0, all.length - most)),
    some = all.slice(from, from + most),
    list = [];
  if (from) list.push(el("span", "more", `${num(from)} before`));
  for (const i of some) {
    const b = el("button", i === all[k] ? "on" : ""),
      t = read(i)?.s ?? "";
    b.append(el("b", "", t.length > 30 ? t.slice(0, 29) + "…" : t), el("i", "", `step ${num(i + 1)}`));
    b.title = t;
    if (i === all[k]) b.setAttribute("aria-current", "true");
    b.onclick = () => go(i);
    list.push(b);
  }
  const rest = all.length - from - some.length;
  if (rest) list.push(el("span", "more", `${num(rest)} after`));
  const held = [...L.chips.children].indexOf(document.activeElement);
  L.chips.replaceChildren(...list);
  if (held >= 0) (L.chips.querySelector(".on") || L.chips.querySelector("button"))?.focus({ preventScroll: true });
}
/* The whole value, for the first line of the panel */
function long(p, r, v) {
  const q = brief(p.t, r, p.off, p.f);
  return (q.full ?? q.s) + (v.s.startsWith("to ") ? ", " + v.s : "");
}

/* ---------- picking a value with the keyboard, while the memory view has the focus ---------- */
let picked = null; // the place of the value that is picked
const placed = () => [...$$("#stage .v,#stage .cell")].filter((x) => x.place),
  placeKey = (p) => JSON.stringify({ ...p, f: undefined });
function pick(x) {
  for (const o of $$(".here")) o.classList.remove("here");
  picked = x.place;
  x.classList.add("here");
  x.scrollIntoView({ block: "nearest", inline: "nearest" });
  $("#say").textContent = x.title.split("\n")[0];
}
function pickOff() {
  picked = null;
  for (const o of $$(".here")) o.classList.remove("here");
}
/* after a step the drawing is new, so the same value is looked up again */
function pickAgain() {
  if (!picked) return;
  const k = placeKey(picked);
  placed()
    .find((x) => placeKey(x.place) === k)
    ?.classList.add("here");
}
function pickKeys(e) {
  if (e.target !== e.currentTarget || !T || e.ctrlKey || e.metaKey || e.altKey) return;
  const all = placed(),
    i = all.findIndex((x) => x.classList.contains("here")),
    step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (e.key === "Enter" && all.length) {
    e.preventDefault();
    i < 0 ? pick(all[0]) : openLook(all[i]);
  } else if (step && picked) {
    e.preventDefault();
    if (all.length) pick(all[clamp(i + step, 0, all.length - 1)]);
  }
}
