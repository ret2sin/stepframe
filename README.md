<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo-light.svg" alt="Stepframe" height="64">
  </picture>
</h1>

See what every line of C or Python does to memory.

Paste a program, press **Run**, and step through it. The stack, the heap, pointers and arrays are drawn beside the code and change as you go. Everything runs in your browser: there is no server, and your code is not sent anywhere.

**Try it: https://ret2sin.github.io/stepframe/**

![Stepframe stopped inside a C program that builds a linked list](docs/screenshot.png)

## What it does

- **Large arrays stay readable.** They wrap into numbered rows, scroll in place, jump to any index.
- **No limit on code length.** A 1 MB program still runs.
- **C mistakes are explained.** Out-of-bounds (through a pointer too), use after free, double free, uninitialized reads, buffer overflows. Plus the classic beginner slips — `=` for `==`, missing `break`, `1 < x < 3`, `x = 1 / 2`, no return value, a macro without parentheses — and where gcc would stop (missing `#include`) or C is undefined (`i = i++ + ++i`).
- **Real stack layout.** Variables sit where gcc puts them at `-O0 -fno-stack-protector`, so an overflow or a `%8$p` format string reaches the same things, and overwritten return addresses show. Matched gcc 13 on 1,050 of 1,200 random functions.
- **The heap is glibc's.** malloc/free/calloc/realloc/memalign/mmap/sbrk are a working copy of glibc 2.39 ptmalloc — real chunk headers, tcache with safe-linking, fastbins and sorted bins — so overruns and bad frees hit the same aborts and recycled addresses as a real program. The **Chunks** view shows every chunk and the free lists.
- **You see why, not just what.** The name of an index, such as `i` or `mid`, sits at the element it stands for and moves with it. What a line read turns blue, what it changed turns yellow with the old value in front (`2 → 3`), and a condition shows its values beside the code: `3 > 2 true`.
- **Every value has a history.** Click one to see each change and jump to the step that did it.
- **Data keeps its shape.** Linked lists, trees and hash-table chains lay out as rows; boxes stay put while arrows change, and arrows go around boxes. Point at one to pick out its arrows.
- **Raw memory.** C values with addresses, or byte by byte.
- **It asks when the program asks.** `scanf` or `input()` stops and you type the answer.
- **It plays by itself.** Play at a chosen speed, with breakpoints; **Over** skips a call, **Out** runs to return.
- **Arguments** for `main` or `sys.argv` get their own box.
- **Open and save files.** Ctrl+S saves under the program's name.
- **Share links** hold the program, its input and the step — all in the link, nothing stored.
- **Fits in your own page.** Share also copies an embeddable frame.

## What it does not do


- **C runs in an interpreter written for this project, not in gcc.** It follows C17 with common GNU extensions and the memory layout of 64-bit Linux. It passes 1,439 of the 1,660 programs in GCC's `gcc.c-torture/execute` tests that were tried. 187 of the others use features it does not support, and 34 fail, mostly over features only GCC has.
- Threads, `fork`, sockets, inline assembly, complex numbers and wide strings are not supported in C. `system()` and `exec` print what they would have run. Signals work when the program sends them itself, and sleeping takes no time.
- Python is CPython 3.14 with the standard library and numpy, and no other packages. Its first load is about 15 MB, and numpy is another 3 MB for programs that import it. As on any 32-bit system, numpy's integers have 32 bits unless you ask for 64.
- A run stops after 5,000 steps, and you can let it go on to 50,000. It also stops after 20 seconds. C functions can be about 1,000 calls deep in Chrome.

If a result differs from what gcc or Python gives, please [open an issue](https://github.com/ret2sin/stepframe/issues/new).

## Run it yourself

It is a set of static files with no build step. Browsers do not allow it to run straight from a folder, so serve it:

```sh
git clone https://github.com/ret2sin/stepframe
cd stepframe
python3 -m http.server 8000
```

Then open http://localhost:8000.

## How it works

| File | What it is |
| --- | --- |
| `index.html`, `app.js` | The page: editor, steps, drawing, share links |
| `layout.js` | Where the boxes go, and how arrows get around them |
| `history.js` | The panel that shows each time a value changed |
| `keys.js` | Keys in the editor: indenting, comments, closing brackets |
| `cvm.js` | The C engine: preprocessor, parser, interpreter and C library |
| `pyworker.js`, `pytrace.txt` | Loads Python and records every step. `pytrace.txt` is Python source; some hosts refuse to serve `.py` files. |
| `examples.js` | The example programs |
| `pyodide/`, `pylib/` | CPython compiled to WebAssembly, its standard library, and numpy |

Both engines run in a web worker and record the whole run first, which is why you can step backwards.

A share link can hold anyone's program, and Python can reach the browser's JavaScript. Three things keep such a program contained: the page's Content-Security-Policy blocks every other site, the worker gives up its network and storage functions before any program runs, and an unrelated program gets a new worker, so nothing left behind can see it. The C engine is an interpreter with no way to reach the browser.

## Tests

```sh
npm test                                  # C programs against gcc's results, messages, damaged programs
pip install playwright
playwright install chromium
python3 tests/browser.py                  # the page in a real browser
```

After changing a script, run `npm run stamp`. It updates the version stamp in `index.html`, so that visitors do not keep an old copy.

## License

Stepframe is under the [MIT license](LICENSE). `pyodide/` is from [Pyodide](https://github.com/pyodide/pyodide) under the Mozilla Public License 2.0, and `pylib/` is the standard library of [CPython](https://github.com/python/cpython) under the PSF license, with [NumPy](https://github.com/numpy/numpy) under the BSD license. Their texts are in [LICENSES.txt](LICENSES.txt).

Made by [ret2sin](https://github.com/ret2sin). Inspired by [Python Tutor](https://pythontutor.com), and not connected with it.
