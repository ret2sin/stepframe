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

- **Large arrays stay readable.** They wrap into numbered rows and scroll in place, and you can jump to any index.
- **There is no limit on the length of your code.** A program of 1 MB still runs.
- **C mistakes are explained.** Stepframe points out indexes outside an array, also when they go through a pointer, use after free, double free, values read before they were set, and strings that overflow their buffer. It explains what beginners trip over most: `=` for `==`, a missing `break`, `1 < x < 3`, `x = 1 / 2`, a function that does not return a value, a macro without parentheses. It also warns where gcc would stop, as with a missing `#include`, and where C gives no fixed result, as in `i = i++ + ++i`. When a return address is overwritten, you see it happen. Variables sit on the stack in the order that gcc gives them with `-O0 -fno-stack-protector`, so an overflow, or a format string such as `%8$p`, reaches the same things. The whole layout was the same for 1,050 of 1,200 random functions compared with gcc 13.
- **Every value has a history.** Click one to see each time it changed, and jump to the step that did it.
- **Data keeps its shape.** A linked list is a row, a tree branches out from its root, and the chains of a hash table are rows beside it. Boxes stay where they are while the program changes the arrows between them, and arrows go around boxes, not over them. Point at a pointer or an object to pick out its arrows.
- **You can see raw memory.** C values can be shown with their addresses, or byte by byte. The Chunks view shows the heap the way a debugger does: every chunk in order with its header and flags, and the tcache, fastbins and bins.
- **The heap is glibc's.** malloc, free, calloc, realloc, memalign, mmap and sbrk are a working copy of glibc 2.39's ptmalloc. Chunk headers, the tcache and its safe-linking, fastbins and the sorted bins are real bytes in memory, so a program that overruns a block or overwrites a free one meets the same abort ("free(): invalid pointer", "corrupted size vs. prev_size") and the same recycled addresses it would in a real program.
- **It asks when the program asks.** At `scanf` or `input()` the program stops, and you type the answer.
- **It plays by itself.** Press Play, choose a speed, and set breakpoints to stop at. **Over** runs a call without showing its steps, and **Out** goes on until the function has returned.
- **Arguments** for `main` or `sys.argv` have a box of their own, which is there when the code looks at them.
- **Open and save files.** Ctrl+S saves the program under its own name.
- **Share links** hold the program, its input and the current step. The code is inside the link, so nothing is stored anywhere.
- **It fits in your own page.** Share also copies a frame for a course page or a blog, with the program ready to step through.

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
