/* Classic beginner mistakes, and whether Stepframe explains them. Then programs without a mistake, which must get no message.
     node tests/advice.js */
const { runC } = require("../cvm.js");
const HEAD = "#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n#include <math.h>\n";

/* a program, the input if it has any, and what the message has to say */
const MISTAKES = [
  ["int main(void) { int x = 1; x == 2; return 0; }", /use|throws the answer away/],
  ["int main(void) { int x = 1; x + 1; return 0; }", /no effect/],
  ["void f(void) {} int main(void) { f; return 0; }", /without calling it/],
  ["int main(void) { int a[2] = {1, 2}, *p = a; *p++; return *p; }", /\(\*p\)\+\+/],
  ["int main(void) { int m[2][2] = {{1, 2}, {3, 4}}; return m[1, 0] != 0; }", /comma throws away/],
  ["int f(int a) { if (a) return 1; } int main(void) { return f(1); }", /without a 'return'/],
  ["int *f(void) { int a[3] = {1}; return a; } int main(void) { return f() != 0; }", /address of 'a'/],
  ["int f(int a[10]) { return sizeof a; } int main(void) { int a[10]; return f(a); }", /pointer inside this function/],
  ["int main(void) { char *s = malloc(20); memset(s, 0, sizeof(s)); free(s); return 0; }", /size of the pointer/],
  ["struct n { int v[9]; }; int main(void) { struct n *p = malloc(sizeof(p)); free(p); return 0; }", /sizeof\(\*p\)/],
  ["int main(void) { int n = 0; for (unsigned i = 3; i >= 0; i--) if (++n > 8) break; return n; }", /never negative/],
  ["int main(void) { unsigned char c = getchar(); return c != EOF; }", /EOF must be an int/, "x"],
  ["int main(void) { int a = -1; unsigned b = 1; return a < b; }", /-1 is compared with an unsigned number/],
  [
    'int main(void) { char s[] = "ab"; for (int i = 0; i < strlen(s) - 5; i++) if (i > 2) break; return 0; }',
    /below zero/,
  ],
  ["int main(void) { int a = 1, b = 2; double x = a / b; return x; }", /1 \/ 2 divides whole numbers/],
  ["int main(void) { double f = 50, c = 5 / 9 * (f - 32); return c; }", /5 \/ 9 divides whole numbers/],
  ["int main(void) { double x = 0.1 + 0.2; return x == 0.3; }", /almost the same/],
  ["int main(void) { float x = 0.1; return x == 0.1; }", /A float keeps about 7 digits/],
  ["int main(void) { int x = 5; return x & 1 == 0; }", /'==' before the '&'/],
  ["int main(void) { int a = 5, b = 5; return !a == b; }", /'!' only applies/],
  ["int main(void) { int x = 5; return 1 < x < 3; }", /answer of the first comparison/],
  ["int main(void) { int c = 65; return c == 66 || 67; }", /67 is not compared/],
  ["int main(void) { int x = 2; switch (x) { case 1 || 2: return 1; } return 0; }", /case of its own/],
  ["int main(void) { int x = 1; switch (x) { case 1: x = 5; case 2: x = 6; } return x; }", /no 'break'/],
  ["int main(void) {\n  int x = 0;\n  if (x)\n    x = 1;\n    x = 2;\n  return x;\n}", /not part of the 'if'/],
  ["int main(void) { char c = 'ab'; return c; }", /double quotes/],
  ["int main(void) { char c = 300; return c; }", /300 does not fit in a char/],
  ["int main(void) { int x = 3000000000; return x; }", /does not fit in an int/],
  ["int main(void) { int x = 2.7; return x; }", /2.7 becomes 2/],
  ["int main(void) { int x = 010; return x; }", /octal/],
  ["int main(void) { return 2 ^ 3; }", /XOR/],
  ["int main(void) { int x = 1; x =+ 2; return x; }", /no '=\+'/],
  ["int main(void) { int x = 1; return x << 40; }", /shifting an int by 40/],
  ["int main(void) { int x = 1, n = 40; return x << n; }", /was shifted by 40/],
  ['int main(void) { return 0; puts("x"); }', /can never run/],
  ["#define SQ(x) x * x\nint main(void) { return SQ(1 + 2); }", /around x in its definition/],
  ["#define SUM(a, b) a + b\nint main(void) { return SUM(1, 2) * 3; }", /around its whole definition/],
  ["#define N 5;\nint main(void) { int x = N return x; }", /the ';' is part of N/],
  ["int main(void) { int x = 5; if (x = 0) x = 1; return x; }", /assigns with '='/],
  ["int main(void) { char s[5]; fgets(s, 50, stdin); return 0; }", /has room for 5/, "ab\n"],
  ["int main(void) { int a[3]; for (int i = 0; i <= 3; i++) a[i] = i; return 0; }", /a\[3\] is outside the array/],
  ["int main(void) { int a[3] = {0}, *p = a; p[3] = 1; return 0; }", /p\[3\] is outside a/],
  [
    "void f(int *p, int n) { for (int i = 0; i <= n; i++) p[i] = 0; } int main(void) { int a[3]; f(a, 3); return 0; }",
    /the array a of main\(\)/,
  ],
  ["int main(void) { int *p; { int x = 4; p = &x; } return *p; }", /block \{ \} that x belongs to has ended/],
  ['int main(void) { char s[9] = "abcd"; memcpy(s + 1, s, 4); return 0; }', /overlap/],
  [
    'int main(void) { FILE *f = fopen("a", "w"); fputs("x", f); fclose(f); f = fopen("a", "r"); fputs("y", f); fclose(f); return 0; }',
    /"r"|reading/,
  ],
];

/* code that looks a little like the mistakes above, but is right */
const RIGHT = [
  "int main(void) { int x = 5, y = 3; if (x & 1 && y == 3) x = -1; unsigned u = -1; char c = 0xff; return u == -1 && c < 0; }",
  "int sign(int x) { if (x > 0) return 1; else if (x < 0) return -1; else return 0; } int main(void) { return sign(0); }",
  "int f(int x) { switch (x) { case 1: case 2: return 1; default: return 0; } } int main(void) { return f(3); }",
  "int f(int x) { while (1) { if (x > 9) return x; x++; } } int main(void) { return f(3) - 10; }",
  "int f(int x) { if (x) return 1; exit(0); } int main(void) { return f(1) - 1; }",
  "_Noreturn void die(void) { exit(0); } int f(int x) { if (x) return 1; die(); } int main(void) { return f(0); }",
  "int main(void) { int x = 1; switch (x) { case 1: x++; /* fall through */ case 2: x++; break; case 3: x--; } return x - 3; }",
  "int main(void) {\n  int x = 0;\n  if (x)\n    x = 1;\n  else\n    x = 2;\n  x = 3;\n\n  for (int i = 0; i < 3; i++)\n    x++;\n  return x - 6;\n}",
  "#define MAX(a, b) ((a) > (b) ? (a) : (b))\n#define SWAP(a, b) do { int t = a; a = b; b = t; } while (0)\nint main(void) { int x = 1, y = 2; SWAP(x, y); return MAX(x + 1, y & 1) * 2 - 6; }",
  "int main(void) { int a[4] = {1, 2, 3, 4}, s = 0; for (int *p = a, *e = a + 4; p != e; p++) s += *p; for (int *p = a + 4; p > a;) s -= *--p; return s; }",
  "int main(void) { int m[2][3] = {{0}}, *p = m[0]; for (int i = 0; i < 6; i++) p[i] = i; return m[1][2] - 5; }",
  "struct p { int x; char n[4]; struct p *next; }; int main(void) { struct p a[2] = {{0}}, *q = a; q++; q->next = a; q->n[3] = 0; return q->next->x; }",
  "int main(void) { for (int i = 0; i < 3; i++) { int t[2] = {i, i}, *p = t; p[1]++; if (i == 1) continue; } return 0; }",
  "int main(void) { double a = 7, b = 2; int n = 7; double x = a / b, y = n / 2.0, z = 6 / 3; return x == 3.5 && y == 3.5 && z == 2 ? 0 : 1; }",
  'int main(void) { char s[8]; if (fgets(s, sizeof s, stdin)) return 0; return snprintf(s, sizeof s, "%d", 5) - 1; }',
  "int main(void) { size_t n = 5; for (size_t i = n; i-- > 0;) n--; int k = 3; if (k < n) k = 0; return n; }",
  "int main(void) { char *s = malloc(8); memset(s, 0, 8 * sizeof(*s)); int x = 1 << 31 >> 31; free(s); return x + 1; }",
];

const said = (code, input = "") => {
  const r = runC(HEAD + code + "\n", input, 5000);
  const lines = `${r.warn || ""}${r.compile || ""}`.split("\n").filter((l) => /(warning|error): /.test(l));
  return [...lines, ...(r.steps || []).flatMap((s) => s.n || [])];
};
let failed = 0;
for (const [code, want, input] of MISTAKES) {
  const m = said(code, input);
  if (m.some((x) => want.test(x))) continue;
  failed++;
  console.log(`FAIL no message like ${want} for\n  ${code}\n  it said: ${m.join("\n           ") || "nothing"}`);
}
for (const code of RIGHT) {
  const m = said(code);
  if (!m.length) continue;
  failed++;
  console.log(`FAIL a needless message for\n  ${code}\n  ${m.join("\n  ")}`);
}
console.log(
  failed ? `${failed} failed` : `${MISTAKES.length} mistakes explained, ${RIGHT.length} correct programs left alone`,
);
process.exitCode = failed ? 1 : 0;
