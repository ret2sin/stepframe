#include <stdio.h>
#include <math.h>
#include <stdarg.h>
#include <string.h>
#include <stdlib.h>
#include <ctype.h>
#include <inttypes.h>
#define MAX(a,b) ((a)>(b)?(a):(b))
#define STR(x) #x
#define XSTR(x) STR(x)
#define CAT(a,b) a##b
#define LOG(fmt, ...) printf("[" fmt "]\n", ##__VA_ARGS__)
#define N 3
#if defined(N) && N > 2
#define YES 1
#else
#error no
#endif
static int sum(int n, ...) { va_list ap; va_start(ap, n); int s = 0; while (n--) s += va_arg(ap, int); va_end(ap); return s; }
static void say(const char *f, ...) { va_list ap; va_start(ap, f); vprintf(f, ap); va_end(ap); }
/*IN:12 -7 0x1f hello 3.25 z
second line here
99*/
int main(int argc, char **argv) {
    printf("%5d|%-5d|%05d|%+d|% d|%x|%X|%#x|%o|%#o\n", 42, 42, 42, 42, 42, 255, 255, 255, 8, 8);
    printf("%.3f|%10.2f|%-10.1f|%e|%g|%g|%g|%G\n", 3.14159, 2.5, 2.5, 12345.678, 0.0001, 1e10, 100000.0, 1e-10);
    printf("%.0f %.0f %.0f %.2f %.1f\n", 0.5, 1.5, 2.5, 0.125, 0.25); printf("%s|%10s|%-10s|%.2s|%c|%%\n", "hi", "hi", "hi", "hello", 'A');
    printf("%f %f %f\n", INFINITY, -INFINITY, 1e22); printf("%*d %.*f\n", 6, 7, 2, 1.0 / 3); printf("%hhd %hd %ld %lld %zu %" PRIu64 "\n", 300, 70000, 1L << 40, -1LL, sizeof(int), (uint64_t)-1); printf("%.10Lf\n", 1.5L);
    printf("%d %s %d %d\n", MAX(3, 7), XSTR(N), CAT(1, 2), YES); LOG("x"); LOG("%d %d", 1, 2); printf("%d\n", sum(4, 1, 2, 3, 4)); say("%s=%d %.1f\n", "k", 5, 2.5);
    int a, b, c; char w[16], z; double d; int r = scanf("%d %d %i %15s %lf %c", &a, &b, &c, w, &d, &z); printf("%d: %d %d %d %s %.2f %c\n", r, a, b, c, w, d, z); char line[64]; fgets(line, 64, stdin); fgets(line, 64, stdin); line[strcspn(line, "\n")] = 0; printf("<%s>\n", line);
    for (char *t = strtok(line, " "); t; t = strtok(NULL, " ")) printf("(%s)", t); puts(""); printf("%d %d\n", getchar(), getchar()); printf("%d\n", scanf("%d", &a));
    printf("%.6f %.6f %.6f %.6f\n", sin(1), pow(2, 0.5), fmod(7.5, 2), atan2(1, 2)); printf("%g %g %g %g\n", floor(-1.5), ceil(-1.5), round(-2.5), trunc(2.9)); srand(42); printf("%d %d %d\n", rand(), rand(), rand() % 100);
    char *e; printf("%ld %s\n", strtol("123abc", &e, 10), e); printf("%ld %lx %d %.3f\n", strtol("-0x1F", NULL, 16), strtoul("ff", 0, 16), atoi("  42x"), atof("3.5e2")); for (const char *p = "aB3 !"; *p; p++) printf("%d%d%d%d%c", !!isalpha(*p), !!isdigit(*p), !!isspace(*p), !!ispunct(*p), toupper(*p)); puts("");
    char o[8]; int n = snprintf(o, sizeof o, "%s", "truncated!"); printf("%d %s\n", n, o); int q1, q2; sscanf("10-20", "%d-%d", &q1, &q2); printf("%d\n", q1 + q2); printf("%s %d\n", __func__, argc); char set[9]; sscanf("abc123", "%8[a-z]", set); puts(set); printf("%5.1f%%\n", 45.678); printf("%p\n", NULL); printf("%#.3g %g\n", 1.0, 123456789.0);
    fprintf(stdout, "done\n"); return 0;
}
