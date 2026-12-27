/* Stepframe: where each heap object goes, and how the arrows run. A script of its own, loaded before app.js.
   Objects are placed by the shape of the data: what a link leads to stands to the right of it. So a linked list is a row, a tree
   branches out from its root, and the chains of a hash table are rows beside it.
   The whole run is known before it is shown, so an object gets its place from the first link that ever leads to it, even before that
   link is made. That keeps the boxes still while the program changes the arrows between them. */

/* ---------- the links between heap objects ---------- */
/* Fields that usually lead back to where a chain came from. Others are found by how the program uses them. */
const BACK =
  /^_*(p|prv|prev|previous|prior|pred|predecessor|bk|back|backward|blink|parent|par|up)_*$|^_*(prev|previous|parent|bk)_|_(prev|previous|parent)_*$/i;
const KIN = /^_*(next|nxt|left|right|child|prev|previous|parent|fd|bk)_*$/i; // keys that make a chain or a tree out of plain dicts
let S = null; // what is known about the links of this run

/* The pointers inside a C heap block, as [field, address]. Blocks with the same contents share the answer. */
function pointersIn(b) {
  const w = M.block.get(b[0]);
  if (w == null || b[3] || !hasPtr(w)) return [];
  const key = b[4] + ":" + w + ":" + b[2],
    got = S.raw.get(key);
  if (got) return got;
  const out = [],
    r = { a: b[1], m: b[4], s: b[2] },
    z = T.types[w].s,
    walk = (t, off, name) => {
      const d = T.types[t];
      if (out.length >= 256 || !hasPtr(t)) return;
      if (d.k === "ptr") {
        const u = !blank(r, off, 8) && read(r, off, 8),
          a = u && addrOf(u);
        if (a) out.push([name, a]);
      } else if (d.k === "arr") for (let i = 0; i < Math.min(d.c, 256); i++) walk(d.t, off + i * T.types[d.t].s, name);
      else for (const f of d.f || []) walk(f[3], off + f[1] / 8, f[0] || name);
    };
  for (let i = 0; i < Math.min(256, Math.floor(b[2] / z)); i++) walk(w, i * z, "");
  S.raw.set(key, out);
  return out;
}
/* The links of each heap object at one step: Map of id to [field, id it leads to, same kind of object]. `kind` says what an object is. */
function linksC(s) {
  const hs = byAddress(s),
    links = new Map(),
    kind = (b) => {
      const w = M.block.get(b[0]);
      return w != null && T.types[w].f && Math.floor(b[2] / T.types[w].s) === 1 ? "c" + w : "";
    };
  for (const b of s.h) {
    const out = [],
      k = kind(b);
    for (const [name, a] of pointersIn(b)) {
      const t = blockAt(hs, a);
      if (t && !t[3] && t !== b) out.push([name, t[0], !!k && kind(t) === k]);
    }
    links.set(b[0], out);
    S.kind.set(b[0], k);
  }
  return links;
}
function linksPython(heap) {
  const links = new Map(),
    type = (id) => T.nodes[heap.get(id)];
  for (const [id, v] of heap) {
    const n = T.nodes[v];
    let raw = S.raw.get(v);
    if (!raw) {
      raw = [];
      for (const c of n.c || [])
        for (const q of T.chunks[c]) {
          if (raw.length >= 256) break;
          if (n.k === "grid") continue;
          const to = n.k === "seq" ? q : q[1];
          if (typeof to === "number")
            raw.push([n.k === "seq" ? "" : typeof q[0] === "number" ? "" : q[0][1].replace(/^['"]|['"]$/g, ""), to]);
        }
      S.raw.set(v, raw);
    }
    links.set(
      id,
      raw
        .filter(([, to]) => to !== id && heap.has(to))
        .map(([name, to]) => {
          const t = type(to);
          return [name, to, n.k === t.k && (n.k === "obj" ? n.t === t.t : n.k === "dict" && KIN.test(name))];
        }),
    );
    S.kind.set(id, n.k === "obj" ? "o" + n.t : n.k === "dict" ? "d" : "");
  }
  return links;
}
const heapAt = (s) => {
  const m = new Map();
  for (const i of s.h) for (let h = T.heaps[i], k = 0; k < h.length; k += 2) m.set(h[k], h[k + 1]);
  return m;
};

/* Reads the run once: which fields lead back, which kinds branch, and the first link that ever led to each object. */
function survey() {
  S = { raw: new Map(), kind: new Map(), back: new Set(), first: new Map(), names: new Map() };
  const last = new Map(),
    now = new Map(),
    events = [],
    used = new Map(),
    pairs = new Map();
  let fuel = 4e6;
  for (let i = 0; i < T.steps.length && fuel > 0; i++) {
    const s = T.steps[i];
    let fresh = false;
    if (T.lang === "c") {
      fuel -= s.h.length;
      for (const b of s.h) {
        const v = b[3] ? -1 : b[4];
        if (last.get(b[0]) !== v) {
          last.set(b[0], v);
          fresh = true;
        }
      }
    } else
      for (const h of s.h)
        if (!last.has(h)) {
          last.set(h, 1);
          fresh = true;
        }
    if (!fresh) continue;
    const links = T.lang === "c" ? linksC(s) : linksPython(heapAt(s));
    for (const [u, out] of links) {
      const was = now.get(u) || [];
      fuel -= out.length + 1;
      now.set(u, out);
      out.forEach(([name, v, same], k) => {
        if (was[k]?.[1] === v && was[k][0] === name) return;
        if (was.some((w) => w[1] === v && w[0] === name)) return;
        events.push([u, name, v, same, i, k]);
      });
    }
    /* how often each field is answered by another one. Turning a tree does that for a moment, a chain does it all the time. */
    for (const [u, out] of links)
      for (const [name, v, same] of out) {
        if (!same) continue;
        used.set(name, (used.get(name) || 0) + 1);
        for (const [other, to, kin] of links.get(v) || []) {
          fuel--;
          if (!kin || to !== u || other <= name) continue;
          const key = name + "\n" + other;
          pairs.set(key, (pairs.get(key) || 0) + 1);
        }
      }
  }
  for (const name of used.keys()) if (BACK.test(name)) S.back.add(name);
  /* two fields that nearly always answer each other are the two directions of one chain */
  for (const [key, n] of pairs) {
    const [f, g] = key.split("\n");
    if (S.back.has(f) || S.back.has(g) || n < 2 || n < 0.6 * Math.min(used.get(f), used.get(g))) continue;
    const many = (x) => [...pairs.keys()].filter((k) => k.split("\n").includes(x)).length;
    S.back.add(many(f) > many(g) || /^_*l(eft)?_*$/i.test(f) ? f : g);
  }
  const above = (v) => S.first.get(v)?.[0]?.[0] ?? S.first.get(v)?.[1]?.[0];
  for (const [u, name, v, same, i, k] of events) {
    if (same) {
      if (S.back.has(name)) continue;
      const t = S.kind.get(u);
      if (!S.names.has(t)) S.names.set(t, new Set());
      S.names.get(t).add(name);
    }
    const f = S.first.get(v) || [null, null],
      slot = same ? 0 : 1;
    if (f[slot]) continue;
    let q = u;
    for (let n = 0; q != null && q !== v && n < 5000; n++) q = above(q);
    if (q === v) continue;
    f[slot] = [u, i, k];
    S.first.set(v, f);
  }
}

/* ---------- which object stands beside which ---------- */
/* ids are in reading order. Returns the children of each object, and the objects that nothing leads to. */
function family(ids, links) {
  const here = new Set(ids),
    up = new Map(),
    into = new Map(ids.map((id) => [id, []])),
    branches = (id) => S.names.get(S.kind.get(id))?.size > 1,
    loops = (v, u) => {
      for (let q = u; q != null; q = up.get(q)?.[0]) if (q === v) return true;
      return false;
    };
  for (const u of ids)
    links
      .get(u)
      ?.forEach(([name, v, same], k) => here.has(v) && !(same && S.back.has(name)) && into.get(v).push([u, k, same]));
  for (const v of ids)
    for (const f of S.first.get(v) || [])
      if (f && here.has(f[0]) && !loops(v, f[0])) {
        up.set(v, [f[0], f[2], f === S.first.get(v)[0], f[1]]);
        break;
      }
  for (let pass = 0, moved = true; moved && pass < 5; pass++) {
    moved = false;
    for (const v of ids) {
      const now = into.get(v),
        u = up.get(v),
        still = u && now.find((e) => e[0] === u[0]);
      if (still && (still[2] || !now.some((e) => e[2]))) {
        u[1] = still[1];
        continue;
      }
      const next = [...now.filter((e) => e[2]), ...now.filter((e) => !e[2])].find((e) => !loops(v, e[0]));
      if (next && next[0] !== u?.[0]) {
        up.set(v, [...next, 0]);
        moved = true;
      } else if (u && !now.length && branches(v) && u[3] <= at) {
        up.delete(v); // the root of a tree that has just been turned
        moved = true;
      }
    }
  }
  const kids = new Map(ids.map((id) => [id, []]));
  for (const v of ids) if (up.has(v)) kids.get(up.get(v)[0]).push([up.get(v)[1], v, up.get(v)[2]]);
  for (const k of kids.values()) k.sort((a, b) => a[0] - b[0]);
  return { kids, roots: ids.filter((id) => !up.has(id)) };
}

const GX = 40,
  GY = 20,
  HANG = 8; // the gaps beside, between and under objects
/* Gives every object a place. size: Map of id to [width, height]. room: the width there is. tall: about how much height is in sight. */
function arrange(ids, links, size, room, tall) {
  const { kids, roots } = family(ids, links),
    spot = new Map(),
    shift = (list, dx, dy) => {
      for (const id of list) {
        const p = spot.get(id);
        spot.set(id, [p[0] + dx, p[1] + dy]);
      }
    };
  /* places v and all that hangs on it, with its corner at x, y. Returns the right edge, the bottom edge and the objects placed. */
  const lay = (v, x, y) => {
    const all = [];
    let cx = x,
      top = y,
      right = x,
      bottom = y;
    for (let node = v; node != null;) {
      const [w, h] = size.get(node),
        mine = kids.get(node),
        kin = mine.filter((k) => k[2]).map((k) => k[1]),
        rest = mine.filter((k) => !k[2]).map((k) => k[1]),
        next = kin.length || S.names.has(S.kind.get(node)) ? kin : rest,
        under = next === rest ? [] : rest;
      const hang = (at) => {
        /* what a link of a chain or tree owns goes under it, so the chain itself stays in one line */
        const put = [node];
        let b = at + h,
          r = cx + w;
        spot.set(node, [cx, at]);
        for (const u of under) {
          const q = lay(u, cx, b + HANG);
          put.push(...q.all);
          b = q.bottom;
          r = Math.max(r, q.right);
        }
        return { put, b, r };
      };
      if (cx > x && cx + Math.max(w, ...under.map((u) => size.get(u)[0])) > room) {
        cx = x;
        top = bottom + GY;
      }
      const own = hang(top);
      all.push(...own.put);
      right = Math.max(right, own.r);
      bottom = Math.max(bottom, own.b);
      node = null;
      if (next.length === 1) {
        node = next[0];
        cx = own.r + GX;
      } else if (next.length) {
        const leaf = next.every((k) => !kids.get(k).length),
          most = Math.max(...next.map((k) => size.get(k)[0]));
        let bx = own.r + GX,
          by = top;
        const below = bx + most > room;
        if (below) {
          bx = x + 28 + most <= room ? x + 28 : x;
          by = bottom + GY;
        }
        let ends = by;
        if (leaf && next.length > 7) {
          let ax = bx,
            line = by;
          for (const k of next) {
            const [kw, kh] = size.get(k);
            if (ax > bx && ax + kw > room) {
              ax = bx;
              line = ends + GY;
            }
            spot.set(k, [ax, line]);
            all.push(k);
            right = Math.max(right, ax + kw);
            ends = Math.max(ends, line + kh);
            ax += kw + GX;
          }
        } else
          for (const k of next) {
            const q = lay(k, bx, by);
            all.push(...q.all);
            right = Math.max(right, q.right);
            ends = q.bottom;
            by = q.bottom + GY;
          }
        bottom = Math.max(bottom, ends);
      }
    }
    return { all, right, bottom };
  };
  const parts = roots.map((r) => lay(r, 0, 0));
  /* one under the other while that fits, so the arrows from the variables run straight across; else side by side as well */
  if (parts.reduce((a, q) => a + q.bottom + GY, 0) > tall * 1.8) S.dense = true;
  let x = 0,
    y = 0,
    line = 0,
    wide = 0;
  for (const q of parts) {
    if (x && (!S.dense || x + q.right > room)) {
      x = 0;
      y = line + GY;
    }
    shift(q.all, x, y);
    wide = Math.max(wide, x + q.right);
    line = Math.max(line, y + q.bottom);
    x += q.right + GX;
  }
  return { spot, wide, high: line };
}
/* Places the drawn objects. Each is {id, el}; the ones without an id go last. */
function place(H, objs, links, room, tall) {
  const size = new Map();
  S.wide ||= new Map();
  H.style.width = room + "px"; // so that every object is measured with all the room it can have
  /* objects of one kind get one width, so that they line up and a longer number does not push the others */
  const boxes = objs.map((o) => [o, S.kind.get(o.id) && o.el.querySelector(":scope>.st"), 0]);
  for (const q of boxes) if (q[1]) q[2] = q[1].offsetWidth;
  for (const [o, , w] of boxes) {
    const k = mode + S.kind.get(o.id);
    if (w > (S.wide.get(k) || 0)) S.wide.set(k, w);
  }
  for (const [o, b] of boxes) if (b) b.style.minWidth = Math.min(room, S.wide.get(mode + S.kind.get(o.id))) + "px";
  objs.forEach((o, i) => size.set(o.id ?? "x" + i, [Math.ceil(o.el.offsetWidth), Math.ceil(o.el.offsetHeight)]));
  const list = objs.map((o, i) => o.id ?? "x" + i),
    { spot, wide, high } = arrange(list, links, size, room, tall),
    old = S.spot,
    moved = [];
  S.spot = new Map();
  objs.forEach((o, i) => {
    const [x, y] = spot.get(list[i]);
    o.el.style.left = x + "px";
    o.el.style.top = y + "px";
    if (o.id == null) return;
    S.spot.set(o.id, [x, y]);
    const p = old?.get(o.id);
    if (p && (Math.abs(p[0] - x) > 1 || Math.abs(p[1] - y) > 1)) moved.push([o.el, p[0] - x, p[1] - y]);
  });
  H.style.width = wide + "px";
  H.style.height = high + "px";
  return moved;
}

/* ---------- arrows ---------- */
/* Prefer the thing that matches the pointer's type (a Node * points at the whole Node), then the smallest. */
const rank = (c, q) =>
  (c.row === q.ts ? 0 : 1e12) + (!c.ag === !q.ag ? 0 : 1e9) + c.row * 1e3 + Math.min(999, c.s / c.row);
/* Finds a way from one point to another along the gaps between the boxes: the shortest one, where every corner counts as extra length.
   Each target has its own lane in a gap, so arrows to different things stay apart and arrows to the same thing join.
   starts: [x, direction, extra] for each way out. ends: [x, extra, side] for each way into the target. Returns the corners, or null when there is no way through. */
const CORNER = 34;
function route(boxes, wide, starts, y1, ends, y2, lane) {
  const dx = 8 + 5 * lane,
    dy = 4 + 5 * lane,
    order = (a) => [...new Set(a.map(Math.round))].sort((p, q) => p - q),
    xs = order([
      ...starts.map((s) => s[0]),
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
  for (const [x, d, extra] of starts) {
    const k = (ys.indexOf(Math.round(y1)) * W + xs.indexOf(Math.round(x))) * 4 + d;
    cost.set(k, extra);
    put(extra, k);
  }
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
/* Whether a curve, given by its four points, runs over a box on its way: any but the one it ends at, and its own once it has left. */
function through([X, y0, ax, ay, bx, by, x, y], boxes, a, b, left) {
  const near = boxes.filter((o) => o !== a && o !== b);
  for (let i = 0; i <= 40; i++) {
    const t = i / 40,
      u = 1 - t,
      px = u * u * u * X + 3 * u * u * t * ax + 3 * u * t * t * bx + t * t * t * x,
      py = u * u * u * y0 + 3 * u * u * t * ay + 3 * u * t * t * by + t * t * t * y;
    if (near.some((o) => px > o.l - 2 && px < o.r + 2 && py > o.t - 2 && py < o.b + 2)) return true;
    if (py > a.t - 3 && py < a.b + 3 && (left ? px > X + 2 && px < a.r : px > a.l && px < X - 2)) return true;
  }
  return false;
}
/* What a pointer leads to: the drawn thing at that address that fits its type best. */
function aim(q, byId) {
  if (typeof q.to === "string") return byId.get(q.to);
  let t = null;
  for (const c of targets)
    if (c.a != null && q.to >= c.a && q.to < c.a + Math.max(1, c.s) && (!t || rank(c, q) < rank(t, q))) t = c;
  return t;
}
/* An element of an array that a pointer leads to, or null when it leads to something else, or to the array as a whole. */
const element = (q, t) => (t?.cell && !(q.ts > t.size(q.to)) ? t.cell(q.to) : null);
/* Before anything is placed: says beside a pointer which element it leads to, and makes room under the arrays for the arrows.
   Elements are touched from below. Of the arrows that come from the right, the one that goes furthest runs lowest, so none cross. */
function aimAll() {
  const byId = new Map(),
    into = new Map(),
    look = (q, own) => {
      if (typeof q.to === "string") return;
      const e = element(q, aim(q, byId));
      if (!e) return;
      const heap = !!e.g.bd.closest("#hp");
      if (own && !(heap && e.first)) {
        const name = e.g.label(e.i);
        q.el.before(el("span", "at", heap ? name.replace(/^heap\.?/, "") : name));
      }
      if (heap && e.first && q.el.closest("#fr")) return; // comes from the left, straight to the start
      if (e.last) into.set(e.g, (into.get(e.g) || new Map()).set(e.i, e.x * (heap && q.el.closest("#fr") ? 1 : -1)));
    };
  for (const q of sources) look(q, true);
  for (const g of grids) for (const q of g.ptrs) look(q);
  for (const g of grids) {
    const m = into.get(g);
    g.lane = new Map([...(m || [])].sort((a, b) => a[1] - b[1]).map(([i], k) => [i, Math.min(k, 4)]));
    g.room(Math.min(5, m?.size || 0));
  }
}
let wires = []; // the arrows on screen: {parts, cell, from, to}
function arrows() {
  const svg = $("#arrows");
  if (!svg || S.sliding === svg) return; // while boxes slide there is nothing to measure; they are drawn again when it ends
  svg.replaceChildren();
  wires = [];
  const o = $("#stage").getBoundingClientRect(),
    box = (e) => e.getBoundingClientRect(),
    list = [...sources],
    byId = new Map(targets.filter((t) => t.id).map((t) => [t.id, t]));
  for (const g of grids) {
    if (!g.ptrs.length) continue;
    const b = box(g.bd);
    for (const q of g.ptrs) {
      const r = box(q.el);
      if (r.top >= b.top - 4 && r.bottom <= b.bottom + 4 && r.left >= b.left && r.right <= b.right) list.push(q);
    }
  }
  const parts = [...$$("#fr>*,#hp>*")],
    around = parts.length <= 130, // past this it would take too long
    boxes = parts.map((e) => {
      const r = box(e);
      return { e, l: r.left - o.left, r: r.right - o.left, t: r.top - o.top, b: r.bottom - o.top };
    }),
    of = new Map(boxes.map((b) => [b.e, b])),
    whole = (e) => of.get(e.closest("#fr>*,#hp>*")),
    wide = o.width - 3,
    lanes = new Map(),
    rails = new Map();
  let turns = 0;
  for (const q of list.slice(0, 400)) {
    const t = aim(q, byId);
    if (!t) continue;
    const a = box(q.el),
      e = element(q, t),
      mine = whole(q.el);
    let b = t.rect ? t.rect(q.to) : box(t.el);
    if (e && !e.seen) {
      // scrolled out of sight: the arrow stops at the edge of the array
      const g = box(e.g.bd.parentElement);
      b = { top: b.top, bottom: b.bottom, left: g.left, right: g.right };
    }
    if (!mine) continue;
    /* first along the pointer's own row to the edge of its frame or object, then through the gap */
    const home = mine.e.matches(".obj") ? mine.e.lastElementChild : mine.e,
      hb = box(home),
      x1 = (a.left + a.right) / 2 - o.left,
      y1 = (a.top + a.bottom) / 2 - o.top,
      out = Math.max(x1, hb.right - o.left),
      R = b.right - o.left,
      mx = (b.left + b.right) / 2 - o.left,
      T0 = b.top - o.top,
      B0 = b.bottom - o.top,
      its = t.el ? whole(t.el) : boxes.find((c) => mx > c.l && mx < c.r && (T0 + B0) / 2 > c.t && (T0 + B0) / 2 < c.b);
    if (!its) continue;
    /* one into a field stops at the edge of the object, on the row of that field, and does not run over its name */
    const L = (t.el?.matches(".obj .v") ? box(its.e.lastElementChild).left : b.left) - o.left;
    /* an arrow to a whole object may touch it anywhere, so it runs level when it can; one into an object must hit the right place */
    const full = !!t.el && its !== mine && L - its.l < 4 && its.b - B0 < 4,
      head = t.head || (t.ag && t.el) ? T0 + Math.min(14, (B0 - T0) / 2) : (T0 + B0) / 2,
      y2 = full && y1 > T0 + 6 && y1 < B0 - 6 ? y1 : head,
      /* a field that leads to the left leaves on the left, so the arrow need not turn around its own box. One that goes on to the next
         row leaves on the right as always, because the arrow from the box before it arrives on the left. */
      side =
        mine.e.matches(".obj") && !q.el.closest(".g:not(.one)") && hb.left - o.left - R > 14 ? hb.left - o.left : null,
      left = q.back || y2 === y1 ? side : null;
    /* in a table with more to the right, the arrow runs between two rows and not through the values */
    const cell = q.el.closest(".cell"),
      last = cell && box(cell.closest(".bd")).right - box(cell).right < 16,
      ya = cell && !last && !cell.closest(".one") ? box(cell).bottom - o.top : y1,
      lead = `M${x1} ${y1}V${ya}`;
    if (e?.seen && !(e.first && L > out + 12)) {
      const w = touch(e, {
        q,
        o,
        boxes,
        mine,
        its,
        out,
        x1,
        ya,
        lead:
          ya === y1
            ? [[x1, y1]]
            : [
                [x1, y1],
                [x1, ya],
              ],
        wide,
        rails,
        lanes,
        around,
      });
      wire(svg, q, w.d, `M${w.x} ${w.y - 7}l-4.5 7h9z`, mine, its);
      continue;
    }
    let dir = 1,
      x2 = L,
      c;
    if (L > out + 12) {
      const k = clamp((L - out) / 2, 14, 90);
      c = [out, ya, out + k, ya, L - k, y2, L - 7, y2];
    } else {
      dir = -1;
      x2 = R;
      const k =
        left != null
          ? clamp((left - R) / 2, 14, 90)
          : Math.min(o.width - 3, Math.max(out, R) + 22 + Math.min(26, Math.abs(y2 - ya) / 8));
      c = left != null ? [left, y1, left - k, y1, R + k, y2, R + 7, y2] : [out, ya, k, ya, k, y2, R + 7, y2];
    }
    let y = y2,
      d = `${dir < 0 && left != null ? `M${left} ${y1}` : lead + "H" + out}C${c[2]} ${c[3]} ${c[4]} ${c[5]} ${c[6]} ${c[7]}`;
    if (around && turns < 150 && through(c, boxes, mine, its, left != null && dir < 0)) {
      turns++;
      if (!lanes.has(its)) lanes.set(its, lanes.size % 4);
      const gap = 8 + 5 * lanes.get(its),
        r = route(
          boxes,
          wide,
          [
            [Math.min(Math.max(out, mine.r) + gap, wide), 0, 0],
            ...(side != null && mine.l - gap > 2 ? [[mine.l - gap, 2, q.back ? 0 : 150]] : []),
          ],
          ya,
          [
            [its.l - 13, Math.max(0, L - its.l) * 3, "left"],
            [its.r + 13, Math.max(0, its.r - R) * 3, "right"],
          ],
          head,
          lanes.get(its),
        );
      if (r) {
        dir = r.end[2] === "left" ? 1 : -1;
        x2 = dir > 0 ? L : R;
        y = head;
        const level = (v) => (v === Math.round(ya) ? ya : v === Math.round(head) ? head : v),
          west = r.path[0][0] < mine.l;
        d = rounded([
          ...(west ? [[side, ya]] : [[x1, y1], ...(ya === y1 ? [] : [[x1, ya]])]),
          ...r.path.map(([x, v]) => [x, level(v)]),
          [x2 - 7 * dir, head],
        ]);
      }
    }
    wire(svg, q, d, `M${x2} ${y}l${-8 * dir} -4.5v9z`, mine, its);
  }
}
function wire(svg, q, d, end, from, to) {
  const line = document.createElementNS(svg.namespaceURI, "path"),
    tip = document.createElementNS(svg.namespaceURI, "path");
  line.setAttribute("d", d);
  tip.setAttribute("d", end);
  tip.setAttribute("class", "tip" + (q.back ? " back" : ""));
  if (q.back) line.setAttribute("class", "back");
  svg.append(line, tip);
  wires.push({ line, tip, cell: q.el.parentElement, from: from.e, to: to.e });
}
/* An arrow to one element of an array. It runs under the row, never through the values, and touches the element from below. */
function touch(e, { o, boxes, mine, its, out, ya, lead, wide, rails, lanes, around }) {
  const x = e.x - o.left,
    base = e.y - o.top,
    y = e.last ? base + 9 + 6 * (e.g.lane?.get(e.i) ?? 0) : base,
    tip = e.last ? base + 8 : base + 1;
  let path;
  if (its !== mine && its.l > out + 12) {
    /* from the left: through the gap, then in under the row */
    const straight = [out, ya, out + (its.l - out) / 2, ya, its.l - (its.l - out) / 2, y, its.l, y],
      clear = !around || !through(straight, boxes, mine, its, false);
    if (clear) {
      const k = clamp((its.l - out) / 2, 14, 90),
        d = `M${lead.map((p) => p.join(" ")).join("L")}H${out}C${out + k} ${ya} ${its.l - k} ${y} ${its.l} ${y}`;
      return { d: d + `H${x - 5}Q${x} ${y} ${x} ${Math.max(tip - 1, y - 5)}V${tip - 1}`, x, y: tip };
    }
  }
  const n = rails.get(mine) || 0;
  rails.set(mine, n + 1);
  const gx = Math.min(Math.max(out, mine.r) + 8 + 5 * (n % 6), wide);
  if (its !== mine && around) {
    if (!lanes.has(its)) lanes.set(its, lanes.size % 4);
    const r = route(
      boxes,
      wide,
      [[gx, 0, 0]],
      ya,
      [
        [its.l - 13, 0, "left"],
        [its.r + 13, 0, "right"],
      ],
      y,
      lanes.get(its),
    );
    if (r) path = r.path.map(([a, b]) => [a, b === Math.round(ya) ? ya : b === Math.round(y) ? y : b]);
  }
  path ||= [
    [gx, ya],
    [gx, y],
  ];
  return { d: rounded([...lead, ...path, [x, y], [x, tip - 1]]), x, y: tip };
}
/* Points out the arrows of one pointer, or of one whole object, and lets the others fade. Nothing given: all are equal again. */
function trace(e) {
  const svg = $("#arrows"),
    cell = e?.closest(".v,.cell"),
    obj = e?.closest("#hp>*");
  if (!svg) return;
  let hot = cell ? wires.filter((w) => w.cell === cell) : [];
  if (!hot.length && obj) hot = wires.filter((w) => w.from === obj || w.to === obj);
  svg.classList.toggle("focus", hot.length > 0);
  for (const w of wires) for (const p of [w.line, w.tip]) p.classList.toggle("hot", hot.includes(w));
  const lit = new Set(hot.flatMap((w) => [w.to, w.from]).filter((x) => x !== obj && x.parentElement.id === "hp"));
  for (const x of $$("#hp>*")) x.classList.toggle("lit", lit.has(x));
}
/* After a step: brings what it changed, and the function that is running, into view. Nothing moves when both can be seen already. */
function follow() {
  const view = $("#view"),
    stage = $("#stage"),
    own = getComputedStyle(view).overflowY !== "visible", // on phones the whole page scrolls instead
    top = stage.getBoundingClientRect().top,
    room = own ? view.clientHeight : $("#bar").getBoundingClientRect().top,
    from = own ? view.scrollTop : -top;
  if (!own && top > room * 0.6) return; // the reader is looking at the code
  /* where an element will be once the boxes have stopped sliding */
  const spot = (e) => {
      let y = 0;
      for (let x = e; x && x !== stage; x = x.offsetParent) y += x.offsetTop - (x === e ? 0 : x.scrollTop);
      return [y, y + e.offsetHeight];
    },
    both = (a, b) => [Math.min(a[0], b[0]), Math.max(a[1], b[1])],
    fits = (r) => r[1] - r[0] <= room - 20,
    seen = (r) => r[0] >= from && r[1] <= from + room,
    f = $("#fr .frame.top"),
    all = [...$$("#stage .chg")].slice(0, 200).map((e) => [e, spot(e)]),
    c = (all.find(([, r]) => seen(r)) || all.find(([e]) => f?.contains(e)) || all[0])?.[1],
    head = f && spot(f.querySelector("h3")),
    whole = f && spot(f);
  let r = c || head;
  if (!r) return;
  if (head && fits(both(r, head))) r = both(r, head);
  if (whole && fits(both(r, whole))) r = both(r, whole);
  const to = r[0] - 10 < from ? r[0] - 10 : r[1] + 10 > from + room ? r[1] + 10 - room : from;
  if (Math.abs(to - from) < 2) return;
  const behavior = flow.calm.matches || (playing && +$("#speed").value > 2) ? "auto" : "smooth";
  own ? view.scrollTo({ top: to, behavior }) : scrollBy({ top: to - from, behavior });
}
