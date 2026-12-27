#include <stdio.h>
#include <setjmp.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
static jmp_buf jb, jc; static int depth;
static void dive(int n) { depth++; if (n == 0) longjmp(jb, 7); dive(n - 1); }
static int tryit(int bad) { int volatile x = 1; if (setjmp(jc) == 0) { x = 2; if (bad) longjmp(jc, 1); return x; } else { return x * 100; } }
struct S { char n; char d[]; } fs = {'x', "flexible"}; struct BF { unsigned a : 3; unsigned long b : 20; } bf = {5, 9};
#define P(fmt, args...) printf(fmt, ##args)
enum { false_, true_ }; typedef int bool; 
int main() {
    int r = setjmp(jb); if (r) { printf("back %d %d\n", r, depth); } else { puts("first"); dive(5); puts("never"); }
    printf("%d %d\n", tryit(0), tryit(1)); void *m = (void *)-1; printf("%d %p %d\n", m == (void *)-1, m, (intptr_t)m == -1); char *q = m; q++; printf("%d\n", q == NULL); uintptr_t u = 0xdeadbeefcafebabeUL; void *w = (void *)u; printf("%p %lx\n", w, (uintptr_t)w ^ 1); void *arr[2] = {w, m}; printf("%p %p\n", arr[0], arr[1]);
    puts(fs.d); printf("%d %d\n", bf.a - 6 < 0, bf.b - 10 < 0); P("plain\n"); P("%d %s\n", 3, "args"); int o; int ov = __builtin_add_overflow(2147483647, 1, &o); printf("%d %d", ov, o); ov = __builtin_mul_overflow(3, 4, &o); printf(" %d %d\n", ov, o); switch (0x1234567890abcdefUL) { case 0x1234567890abcdeeUL: puts("no"); break; case 0x1234567890abcdefUL: puts("yes"); } switch (-5) { case -10 ... -2: puts("neg"); break; default: puts("def"); } bool t = 7; printf("%d\n", t);
    static void *ops[] = {&&inc, &&dbl, &&end}; int pc = 0, acc = 1; const unsigned char prog[] = {0, 1, 1, 0, 2}; goto *ops[prog[pc++]]; inc: acc++; goto *ops[prog[pc++]]; dbl: acc *= 2; goto *ops[prog[pc++]]; end: printf("vm %d\n", acc);
    for (int i = 0; i < 3; i++) { int v = setjmp(jc); if (v < 2) longjmp(jc, v + 1); printf("i%d v%d\n", i, v); } return 0;
}
