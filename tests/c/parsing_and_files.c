#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <errno.h>
#include <stdarg.h>
#include <setjmp.h>
/*IN:3 + 4 * (2 - 1)
10 / 4
2 ^ 3 ^ 2
7 / 0
(1 + 2
-3 * -(2)
q
alice,30,1.5
bob,x,2
carol,41,3.25
*/
static const char *p; static jmp_buf err; static char msg[64];
static void fail(const char *f, ...) { va_list ap; va_start(ap, f); vsnprintf(msg, sizeof msg, f, ap); va_end(ap); longjmp(err, 1); }
static double expr(void);
static void ws(void) { while (isspace((unsigned char)*p)) p++; }
static double atom(void) { ws(); if (*p == '-') { p++; return -atom(); } if (*p == '(') { p++; double v = expr(); ws(); if (*p != ')') fail("expected ) but found '%c'", *p ? *p : '$'); p++; return v; } char *e; double v = strtod(p, &e); if (e == p) fail("unexpected '%c'", *p ? *p : '$'); p = e; return v; }
static double power(void) { double b = atom(); ws(); if (*p == '^') { p++; double e = power(), r = 1; for (int i = 0; i < (int)e; i++) r *= b; return r; } return b; }
static double term(void) { double v = power(); for (;;) { ws(); if (*p == '*') { p++; v *= power(); } else if (*p == '/') { p++; double d = power(); if (d == 0) fail("division by zero"); v /= d; } else return v; } }
static double expr(void) { double v = term(); for (;;) { ws(); if (*p == '+') { p++; v += term(); } else if (*p == '-') { p++; v -= term(); } else return v; } }
enum Tok { T_NUM, T_ID, T_OP, T_END }; static const char *names[] = {[T_NUM] = "num", [T_ID] = "id", [T_OP] = "op", [T_END] = "end"};
enum Tok lex(const char **s, char *buf) { while (**s == ' ') ++*s; if (!**s) return T_END; char *b = buf; if (isdigit(**s)) { while (isdigit(**s)) *b++ = *(*s)++; *b = 0; return T_NUM; } if (isalpha(**s) || **s == '_') { while (isalnum(**s) || **s == '_') *b++ = *(*s)++; *b = 0; return T_ID; } *b++ = *(*s)++; *b = 0; return T_OP; }
int rpn(char *s) { int st[16], n = 0; for (char *t = strtok(s, " "); t; t = strtok(NULL, " ")) { if (isdigit(*t) || (*t == '-' && t[1])) { st[n++] = atoi(t); continue; } int b = st[--n], a = st[--n]; switch (*t) { case '+': st[n++] = a + b; break; case '-': st[n++] = a - b; break; case '*': st[n++] = a * b; break; case '/': st[n++] = a / b; break; default: return -1; } } return st[0]; }
int main(void) {
    char line[128]; while (fgets(line, sizeof line, stdin)) { line[strcspn(line, "\r\n")] = '\0'; if (!strcmp(line, "q")) break; p = line; if (setjmp(err)) { printf("error: %s\n", msg); continue; } double v = expr(); ws(); if (*p) fail("junk '%s'", p); printf("%s = %g\n", line, v); }
    while (fgets(line, sizeof line, stdin)) { char name[32]; int age; float score; int n = sscanf(line, "%31[^,],%d,%f", name, &age, &score); if (n == 3) printf("%-8s%4d%8.2f\n", name, age, score); else printf("bad line (%d): %s", n, line); }
    const char *src = "x1 = foo(42) + _b;"; char buf[32]; enum Tok t; while ((t = lex(&src, buf)) != T_END) printf("%s:%s ", names[t], buf); puts(""); char r[] = "5 1 2 + 4 * + 3 -"; printf("%d\n", rpn(r)); errno = 0; long big = strtol("99999999999999999999", NULL, 10); printf("%ld %d\n", big, errno == ERANGE); char *end; printf("%ld", strtol("0x1fz", &end, 0)); printf(" %s %ld\n", end, strtol("  -077", NULL, 8));
    char path[] = "/usr/local/bin/tool.tar.gz"; char *base = strrchr(path, '/') + 1, *dot = strchr(base, '.'); printf("%s | %.*s | %s\n", base, (int)(dot - base), base, dot); char w[] = "racecar"; int ok = 1; for (size_t i = 0, j = strlen(w) - 1; i < j; i++, j--) if (w[i] != w[j]) ok = 0; printf("%d %s\n", ok, strstr("hello world", "o w")); int c[26] = {0}; for (const char *q = "Hello, World"; *q; q++) if (isalpha(*q)) c[tolower(*q) - 'a']++; for (int i = 0; i < 26; i++) if (c[i] > 1) printf("%c%d", 'a' + i, c[i]); puts("");
    char *lines[3]; int nl = 0; char doc[] = "one\ntwo\nthree"; char *sv; for (char *q = strtok_r(doc, "\n", &sv); q; q = strtok_r(NULL, "\n", &sv)) lines[nl++] = q; for (int i = nl; i--;) printf("%s ", lines[i]); puts(""); FILE *f = fopen("/tmp/_sf_t.bin", "wb+"); int nums[4] = {1, 2, 3, 4}, back[4] = {0}; fwrite(nums, sizeof(int), 4, f); fseek(f, 2 * sizeof(int), SEEK_SET); printf("%zu %ld ", fread(back, sizeof(int), 4, f), ftell(f)); printf("%d %d %d\n", back[0], back[1], feof(f) != 0); rewind(f); fprintf(f, "%05d", 77); fclose(f); f = fopen("/tmp/_sf_t.bin", "a"); fputs("tail", f); fclose(f); f = fopen("/tmp/_sf_t.bin", "r"); int ch, cnt = 0; while ((ch = fgetc(f)) != EOF) cnt++; printf("%d\n", cnt); fclose(f); remove("/tmp/_sf_t.bin"); return 0;
}
