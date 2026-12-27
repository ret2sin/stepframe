#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <float.h>
#include <libgen.h>
#include <locale.h>
#include <math.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdint.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
static int vs(const char *s, const char *f, ...) { va_list a; va_start(a, f); int r = vsscanf(s, f, a); va_end(a); return r; }
static int by(const void *a, const void *b, void *k) { return (*(const int *)a - *(const int *)b) * *(int *)k; }
static atomic_int hits;
int main(void) {
    char buf[64], *p, *q;
    /* streams */
    FILE *f = tmpfile();
    fprintf(f, "alpha,beta\n12 0x1p3 inf");
    rewind(f);
    fpos_t at;
    fscanf(f, "%5s", buf); printf("%s ", buf);
    fgetpos(f, &at);
    p = NULL; size_t n = 0;
    printf("%zd ", getdelim(&p, &n, 'a', f)); fputs(p, stdout); free(p);
    fsetpos(f, &at);
    fgets(buf, sizeof buf, f); fputs(buf, stdout);
    double d, e; int i;
    printf("%d ", fscanf(f, "%d %lf %lf", &i, &d, &e)); printf("%d %g %g\n", i, d, e);
    fgetc(f); printf("%d", !!feof(f)); clearerr(f); printf("%d\n", feof(f)); fclose(f);
    mkdir("box9", 0755); printf("%d %d\n", mkdir("box9", 0755), errno == EEXIST);
    f = fopen("box9/a.txt", "w"); fputs("12345", f); fclose(f);
    printf("%d ", rename("box9/a.txt", "box9/b.txt"));
    f = fopen("box9/a.txt", "r"); printf("%d %s\n", f == NULL, strerror(errno));
    struct stat st; stat("box9/b.txt", &st); printf("%ld %d %d ", (long)st.st_size, S_ISREG(st.st_mode), S_ISDIR(st.st_mode));
    stat("box9", &st); printf("%d\n", S_ISDIR(st.st_mode) != 0);
    DIR *dir = opendir("box9"); int files = 0; struct dirent *de;
    while ((de = readdir(dir))) if (de->d_name[0] != '.') { files++; printf("%s %d ", de->d_name, de->d_type == DT_REG); }
    closedir(dir); printf("%d\n", files);
    printf("%d %d ", rmdir("box9"), errno == ENOTEMPTY); printf("%d ", unlink("box9/b.txt")); printf("%d\n", rmdir("box9"));
    f = fopen("nodir9/x", "w"); printf("%d %d\n", f == NULL, errno == ENOENT);
    f = fopen("ro9.txt", "w"); printf("%d ", fgetc(f)); printf("%d ", !!ferror(f)); fputs("hey", f); fclose(f);
    f = fopen("ro9.txt", "r"); printf("%d %d ", fputs("no", f), fputc('x', f)); printf("%zu ", fwrite("ab", 1, 2, f)); clearerr(f);
    f = freopen("ro9.txt", "a+", f); fputs("+you", f); rewind(f); fgets(buf, 20, f); puts(buf); fclose(f); remove("ro9.txt");
    int fd[2]; pipe(fd); write(fd[1], "through", 7); close(fd[1]); n = read(fd[0], buf, 20); buf[n] = 0; printf("%s %zd\n", buf, read(fd[0], buf, 5)); close(fd[0]);
    f = fdopen(dup(1), "w"); fflush(stdout); fprintf(f, "dup\n"); fflush(f); dprintf(1, "%s-%d\n", "fd", 1);
    /* text */
    asprintf(&p, "%05d|%s", 42, "x"); puts(p); free(p);
    printf("%d %d\n", vs("7 up", "%d %s", &i, buf), i);
    char s[] = "a,b,,c"; q = s; while ((p = strsep(&q, ","))) printf("<%s>", p);
    printf("%s %s %s\n", strcasestr("Hello World", "WOR"), strchrnul("abc", 'z')[0] ? "no" : "end", (char *)memrchr("abcabc", 'b', 6));
    printf("%zu ", strlcpy(buf, "truncate me", 6)); printf("%s ", buf); printf("%zu %s\n", strlcat(buf, "XYZ", 8), buf);
    printf("%s %s %d\n", strsignal(11), (char *)memmem("needle in hay", 13, "in", 2), strcoll("a", "b") < 0);
    char path[] = "/usr/lib/x.so/", path2[] = "/usr/lib/x.so"; printf("%s %s\n", basename(path), dirname(path2));
    /* numbers */
    printf("%g %g %Lg %.3f\n", strtod("0x1.8p1z", &p), strtof("1e50", NULL), strtold("2.5", NULL), strtod("-inf", NULL)); printf("%s\n", p);
    printf("%" PRIdMAX " %" PRIuMAX "\n", strtoimax("-99", NULL, 10), strtoumax("77", NULL, 8));
    unsigned seed = 7; printf("%d %d ", rand_r(&seed), rand_r(&seed)); srand48(3); printf("%f %ld %ld\n", drand48(), lrand48(), mrand48());
    int v[] = {3, 1, 2}, down = -1; qsort_r(v, 3, sizeof *v, by, &down); printf("%d%d%d\n", v[0], v[1], v[2]);
    int ex; double m = frexp(48.0, &ex), w; printf("%g %d %g %g ", m, ex, ldexp(m, 3), modf(-3.25, &w)); printf("%g\n", w);
    printf("%.6f %.6f %.1f %.6f %ld %Lf\n", erf(0.5), lgamma(4.5), tgamma(6), fma(0.1, 10, -1) * 1e17, lrint(2.5), sqrtl(2.0L));
    /* the rest */
    setenv("ZED9", "one", 1); setenv("ZED9", "two", 0); printf("%s ", getenv("ZED9")); unsetenv("ZED9"); printf("%d\n", getenv("ZED9") == NULL);
    struct tm t = {0}; p = strptime("2026-12-27 21:05:09 rest", "%Y-%m-%d %H:%M:%S", &t); printf("%d %d %d %d%s\n", t.tm_year, t.tm_mon, t.tm_mday, t.tm_hour, p);
    printf("%s %s\n", setlocale(LC_ALL, "C"), localeconv()->decimal_point);
    atomic_fetch_add(&hits, 5); atomic_store(&hits, atomic_load(&hits) + 1); int was = atomic_exchange(&hits, 9); printf("%d %d\n", was, hits);
    void *al; posix_memalign(&al, 64, 100); printf("%d\n", al != NULL); free(al);
    printf("[%.0e][%#.0f][%.1a][%+p]\n", 2.5, 3.0, 1.99, (void *)16);
    return 0;
}
