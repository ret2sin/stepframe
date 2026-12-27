/* Ways to declare things: functions without a prototype, arrays that point at themselves, joined lines, names of headers that
   are not included, and errno from <math.h>. */
#include <errno.h>
#include <float.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int add();
long mix();
void set();
int scale(a, b, c)
double a;
int b, c;
{
    return (int)(a * b) + c;
}

struct node {
    int value;
    struct node *next;
};
struct node ring[3] = {{1, &ring[1]}, {2, &ring[2]}, {3, ring}};
struct node chain[] = {{10, chain + 1}, {20, &chain[2]}, {30, NULL}};
void *self = &self;

int INT_MAX_USED = 0;
int PATH_MAX = 7;
enum { CHAR_BIT = 5 };
void assert(int ok) { printf("my own assert %d\n", ok); }

#pragma pack(1)
struct tight {
    char c;
    int i;
};
#pragma pack()
static __thread int per_thread = 3;

int main(void) {
    printf("%d %ld\n", add(2, 3), mix(1L, 2, 3.5, 4));
    int (*any)() = add;
    printf("%d %d\n", any(7, 8), later(9, 1, 2));
    int numbers[2] = {0, 0};
    set(numbers, 1, 42);
    printf("%d %d\n", numbers[1], scale(2.5, 4, 1));

    struct node *p = ring;
    for (int i = 0; i < 5; i++, p = p->next) printf("%d ", p->value);
    for (p = chain; p; p = p->next) printf("%d ", p->value);
    struct node local[] = {{5, &local[1]}, {6, &local[0]}};
    printf("%d %d\n", local[0].next->value, local[1].next->value);
    void *loop[] = {&loop[1], loop};
    printf("%d %d %d\n", loop[0] == &loop[1], loop[1] == loop, self == &self);

    printf("one \
two\n");
    // this comment goes on \
    printf("not printed\n");
    printf("%s\n", "a\
b" "c");
    int digraph<:2:> = <%1, 2%>;
    printf("%d\n", digraph<:1:>);

    assert(CHAR_BIT);
    printf("%d %d %zu %d\n", PATH_MAX, INT_MAX_USED, sizeof(struct tight), per_thread);

    volatile double minus = -1, zero = 0, huge = 1e200, one = 1; /* volatile: gcc must not work these out itself */
    double r = sqrt(minus);
    printf("%d %d\n", errno == EDOM, r != r);
    errno = 0;
    r = log(zero);
    printf("%d %f\n", errno == ERANGE, r);
    errno = 0;
    r = pow(huge, 2);
    printf("%d %f %s\n", errno, r, strerror(errno));
    errno = 0;
    r = pow(one, INFINITY) + exp(1);
    printf("%d %.4f %.4f %d %d\n", errno, r, M_PI_2, FLT_DIG, DBL_MANT_DIG);
    srandom(5);
    long x = random();
    srand(5);
    printf("%d\n", x == rand());
    return 0;
}
int later(int a, int b, int c) { return a * 100 + b * 10 + c; }
int add(int a, int b) { return a + b; }
long mix(long a, int b, double c, int d) { return a * 1000 + b * 100 + (long)(c * 10) + d; }
void set(int *list, int at, int value) { list[at] = value; }
