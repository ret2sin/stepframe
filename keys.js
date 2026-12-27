/* What the keyboard does in the editor, beyond typing: indenting, comments, and closing brackets and quotes. */
const CLOSER = { "(": ")", "[": "]", "{": "}", '"': '"', "'": "'" };

/* The quote that is open at the end of this text, or "/" inside a comment, or nothing in plain code. */
function within(text) {
  const c = lang === "c";
  let open = "";
  for (let i = 0; i < text.length; i++) {
    const x = text[i];
    if (open === "//") {
      if (x === "\n") open = "";
    } else if (open === "/*") {
      if (x === "*" && text[i + 1] === "/") {
        open = "";
        i++;
      }
    } else if (open) {
      if (x === "\\") i++;
      else if (open.length === 1 ? x === open || x === "\n" : text.startsWith(open, i)) {
        i += open.length - 1;
        open = "";
      }
    } else if (x === '"' || x === "'") {
      open = !c && text.startsWith(x.repeat(3), i) ? x.repeat(3) : x;
      i += open.length - 1;
    } else if (c && x === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) open = x + text[++i];
    else if (!c && x === "#") open = "//";
  }
  return open[0] || "";
}
/* true when each opening bracket of this kind has its closing one, not counting those in strings and comments */
function balanced(text, a, b) {
  let n = 0;
  const plain = text.replace(
    lang === "c"
      ? /\/\/.*|\/\*[^]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g
      : /#.*|"""[^]*?"""|'''[^]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
    "",
  );
  for (const x of plain) n += x === a ? 1 : x === b ? -1 : 0;
  return n <= 0;
}
/* Turns the chosen lines into comments, or back when they all are comments already */
function comment(s, a, b) {
  const mark = lang === "c" ? "//" : "#",
    from = s.lastIndexOf("\n", a - 1) + 1,
    last = b > a && s[b - 1] === "\n" ? b - 1 : b, // a selection that ends at the start of a line leaves that line alone
    to = s.indexOf("\n", last) < 0 ? s.length : s.indexOf("\n", last),
    rows = s.slice(from, to).split("\n"),
    full = rows.filter((r) => r.trim()),
    off = full.length > 0 && full.every((r) => r.trimStart().startsWith(mark)),
    deep = Math.min(...full.map((r) => r.length - r.trimStart().length)),
    out = rows.map((r) => {
      if (!r.trim()) return full.length ? r : r + mark + " ";
      if (!off) return r.slice(0, deep) + mark + " " + r.slice(deep);
      const i = r.indexOf(mark);
      return r.slice(0, i) + r.slice(i + mark.length + (r[i + mark.length] === " " ? 1 : 0));
    }),
    text = out.join("\n"),
    grown = text.length - (to - from);
  code.setSelectionRange(from, to);
  insert(text);
  if (a === b) {
    const at = Math.max(from, a + grown);
    code.setSelectionRange(at, at);
  } else code.setSelectionRange(from, from + text.length);
}
/* Brackets and quotes. Returns true when the key was dealt with here. */
function pair(key, s, a, b) {
  const next = s[b] ?? "",
    prev = s[a - 1] ?? "",
    quote = key === '"' || key === "'",
    caret = (i) => (code.setSelectionRange(i, i), true),
    around = (x) => {
      insert(key + x + CLOSER[key]);
      if (x) code.setSelectionRange(a + 1, a + 1 + x.length);
      else caret(a + 1);
      return true;
    };
  if (a !== b) return key in CLOSER && s.slice(a, b).trim() ? around(s.slice(a, b)) : false;
  const inside = within(s.slice(0, a));
  if (quote) {
    if (inside) return next === key && inside === key ? caret(a + 1) : false;
    if (lang === "python" && prev === key && s[a - 2] === key && s[a - 3] !== key) {
      insert(key.repeat(4)); // the third quote in a row opens a long string
      return caret(a + 1);
    }
    const joined = lang === "python" ? /(^|[^\w])([rbfut]{1,2})?$/i : /(^|[^\w])([uUL]|u8)?$/;
    if (prev === key || !joined.test(s.slice(Math.max(0, a - 3), a))) return false;
  } else if (inside) return false;
  if (!(key in CLOSER)) {
    /* a closing bracket that is already there is stepped over */
    const open = { ")": "(", "]": "[", "}": "{" }[key];
    return open && next === key && balanced(s, open, key) ? caret(a + 1) : false;
  }
  return next === "" || /[\s)\]};:,]/.test(next) ? around("") : false;
}
code.addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  if (e.key === "F9") {
    e.preventDefault();
    return toggleStop(code.value.slice(0, code.selectionStart).split("\n").length);
  }
  const a = code.selectionStart,
    b = code.selectionEnd,
    s = code.value,
    ls = s.lastIndexOf("\n", a - 1) + 1;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === "/") {
    e.preventDefault();
    return comment(s, a, b);
  }
  if (CLOSER[e.key] || /^[)\]}]$/.test(e.key)) {
    if (!(e.ctrlKey || e.metaKey) && pair(e.key, s, a, b)) return e.preventDefault(); // with Alt held these are ordinary keys on many keyboards
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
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
    const l = s.slice(ls, a),
      deep = l.match(/^[ \t]*/)[0],
      opens = /[{:([]\s*$/.test(l);
    insert("\n" + deep + (opens ? "    " : ""));
    if (a === b && s[a] && CLOSER[s[a - 1]] === s[a]) {
      const at = code.selectionStart;
      insert("\n" + deep); // the closing bracket goes on a line of its own
      code.setSelectionRange(at, at);
    }
  } else if (e.key === "Backspace" && a === b && a && CLOSER[s[a - 1]] && CLOSER[s[a - 1]] === s[a]) {
    const quote = s[a - 1] === s[a];
    if (quote ? within(s.slice(0, a)) !== s[a] || s[a - 2] === s[a] : within(s.slice(0, a))) return;
    e.preventDefault();
    code.setSelectionRange(a - 1, a + 1);
    insert("");
  } else if (e.key === "}" && a === b && /^[ \t]*$/.test(s.slice(ls, a))) {
    /* on an empty line just above the brace that would close the block, go there instead of adding another */
    const below = /^[ \t]*\n[ \t]*\}/.exec(s.slice(a));
    if (below && balanced(s, "{", "}")) {
      e.preventDefault();
      code.setSelectionRange(ls, a + below[0].indexOf("\n") + 1);
      insert("");
      const at = ls + below[0].length - below[0].indexOf("\n") - 1;
      code.setSelectionRange(at, at);
    } else if (/^ {4,}$/.test(s.slice(ls, a))) {
      e.preventDefault();
      code.setSelectionRange(a - 4, a);
      insert("}");
    }
  }
});
