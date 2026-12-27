/* Where gcc puts variables decides what an overflow reaches. This is built with -O0 -fno-stack-protector. */
#include <stdio.h>
#include <string.h>

int after(char *text) {
    char name[16];
    int ok = 0; /* above the array, though it is declared below it */
    strcpy(name, text);
    return ok;
}
int apart(void) {
    int seen = 7;
    char a[8] = "aaaaaaa", b[8] = "bbbbbbb";
    memcpy(b, "0123456789AB", 13);
    printf("%s %s\n", a, b);
    int *p = &seen;
    return *p;
}
void leak(char *text) {
    char copy[64];
    strcpy(copy, text);
    printf(copy);
}
int main(void) {
    printf("%x\n", after("AAAAAAAAAAAAAAAAAAAAAAAAAAAAB"));
    printf("%d\n", apart());
    leak("ABCDEFGH %8$p %9$p\n");
    long one = 1, two = 2, three = 3;
    printf("%ld %6$ld %7$ld %8$ld\n", one + two + three);
    return 0;
}
