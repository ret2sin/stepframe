"""Builds pylib/ from Pyodide's standard library: plain source text, one file per line, in two parts.
core.json loads with Python. extra.json loads the first time a program imports something from it.

    npm pack pyodide                     then unpack it, and unzip python_stdlib.zip from it into a folder
    python3 tools/build_pylib.py FOLDER

After a new Pyodide version, also copy pyodide.mjs, pyodide.asm.mjs and pyodide.asm.wasm into pyodide/, and change VERSION,
SIZES and the lock file details in pyworker.js."""
import json, os, pathlib, sys
if len(sys.argv) != 2: sys.exit(__doc__)
SRC, OUT = pathlib.Path(sys.argv[1]), pathlib.Path(__file__).resolve().parent.parent / 'pylib'
EXTRA = set('''multiprocessing _pyrepl xmlrpc wsgiref imaplib ftplib poplib smtplib mailbox pydoc sqlite3 ctypes webbrowser xml http html
email urllib socketserver unittest pdb bdb cmd code rlcompleter doctest tarfile zipapp pickletools profile cProfile pstats trace optparse
modulefinder plistlib netrc mimetypes nturl2path pyclbr compileall py_compile tracemalloc wave tty pty stringprep tabnanny symtable _pyio
_pydatetime antigravity sysconfig _sysconfigdata__emscripten_wasm32-emscripten'''.split())
ENC = set('''__init__ aliases ascii base64_codec charmap cp1252 hex_codec idna iso8859_1 latin_1 punycode raw_unicode_escape rot_13 undefined
unicode_escape utf_16 utf_16_be utf_16_le utf_32 utf_32_be utf_32_le utf_7 utf_8 utf_8_sig zlib_codec _win_cp_codecs'''.split())
core, extra = {}, {}
for f in sorted(SRC.rglob('*')):
    if not f.is_file() or f.suffix not in ('.py', '.pyi', '.typed'): continue
    rel = f.relative_to(SRC).as_posix(); top = rel.split('/')[0].removesuffix('.py')
    if '/test' in rel or f.suffix != '.py': continue
    lazy = top in EXTRA or top == 'encodings' and f.stem not in ENC
    (extra if lazy else core)[rel] = f.read_text(encoding='utf-8')
OUT.mkdir(exist_ok=True)
for name, d in (('core', core), ('extra', extra)):
    with open(OUT / f'{name}.json', 'w', encoding='utf-8') as fh:
        fh.write('{\n' + ',\n'.join(json.dumps(k) + ': ' + json.dumps(v, ensure_ascii=False) for k, v in d.items()) + '\n}\n')
names = sorted({k.split('/')[0].removesuffix('.py') for k in extra} - {'encodings'}) + sorted('encodings.' + k.split('/')[1][:-3] for k in extra if k.startswith('encodings/'))
(OUT / 'extra-names.json').write_text(json.dumps(names))
for f in OUT.iterdir(): print(f.name, round(f.stat().st_size / 1e6, 2), 'MB')
print(len(core), len(extra))
