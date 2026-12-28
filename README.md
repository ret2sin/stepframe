<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo-light.svg" alt="Stepframe" height="64">
  </picture>
</h1>

See what every line of C or Python does to memory.

Paste a program, press **Run**, and step through it. The stack, the heap, pointers and arrays are drawn beside the code and change as you go. Everything runs in your browser: there is no server, and your code is not sent anywhere.

**Try it: https://ret2sin.github.io/stepframe/**

![Stepframe stopped inside a C program that adds songs to playlists, with the condition 2 > 2 false beside the code](docs/screenshot.png)

## What it does

| Feature | What you get |
| :-- | :-- |
| **Steps both ways** | Forwards and backwards through C and Python, with all memory drawn. |
| **Large arrays** | They wrap into rows you can read and scroll. Long programs are fine too. |
| **Shows why** | See what each line read, what it changed, and why a condition was true or false. |
| **Explains&nbsp;C&nbsp;mistakes** | From `=` instead of `==` to use after free. |
| **Real C memory** | Laid out like gcc and glibc do, so you can watch an overflow happen. |

## Limits

| Part | What to expect |
| :-- | :-- |
| **C** | C17 with common GNU extensions, in this project's own interpreter, not gcc. |
| **Not in C** | Threads, `fork`, sockets, inline assembly, complex numbers and wide strings. |
| **Python** | CPython 3.14 with the standard library and numpy, and no other packages. |
| **Run&nbsp;length** | 5,000 steps, or 50,000 if you let it go on, and 20 seconds. |

<details>
<summary>More detail</summary>

- The C engine passes 1,439 of the 1,660 programs in GCC's `gcc.c-torture/execute` tests that were tried. 187 of the others use features it does not support, and 34 fail, mostly over features only GCC has.
- `system()` and `exec` print what they would have run. Signals work when the program sends them itself, and sleeping takes no time.
- C functions can be about 1,000 calls deep in Chrome.
- The first load of Python is about 15 MB, and numpy is another 3 MB for programs that import it. As on any 32-bit system, numpy's integers have 32 bits unless you ask for 64.

</details>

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
