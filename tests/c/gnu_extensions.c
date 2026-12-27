#include <stdio.h>
#include <stdlib.h>
#include <stddef.h>
#include <string.h>
#include <stdint.h>
#define container_of(p, t, m) ({ const typeof(((t *)0)->m) *__p = (p); (t *)((char *)__p - offsetof(t, m)); })
#define min(a, b) ({ typeof(a) _a = (a); typeof(b) _b = (b); _a < _b ? _a : _b; })
struct list_head { struct list_head *next, *prev; }; struct item { int id; struct list_head node; };
struct __attribute__((packed)) Pk { char c; int i; short s; }; struct Pk2 { char c; uint64_t q; } __attribute__((packed)); struct Al { char c; int x __attribute__((aligned(32))); };
#pragma pack(push, 1)
struct Hdr { uint8_t t; uint16_t len; uint32_t seq; unsigned f1 : 5, f2 : 13, f3 : 7; };
#pragma pack(pop)
struct Np { uint8_t t; uint16_t len; uint32_t seq; }; struct B { unsigned a : 3; unsigned : 0; unsigned b : 7; unsigned long c : 40; char d; };
#define CAT_(a, b) a##b
#define CAT(a, b) CAT_(a, b)
#define TWICE(x) CAT(tw, ice)(x)
int twice(int x) { return 2 * x; }
int main(void) {
    struct item it = {42, {0, 0}}; struct list_head *h = &it.node; printf("%d %d\n", container_of(h, struct item, node)->id, min(3, 2 + 7));
    printf("%zu %zu %zu %zu %zu %zu %zu\n", sizeof(struct Pk), sizeof(struct Pk2), sizeof(struct Al), sizeof(struct Hdr), sizeof(struct Np), sizeof(struct B), offsetof(struct Al, x));
    struct Hdr q = {1, 0x1234, 0xdeadbeef, 21, 5000, 99}; q.f2++; unsigned char *b = (void *)&q; for (size_t i = 0; i < 10; i++) printf("%02x", b[i]); printf(" %u %u %u\n", q.f1, q.f2, q.f3);
    struct B z; b = (void *)&z; memset(&z, 0, sizeof z); z.a = 5; z.b = 100; z.c = 0xABCDEF0123; z.d = 'q'; for (size_t i = 0; i < sizeof z; i++) printf("%02x", b[i]); puts("");
    printf("%d\n", TWICE(21)); printf("%d %d %d %x\n", __builtin_popcount(255), __builtin_clz(1), __builtin_ctzll(1ULL << 40), __builtin_bswap32(0x11223344));
    FILE *f = fopen("/tmp/_tb_t.txt", "w"); if (!f) return 1; fprintf(f, "one %d\ntwo\n", 1); fputs("three", f); fclose(f); f = fopen("/tmp/_tb_t.txt", "r"); char line[32]; while (fgets(line, sizeof line, f)) printf("[%s]", line); printf("%d\n", feof(f) != 0); fseek(f, 4, SEEK_SET); int n; fscanf(f, "%d", &n); printf("%d %ld\n", n, ftell(f)); fclose(f); remove("/tmp/_tb_t.txt"); printf("%d\n", fopen("/tmp/_tb_t.txt", "r") == NULL);
    return 0;
}
