"""Builds pylib/numpy.zip from numpy's own build for browsers, without its tests, type stubs and Fortran tools.
It loads the first time a program imports numpy.

    pip download numpy --no-deps --only-binary=:all: --python-version 3.14 --platform pyemscripten_2026_0_wasm32
    python3 tools/build_numpy.py numpy-*.whl

After a new version, also change NUMPY in pyworker.js."""
import pathlib, re, sys, zipfile
if len(sys.argv) != 2: sys.exit(__doc__)
OUT = pathlib.Path(__file__).resolve().parent.parent / "pylib" / "numpy.zip"
SKIP = re.compile(r"/tests?/|/_examples/|/include/|\.(pyi|pxd|pyx|a|h|c|ini|build|toml|md|typed)$|^numpy/(f2py|typing|distutils|testing/tests)/|_tests\.|/_simd\.|/conftest|dist-info/(?!METADATA|licenses|LICENSE)|\.exe$")
with zipfile.ZipFile(sys.argv[1]) as src, zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as out:
    for n in sorted(src.namelist()):
        if SKIP.search(n) or n.endswith("/"): continue
        i = zipfile.ZipInfo(n, (2026, 1, 1, 0, 0, 0)); i.compress_type = zipfile.ZIP_DEFLATED
        out.writestr(i, src.read(n), compresslevel=9)
z = zipfile.ZipFile(OUT)
print(len(z.namelist()), "files,", round(OUT.stat().st_size / 1e6, 2), "MB, unpacked", round(sum(i.file_size for i in z.infolist()) / 1e6, 1), "MB")
