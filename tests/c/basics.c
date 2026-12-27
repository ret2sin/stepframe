#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <limits.h>
#include <stdbool.h>
#include <stddef.h>
typedef struct Node { int v; struct Node *next; } Node;
typedef struct { char name[12]; int hp; struct { float x, y; } pos; unsigned a:3; int b:5; unsigned long long c:40; } Unit;
typedef union { uint32_t u; float f; uint8_t b[4]; } U;
struct P { char c; double d; short s; };
enum Color { RED, GREEN = 5, BLUE };
static int counter(void) { static int n = 10; return n++; }
int cmp(const void *a, const void *b) { return *(const int *)a - *(const int *)b; }
int apply(int (*f)(int, int), int a, int b) { return f(a, b); }
int add(int a, int b) { return a + b; }
int (*pick(int w))(int, int) { return w ? add : NULL; }
int g1 = 3, garr[] = {1, 2, 3, [6] = 9}, *gp = &garr[2];
const char *names[] = {"zero", "one", "two"};
struct P mk(int k) { struct P p = {.d = k * 1.5, .c = 'x'}; p.s = k; return p; }
int fact(int n) { return n < 2 ? 1 : n * fact(n - 1); }
int main(void) {
    printf("%zu %zu %zu %zu\n", sizeof(Unit), sizeof(struct P), sizeof garr / sizeof *garr, offsetof(struct P, s));
    Unit u = {"rex", 10, {1.5, 2}, 5, -3, 0xABCDEF1234ULL}; u.a = 9; u.b = 15; u.b++; 
    printf("%s %d %.2f %.2f %u %d %llx\n", u.name, u.hp, u.pos.x, u.pos.y, u.a, u.b, (unsigned long long)u.c);
    U w; w.f = 1.0f; printf("%08x %d\n", w.u, w.b[3]);
    int a[] = {5, 3, 9, 1, -4, 7}; qsort(a, 6, sizeof *a, cmp); for (int i = 0; i < 6; i++) printf("%d ", a[i]); puts("");
    int key = 7, *hit = bsearch(&key, a, 6, sizeof(int), cmp); printf("%td\n", hit - a);
    Node *h = NULL; for (int i = 0; i < 5; i++) { Node *n = malloc(sizeof *n); *n = (Node){i, h}; h = n; } for (Node *n = h; n; n = n->next) printf("%d,", n->v); while (h) { Node *t = h->next; free(h); h = t; } puts("");
    printf("%d %d %d\n", counter(), apply(add, 2, 3), pick(1)(4, 5)); printf("%d\n", counter());
    unsigned x = 0; x--; printf("%u %d %d\n", x, x > 0, -1 < 1u); printf("%d %d %d %d\n", INT_MAX + 1 < 0, (char)200, (unsigned char)-1, (short)70000);
    long long ll = LLONG_MIN; printf("%lld %llu %ld\n", ll, (unsigned long long)ll, -7L / 2); printf("%d %d %d %u\n", -7 / 2, -7 % 3, -8 >> 1, -8u >> 28);
    printf("%s %s %d %c\n", names[1], names[2] + 1, *gp, "hello"[1]); struct P p = mk(4), q; q = p; printf("%c %g %d %g\n", q.c, q.d, q.s, mk(2).d);
    int m[3][4] = {{1, 2}, {3, 4, 5}, 6, 7}; int s = 0; for (int i = 0; i < 3; i++) for (int j = 0; j < 4; j++) s = s * 3 + m[i][j]; printf("%d %d\n", s, *(*(m + 1) + 2));
    int (*row)[4] = m; row++; printf("%d %zu\n", (*row)[1], sizeof *row);
    switch (3) { case 1: puts("1"); case 3: puts("3"); case 4: puts("4"); break; default: puts("d"); }
    int k = 0; again: k++; if (k < 3) goto again; printf("k=%d\n", k); for (int i = 0;; i++) { if (i == 2) continue; if (i > 4) break; printf("%d", i); } puts("");
    do k--; while (k > 0); printf("%d %d\n", k, fact(10)); bool b = 5; printf("%d %d\n", b, !b); enum Color c = BLUE; printf("%d\n", c);
    char buf[32]; strcpy(buf, "abc"); strcat(buf, "def"); printf("%zu %s %d %s\n", strlen(buf), buf, strcmp("a", "b") < 0, strchr(buf, 'd')); int n = 4; int vla[n][n + 1]; for (int i = 0; i < n; i++) for (int j = 0; j <= n; j++) vla[i][j] = i * j; printf("%d %zu\n", vla[3][4], sizeof vla);
    int i = 5; i += i++ * 0 + 2; int *ip = &i; (*ip)--; printf("%d %d\n", i, (1, 2, 3)); printf("%d\n", garr[6] + g1); float f = 0.1f; double d = 0.1; printf("%d %.10f %.17g\n", f == d, f, d); printf("%d %d\n", (int)3.99, (int)-3.99); printf("%lu\n", (unsigned long)3e9);
    return 42;
}
