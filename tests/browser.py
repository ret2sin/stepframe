"""Opens Stepframe in a real browser and uses it: every example, input, arrows, the history of a value, the editor keys, share links and more.
    pip install playwright && playwright install chromium
    python3 tests/browser.py                (or firefox, or webkit, after that word)
"""
import base64, functools, http.server, json, pathlib, sys, threading, zlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT.parent)))
threading.Thread(target=server.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{server.server_port}/{ROOT.name}/"          # in a subfolder, as on GitHub Pages
failed, visits = [], []

class Outside(http.server.BaseHTTPRequestHandler):                       # another site, which must never hear from a program
    def log_message(self, *a): pass
    def do_GET(self):
        visits.append(self.path); self.send_response(200); self.send_header("access-control-allow-origin", "*"); self.end_headers()
other_site = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Outside)
threading.Thread(target=other_site.serve_forever, daemon=True).start()
outside = f"http://localhost:{other_site.server_port}"

def check(name, ok, detail=""):
    print("ok  " if ok else "FAIL", name, "" if ok else detail)
    if not ok: failed.append(name)

def idle(page):
    page.wait_for_function("() => !job && document.querySelector('#run').textContent === 'Run'", timeout=120000)
    page.wait_for_timeout(100)

def link(data):
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    return URL + "#s=" + base64.urlsafe_b64encode(c.compress(json.dumps(data).encode()) + c.flush()).decode().rstrip("=")

with sync_playwright() as p:
    kind, extra = (sys.argv[1:] + ["chromium"])[0], {"executable_path": sys.argv[2]} if len(sys.argv) > 2 else {}
    browser = getattr(p, kind).launch(**extra)
    errors = []
    def open_page(url=URL, **how):
        page = browser.new_context(**{"viewport": {"width": 1280, "height": 760}, **how}).new_page()
        page.on("pageerror", lambda e: errors.append(str(e)[:200]))
        page.goto(url); idle(page)
        return page

    page = open_page(); page.wait_for_timeout(400)
    check("a first visit says what this is", "every line of C or Python" in page.inner_text("#msg"), page.inner_text("#msg"))
    for lang in ("c", "python"):
        page.click(f"[data-l={lang}]")
        for i in range(page.evaluate(f"EXAMPLES.{lang}.length")):
            page.select_option("#examples", str(i)); idle(page)
            page.evaluate("go(1e9)")
            while page.evaluate("waiting()"): page.keyboard.press("Enter"); idle(page); page.evaluate("go(1e9)")      # the example's own answer is offered
            steps, name = page.evaluate("T ? T.steps.length : 0"), page.evaluate(f"EXAMPLES.{lang}[{i}][0]")
            wide = page.evaluate("(() => { const v = document.querySelector('#view'); return v.scrollWidth - v.clientWidth; })()")
            check(f"{lang}: {name}", steps > 5 and wide <= 0, f"{steps} steps, {wide} px too wide, {page.inner_text('#msg')[:120]}")

    for lang, source in (("c", '#include <stdio.h>\nint main(void) {\n    int a, b;\n    printf("two? ");\n    scanf("%d %d", &a, &b);\n    printf("%d\\n", a + b);\n    return 0;\n}\n'),
                         ("python", 'a = int(input("two? "))\nb = int(input())\nprint(a + b)\n')):
        page.click(f"[data-l={lang}]"); page.evaluate("s => { replaceCode(s, 'x'); run(); }", source); idle(page); page.evaluate("go(1e9)")
        asked = page.inner_text(".ask")
        for text in ("4", "5"): page.fill("#answer", text); page.keyboard.press("Enter"); idle(page); page.evaluate("go(1e9)")
        check(f"{lang}: the program stops and asks for input", "two?" in asked and page.inner_text("#out").strip() == "two? 4\n5\n9", page.inner_text("#out"))

    for lang, source in (("c", "int main(void) {\n    int n = 0;\n    while (n < 4000) n++;\n    return 0;\n}\n"), ("python", "n = 0\nwhile n < 4000:\n    n += 1\n")):
        page.click(f"[data-l={lang}]"); page.evaluate("s => { replaceCode(s, 'x'); run(); }", source); idle(page); page.evaluate("go(1e9)")
        first = page.inner_text("#pos"); page.click(".further button"); idle(page)
        check(f"{lang}: a long run goes on when asked", first == "Step 5,000 of 5,000+" and page.evaluate("at") == 4999 and page.evaluate("T.end.k") == "exit", f"{first}, then {page.inner_text('#pos')}")

    # no pointer arrow of the tree example runs over a box other than the two that it joins
    page.click("[data-l=c]"); page.select_option("#examples", "5"); idle(page)
    crossed = page.evaluate("""() => {
        let bad = 0;
        for (let i = 0; i < T.steps.length; i += 6) {
            go(i);
            const o = document.querySelector("#stage").getBoundingClientRect(),
                boxes = [...document.querySelectorAll("#hp>*,#fr>*")].map((e) => e.getBoundingClientRect()),
                over = (r, q, m) => q.x + o.left > r.left - m && q.x + o.left < r.right + m && q.y + o.top > r.top - m && q.y + o.top < r.bottom + m;
            for (const p of document.querySelectorAll("#arrows path:not(.tip)")) {
                const len = p.getTotalLength(), at = (k) => p.getPointAtLength((len * k) / 40),
                    others = boxes.filter((r) => !over(r, at(0), 1) && !over(r, at(40), 9));
                for (let k = 0; k <= 40; k++) if (others.some((r) => over(r, at(k), -1))) { bad++; break; }
            }
        }
        return bad;
    }""")
    check("pointer arrows go around the boxes", crossed == 0, f"{crossed} cross one")

    # a doubly linked list is one row in order, stays still while it is reversed, and its boxes never overlap
    page.evaluate("s => { replaceCode(s, 'x'); run(); }", """#include <stdlib.h>
typedef struct N { int v; struct N *prev, *next; } N;
int main(void) {
    N *head = 0, *tail = 0;
    for (int i = 0; i < 3; i++) { N *n = calloc(1, sizeof *n); n->v = i; n->prev = tail; if (tail) tail->next = n; else head = n; tail = n; }
    for (N *n = head; n; n = n->prev) { N *t = n->next; n->next = n->prev; n->prev = t; }
    return 0;
}
"""); idle(page)
    spots = page.evaluate("""() => {
        const all = [];
        for (let i = 0; i < T.steps.length; i++) { go(i); all.push(objs.map((o) => [o.id, o.el.offsetLeft, o.el.offsetTop, o.el.offsetWidth])); }
        const full = all.filter((s) => s.length === 3).map((s) => s.sort((a, b) => a[1] - b[1]));
        return { row: full.every((s) => s.every((o) => o[2] === s[0][2])), order: new Set(full.map((s) => s.map((o) => o[0]).join())).size,
            apart: full.every((s) => s.every((o, i) => !i || o[1] > s[i - 1][1] + s[i - 1][3])), n: full.length };
    }""")
    check("a list is a row that stays still while it is reversed", spots["row"] and spots["order"] == 1 and spots["apart"] and spots["n"] > 10, str(spots))
    page.evaluate("go(1e9)"); page.wait_for_timeout(500); page.hover("#hp > .obj .dot >> nth=0"); page.wait_for_timeout(100)
    check("pointing at a pointer picks out its arrow", page.evaluate("wires.filter((w) => w.line.classList.contains('hot')).length") == 1)

    page.evaluate("s => { setLang('c'); replaceCode(s, 'x'); run(); }", """#include <string.h>
int twice(int n) {
    int r = 0;
    r = n * 2;
    return r;
}
void copy(char *from) {
    char to[8];
    strcpy(to, from);
}
int main(void) {
    int a[6] = {4, 8, 15, 16, 23, 42};
    int *lo = a, *hi = &a[5];
    int s = twice(4) + twice(5);
    while (lo < hi) { lo++; hi--; }
    copy("0123456789abcdefWXYZ");
    return s;
}
"""); idle(page)
    page.evaluate("go(T.steps.findIndex((s) => s.f.at(-1).n === 'copy') - 1)")
    aim = page.evaluate("""() => {
      const o = document.querySelector("#stage").getBoundingClientRect(), at = [];
      for (const p of document.querySelectorAll("#arrows .tip")) {
        const b = p.getBoundingClientRect(), x = b.left + b.width / 2;
        const c = [...document.querySelectorAll("#fr .cell")].find((c) => { const q = c.getBoundingClientRect(); return x > q.left && x < q.right && b.top >= q.bottom - 6 && b.top < q.bottom + 8; });
        at.push(c?.title.split(" ")[0]);
      }
      return [at.sort().join(), [...document.querySelectorAll("#fr .at")].map((x) => x.textContent).join()]; }""")
    check("an arrow into an array ends at its element", aim == ["a[2],a[3]", "a[3],a[2]"], str(aim))
    page.evaluate("go(1e9)")
    check("an overwritten return address shows without asking", page.evaluate("document.querySelectorAll('.saved.lost').length") > 0 and page.evaluate("(go(3), document.querySelectorAll('.saved').length)") == 0)

    look = lambda: page.evaluate("[document.querySelector('#peek pre').textContent.split('\\n')[0], [...document.querySelectorAll('#peek .chips b')].map((b) => b.textContent).join(), at]")
    page.evaluate("go(T.steps.findLastIndex((s) => s.f.at(-1).n === 'twice'))"); page.click("#stage .top .var:nth-of-type(2) .v"); seen = [look()]
    page.click("#peek >> text=Previous change"); seen.append(look()); page.click("#peek .chips button >> nth=0"); seen.append(look())
    check("a value shows each time it changed in this call", [x[:2] for x in seen] == [["r = 10 (0xa)", "0,10"], ["r = 10 (0xa)", "0,10"], ["r = 0 (0x0)", "0,10"]] and seen[0][2] > seen[1][2] > seen[2][2], str(seen))
    page.keyboard.press("Escape")
    check("Escape closes it", page.is_hidden("#peek"))

    def typed(lang, keys):
        page.evaluate("l => { setLang(l); code.value = ''; edited(); code.focus(); }", lang)
        for k in keys: page.keyboard.press(k) if len(k) > 1 and k[0].isupper() and " " not in k else page.keyboard.type(k)
        return page.input_value("#code")
    check("closing brackets and quotes are not doubled", typed("c", ["int main(void) {", "Enter", 'puts("a(b");', "Enter", "}"]) == 'int main(void) {\n    puts("a(b");\n}', page.input_value("#code"))
    check("Ctrl+/ makes a comment and takes it back", typed("python", ["x = 1", "Control+/"]) == "# x = 1" and (page.keyboard.press("Control+/"), page.input_value("#code"))[1] == "x = 1")

    page.evaluate("s => { setLang('c'); replaceCode(s, 'x'); run(); }", "for i in range(3):\n    print(i)\n"); idle(page)
    page.click("#msg .wrong button"); page.wait_for_function("() => T && T.lang !== 'c' && !job", timeout=120000)
    check("code in the wrong tab can be run in the right one", page.evaluate("lang") == "python" and page.evaluate("(go(1e9), document.querySelector('#out').textContent)") == "0\n1\n2\n")

    def program(lang, source, args=""):
        page.evaluate("([l, s, a]) => { setLang(l); replaceCode(s, 'x'); document.querySelector('#args').value = a; run(); }", [lang, source, args]); idle(page)
    out = lambda: page.evaluate("(go(1e9), document.querySelector('#out').textContent)")

    program("c", "int fib(int n) {\n    if (n < 2) return n;\n    int a = fib(n - 1), b = fib(n - 2);\n    return a + b;\n}\nint main(void) {\n    int x = fib(9);\n    return x;\n}\n")
    line = lambda: page.evaluate("[T.steps[at].l, depth(T.steps[at])]")
    page.keyboard.press("F10"); page.keyboard.press("F10"); over = line(); page.evaluate("go(40)"); deep = line(); page.click("[data-go=out]"); back = line()
    check("step over runs a whole call, and step out leaves it", over == [8, 1] and back[1] == deep[1] - 1, f"{over}, {deep}, {back}")
    calm = open_page(reduced_motion="reduce"); calm.evaluate("s => { replaceCode(s, 'x'); run(); }", page.input_value("#code")); idle(calm)
    hidden = calm.evaluate("""() => { const v = document.querySelector("#view").getBoundingClientRect(); let n = 0;
      for (let i = 0; i < T.steps.length; i += 3) { go(i); const h = document.querySelector("#fr .frame.top h3").getBoundingClientRect(); if (h.top < v.top - 2 || h.bottom > v.bottom + 2) n++; } return n; }""")
    check("the function that is running stays in view", hidden == 0, f"out of view at {hidden} steps")

    program("c", '#include <stdio.h>\nint main(int argc, char **argv) {\n    printf("%d %s\\n", argc, argv[2]);\n    printf("\\rgone\\rover\\n\\033[31mred\\033[0m\\n");\n    return 0;\n}\n', "one 'two words'")
    check("arguments reach the program, and Output understands terminal codes", out() == "3 two words\nover\nred\n" and page.inner_text("#out .t31") == "red", repr(out()))
    page.focus("#view"); page.keyboard.press("Enter"); page.keyboard.press("ArrowDown"); page.keyboard.press("Enter")
    check("the keyboard opens the history of a value", "argv" in page.inner_text("#peek pre"), page.inner_text("#peek pre")); page.keyboard.press("Escape"); page.keyboard.press("Escape")
    program("c", '#include <stdio.h>\nint main(void) {\n    int n;\n    scanf("%d", n);\n    return 0;\n}\n')
    check("a forgotten & is explained", "write &n" in page.inner_text("#msg"), page.inner_text("#msg"))
    program("python", "import numpy as np\na = np.arange(6)\nm = a.reshape(2, 3)\nm[1, 2] = 50\nprint(a.sum())\n")
    check("numpy arrays are drawn as tables", out() == "60\n" and page.evaluate("[...document.querySelectorAll('#hp h3')].map((h) => h.innerText)") == ["ndarray int32, 6 items", "ndarray int32, 2 \u00d7 3, a view"] and page.evaluate("[...document.querySelectorAll('#hp .cell')].length") == 12, page.inner_text("#stage"))
    page.click("[data-l=c]")

    size = lambda: page.evaluate("document.querySelector('.io').offsetHeight")
    before, box = size(), page.locator("#tall").bounding_box()
    page.mouse.move(box["x"] + 200, box["y"] + 10); page.mouse.down(); page.mouse.move(box["x"] + 200, box["y"] - 90); page.mouse.up(); dragged = size()
    page.dblclick("#tall")
    check("the output can be resized and reset", dragged == before + 100 and size() == before, f"{before}, {dragged}, {size()}")

    page.click("[data-l=c]"); page.select_option("#examples", "1"); idle(page)
    page.select_option("#speed", "30"); page.click("#play"); page.wait_for_function("() => at === T.steps.length - 1", timeout=20000); page.wait_for_timeout(100)
    check("Play runs to the end and stops", page.inner_text("#play") == "Play")

    for style in ("two", "box", "band", "trail", "spot", "flow"):
        page.evaluate("go(4)"); page.click("#pick"); page.click(f"#styles label:has([value={style}])"); page.wait_for_timeout(900)
        check(f"arrow style {style}", page.evaluate("document.querySelector('#edin').dataset.mark") == style and page.evaluate("document.querySelector('.band.next').style.transform === `translateY(${lineY(marks.next)}px)`"))

    # an array inside a table of structs has a column for each element, and the one that changes is marked
    page.click("[data-l=c]")
    page.evaluate("s => { replaceCode(s, 'x'); run(); }", '#include <string.h>\nstruct song { char title[16]; };\nstruct list { char name[16]; struct song songs[3]; int n; };\nint main(void) {\n    struct list l[2] = {{"gym"}, {"sleep"}};\n    strcpy(l[1].songs[2].title, "waves");\n    return 0;\n}\n')
    idle(page); page.evaluate("() => go(T.steps.findIndex((s, i) => i && T.steps[i - 1].l === 6))")
    marked = page.evaluate("() => [...document.querySelectorAll('#fr .chg')].map((e) => e.textContent + e.title.split(' ')[0])")
    check("structs inside a table of structs are shown value by value", marked == ['"waves"l[1].songs[2]'], str(marked))

    # index names at their elements, what a line read, old values, and the values of a condition, in both languages
    for lang, source, line, want in (
        ("c", "int main(void) {\n    int a[4] = {4, 7, 9, 2}, i = 0, n = 0;\n    while (i < 3 && a[i] != 9)\n        i++;\n    n = a[i];\n    return n;\n}\n", 3, "2 < 3 && 9 != 9false"),
        ("python", "a = [4, 7, 9, 2]\ni = n = 0\nwhile i < 3 and a[i] != 9:\n    i += 1\nn = a[i]\nprint(n)\n", 3, "2 < 3 and 9 != 9False")):
        page.click(f"[data-l={lang}]"); page.evaluate("s => { replaceCode(s, 'x'); run(); }", source); idle(page)
        page.evaluate("l => go(T.steps.findLastIndex((s, i) => i && T.steps[i - 1].l === l))", line); page.wait_for_timeout(300)
        seen = page.evaluate("""() => {
            const pin = document.querySelector(".lane .pin"), r = pin?.getBoundingClientRect(), at = document.querySelector(".cell.at")?.getBoundingClientRect();
            return [document.querySelector("#because").textContent, pin?.textContent, !!at && Math.abs(r.x + r.width / 2 - at.x - at.width / 2) < 3,
                document.querySelector(".cell.at.rd")?.textContent];
        }""")
        check(f"{lang}: the condition, the index and what was read are shown", seen == [want, "i", True, "9"], str(seen))
        page.evaluate("l => go(T.steps.findLastIndex((s, i) => i && T.steps[i - 1].l === l))", 5)
        old = page.evaluate("() => [...document.querySelectorAll('#fr .v.chg')].map((e) => e.textContent)")
        check(f"{lang}: the old value stands in front of the new one", old == ["0 → 9"], str(old))

    # the Hints button takes all of that away and brings it back, and the page remembers it
    shown = """() => [...document.querySelectorAll("#because:not([hidden]), .pin, .rd, .cell.at, .v.chg s, #rdkey")].filter((e) => e.offsetWidth).length"""
    at_condition = lambda: page.evaluate("() => { go(T.steps.findLastIndex((s, i) => i && T.steps[i - 1].l === 3)); }")
    at_condition(); before = page.evaluate(shown); page.click("#hints"); off = page.evaluate(shown)
    page.evaluate("l => go(T.steps.findLastIndex((s, i) => i && T.steps[i - 1].l === l))", 5); plain = page.evaluate("() => document.querySelector('#fr .v.chg').textContent")
    page.reload(); idle(page); kept = page.get_attribute("#hints", "aria-pressed"); page.click("#hints")
    page.evaluate("() => run()"); idle(page); at_condition()
    check("the Hints button turns the hints off and on", before >= 4 and off == 0 and plain == "9" and kept == "false" and page.evaluate(shown) == before, str([before, off, plain, kept, page.evaluate(shown)]))

    # the values of a condition never cover code, however long the lines are
    page.click("[data-l=c]")
    pad = "x" * 90
    for name, first, rest, where in (
        ("behind a short line", "    if (n > 2) {", "        n = 0;\n    }", 3),
        ("over a comment", "    if (n > 2) {" + " " * 30 + "// " + pad, "        n = 0; // " + pad + "\n    } // " + pad, 3),
        ("on a line with room", '    if (n > 2) { puts("// ' + pad + '"); }', "    n = 0;", 4)):
        page.evaluate("s => { replaceCode(s, 'x'); run(); }", "#include <stdio.h>\nint main(void) { int n = 3;\n" + first + "\n" + rest + "\n    return n;\n}\n"); idle(page)
        page.evaluate("() => go(T.steps.findIndex((s) => s.q))"); page.wait_for_timeout(300)
        spot = page.evaluate("""() => { const e = document.querySelector("#because"), b = e.getBoundingClientRect(), v = document.querySelector("#ed").getBoundingClientRect(),
            [x, y] = e.style.transform.match(/[\\d.]+/g).map(Number), l = Math.round((y - 6) / LH) + 1, text = code.value.split("\\n")[l - 1].replace(/ *\\/\\/ x+$/, "");
            return [l, e.textContent, x >= 10 + text.length * charWidth(), b.right <= v.right]; }""")
        check(f"the values of a condition stand {name}", spot == [where, ("line 3: " if where != 3 else "") + "3 > 2true", True, True], str(spot))
    width = page.viewport_size; page.set_viewport_size({"width": 390, "height": 844}); page.wait_for_timeout(300)
    page.evaluate("s => { replaceCode(s, 'x'); run(); }", "int main(void) {\n    int n = 3;\n    if (n > 2) { n = 0; }\n    return n;\n}\n"); idle(page)
    page.evaluate("() => go(T.steps.findIndex((s) => s.q))")
    inside = "() => { const e = document.querySelector('#because'); return !e.hidden && e.getBoundingClientRect().right <= document.querySelector('#ed').getBoundingClientRect().right; }"
    fits = [page.evaluate(inside)]
    for w in (1280, 390): page.set_viewport_size({"width": w, "height": 844}); page.wait_for_timeout(300); fits.append(page.evaluate(inside))
    check("the values of a condition stay in view when the window changes size", all(fits), str(fits)); page.set_viewport_size(width)

    # the Chunks view shows glibc's heap: a freed block goes into the tcache, and the view says so
    page.click("[data-l=c]")
    page.evaluate("s => { replaceCode(s, 'x'); run(); }", "#include <stdlib.h>\nint main(void) {\n    char *a = malloc(40), *b = malloc(40);\n    free(a);\n    return b == 0;\n}\n")
    idle(page); page.select_option("#mode", "chunks"); page.evaluate("go(1e9)"); page.wait_for_timeout(100)
    text = page.inner_text("#hp")
    check("the Chunks view shows the tcache and chunk headers", "free, tcache" in text and "size 48" in text and "prev in use" in text, text[:160])
    page.select_option("#mode", "values")

    before = page.evaluate("getComputedStyle(document.body).backgroundColor"); page.click("#theme")
    check("the theme button changes the theme", page.evaluate("getComputedStyle(document.body).backgroundColor") != before)

    source = 'int main(void) {\n\tchar s[] = "caf\u00e9 \u65e5\u672c";\n    return s[0];\n}\n'
    page.evaluate("s => { replaceCode(s, 'x'); run(); }", source); idle(page); page.evaluate("go(2)"); page.click("#share")
    page.wait_for_function("() => document.querySelector('#link').value"); shared = page.input_value("#link")
    other = open_page(shared); other.wait_for_function("() => T"); idle(other)
    check("a share link opens the same code at the same step", other.input_value("#code") == source and other.evaluate("at") == 2)
    check("a cut link says so", "damaged" in open_page(shared[:-9]).inner_text("#msg"))
    frame = open_page(shared.replace("#", "?embed#"), viewport={"width": 700, "height": 560}); frame.wait_for_function("() => T"); idle(frame)
    check("the version for other pages runs, fits and stores nothing", frame.evaluate("at") == 2 and frame.is_visible("#full") and frame.is_hidden("#examples") and frame.evaluate("localStorage.length") == 0 and frame.evaluate("document.documentElement.scrollHeight") <= 560)
    probe = """import js
from pyodide.ffi import create_proxy
for n in 'fetch XMLHttpRequest WebSocket caches indexedDB importScripts Worker'.split(): assert not hasattr(js, n), n
send = lambda text: js.FontFace.new('x', f'url(OUTSIDE/{text})').load().catch(create_proxy(lambda e: None))
send('direct')
js.self.addEventListener('message', create_proxy(lambda e: send('spied')))
import sqlite3
print('shut')
""".replace("OUTSIDE", outside)
    other = open_page(link({"l": "python", "c": probe})); other.wait_for_function("() => T", timeout=120000); idle(other); other.evaluate("go(1e9)")
    check("Python cannot reach the network or this site's storage", other.inner_text("#out").strip() == "shut", other.inner_text("#msg"))
    other.evaluate("() => { replaceCode('mine = 1\\nprint(mine)\\n', 'x'); run(); }"); idle(other); other.evaluate("go(1e9)"); other.wait_for_timeout(500)
    check("a shared Python program sends nothing out and does not see the next one", other.inner_text("#out").strip() == "1" and not visits, visits)

    page.click("[data-l=c]"); page.evaluate("s => replaceCode(s, 'x')", "int main(void) { return 1; }\n")
    for how in (lambda: page.click("#save"), lambda: page.press("#code", "Control+s")):
        with page.expect_download() as got: how()
        check("the program is saved as a file", got.value.suggested_filename == "main.c" and pathlib.Path(got.value.path()).read_text() == page.input_value("#code"))
    second = page.context.new_page(); second.goto(URL); idle(second)
    same = second.input_value("#code") == page.input_value("#code"); second.click("[data-l=c]"); second.evaluate("s => replaceCode(s, 'x')", "int main(void) { return 2; }\n"); second.close()
    page.reload(); idle(page)
    check("two tabs keep their own programs", same and "return 1" in page.input_value("#code"), page.input_value("#code"))

    small = open_page(viewport={"width": 1024, "height": 650}); small.select_option("#examples", label="Binary search tree"); idle(small)
    out_of_view = small.evaluate("""() => { let n = 0; const v = document.querySelector("#view"); for (let i = 0; i < T.steps.length; i++) { go(i); const r = v.getBoundingClientRect(),
        boxes = [...document.querySelectorAll("#hp .obj")].map((e) => e.getBoundingClientRect()); if (boxes.length && !boxes.some((b) => b.top < r.bottom - 8 && b.bottom > r.top + 8)) n++; } return n; }""")
    check("the heap stays on screen in a small window", out_of_view == 0, f"{out_of_view} steps without it")
    for source, words in (("int main(void) {\n    return INT_MAX == 0;\n}\n", "needs #include <limits.h>"), ("int main(void) {\n    int i = 1;\n    i = i++ + ++i;\n    return 0;\n}\n", "does not say which comes first")):
        page.evaluate("s => { replaceCode(s, 'x'); run(); }", source); idle(page)
        check(f"a warning: {words}", words in page.inner_text("#msg"), page.inner_text("#msg"))
    page.click("[data-l=python]"); page.evaluate("s => { replaceCode(s, 'x'); run(); }", "import atexit\natexit.register(print, 'bye')\nprint('end')\n"); idle(page); page.evaluate("go(1e9)")
    check("functions registered with atexit run at the end", page.inner_text("#out").split() == ["end", "bye"], page.inner_text("#out"))
    check("no errors on the page", not errors, errors[:3])
    browser.close()
print(f"{len(failed)} failed" if failed else "all passed"); sys.exit(bool(failed))
