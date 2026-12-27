"""Opens Stepframe in a real browser and uses it: every example, Play, share links, the arrow styles and the theme.
    pip install playwright && playwright install firefox
    python3 tests/browser.py firefox        (or chromium, or webkit)
"""
import base64, functools, http.server, json, pathlib, sys, threading, zlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT.parent)))
threading.Thread(target=server.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{server.server_port}/{ROOT.name}/"          # in a subfolder, as on GitHub Pages
failed = []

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

    before = page.evaluate("getComputedStyle(document.body).backgroundColor"); page.click("#theme")
    check("the theme button changes the theme", page.evaluate("getComputedStyle(document.body).backgroundColor") != before)

    source = 'int main(void) {\n\tchar s[] = "caf\u00e9 \u65e5\u672c";\n    return s[0];\n}\n'
    page.evaluate("s => { replaceCode(s, 'x'); run(); }", source); idle(page); page.evaluate("go(2)"); page.click("#share")
    page.wait_for_function("() => document.querySelector('#link').value"); shared = page.input_value("#link")
    other = open_page(shared); other.wait_for_function("() => T"); idle(other)
    check("a share link opens the same code at the same step", other.input_value("#code") == source and other.evaluate("at") == 2)
    check("a cut link says so", "damaged" in open_page(shared[:-9]).inner_text("#msg"))
    probe = "from pyodide.code import run_js\nfor n in 'fetch XMLHttpRequest WebSocket caches indexedDB importScripts Worker'.split():\n    assert run_js(f'typeof self.{n}') == 'undefined', n\nimport sqlite3\nprint('shut')\n"
    other = open_page(link({"l": "python", "c": probe})); other.wait_for_function("() => T", timeout=120000); idle(other); other.evaluate("go(1e9)")
    check("Python cannot reach the network or this site's storage", other.inner_text("#out").strip() == "shut", other.inner_text("#msg"))
    check("no errors on the page", not errors, errors[:3])
    browser.close()
print(f"{len(failed)} failed" if failed else "all passed"); sys.exit(bool(failed))
