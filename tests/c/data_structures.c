#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdbool.h>
#include <limits.h>
/* stack, queue, hash table, heap, trie, doubly linked list, LRU, string builder */
#define CAP 16
typedef struct { int data[CAP]; int top; } Stack;
bool push(Stack *s, int v) { if (s->top == CAP) return false; s->data[s->top++] = v; return true; }
bool pop(Stack *s, int *out) { if (!s->top) return false; *out = s->data[--s->top]; return true; }
typedef struct { int buf[5]; size_t head, count; } Ring;
void enq(Ring *r, int v) { r->buf[(r->head + r->count) % 5] = v; if (r->count < 5) r->count++; else r->head = (r->head + 1) % 5; }
typedef struct Entry { char *key; int val; struct Entry *next; } Entry;
typedef struct { Entry **slots; size_t n, used; } Map;
static unsigned long hash(const char *s) { unsigned long h = 5381; int c; while ((c = (unsigned char)*s++)) h = ((h << 5) + h) + c; return h; }
Map *map_new(size_t n) { Map *m = malloc(sizeof *m); m->slots = calloc(n, sizeof *m->slots); m->n = n; m->used = 0; return m; }
int *map_at(Map *m, const char *k) { size_t i = hash(k) % m->n; for (Entry *e = m->slots[i]; e; e = e->next) if (!strcmp(e->key, k)) return &e->val; Entry *e = malloc(sizeof *e); e->key = strdup(k); e->val = 0; e->next = m->slots[i]; m->slots[i] = e; m->used++; return &e->val; }
void map_free(Map *m) { for (size_t i = 0; i < m->n; i++) for (Entry *e = m->slots[i], *nx; e; e = nx) { nx = e->next; free(e->key); free(e); } free(m->slots); free(m); }
typedef struct { int *a; int n, cap; } Heap;
void hpush(Heap *h, int v) { if (h->n == h->cap) { h->cap = h->cap ? h->cap * 2 : 4; h->a = realloc(h->a, h->cap * sizeof *h->a); } int i = h->n++; h->a[i] = v; while (i && h->a[(i - 1) / 2] > h->a[i]) { int p = (i - 1) / 2, t = h->a[p]; h->a[p] = h->a[i]; h->a[i] = t; i = p; } }
int hpop(Heap *h) { int r = h->a[0]; h->a[0] = h->a[--h->n]; for (int i = 0;;) { int l = 2 * i + 1, m = i; if (l < h->n && h->a[l] < h->a[m]) m = l; if (l + 1 < h->n && h->a[l + 1] < h->a[m]) m = l + 1; if (m == i) break; int t = h->a[m]; h->a[m] = h->a[i]; h->a[i] = t; i = m; } return r; }
typedef struct Trie { struct Trie *kid[26]; bool end; } Trie;
void tins(Trie *t, const char *w) { for (; *w; w++) { int c = *w - 'a'; if (!t->kid[c]) t->kid[c] = calloc(1, sizeof(Trie)); t = t->kid[c]; } t->end = true; }
void tlist(Trie *t, char *buf, int d) { if (t->end) { buf[d] = 0; printf("%s ", buf); } for (int i = 0; i < 26; i++) if (t->kid[i]) { buf[d] = 'a' + i; tlist(t->kid[i], buf, d + 1); } }
void tfree(Trie *t) { if (!t) return; for (int i = 0; i < 26; i++) tfree(t->kid[i]); free(t); }
typedef struct D { int k; struct D *prev, *next; } D;
typedef struct { D *head, *tail; int len; } DL;
D *dadd(DL *l, int k) { D *n = malloc(sizeof *n); *n = (D){k, l->tail, NULL}; if (l->tail) l->tail->next = n; else l->head = n; l->tail = n; l->len++; return n; }
void ddel(DL *l, D *n) { if (n->prev) n->prev->next = n->next; else l->head = n->next; if (n->next) n->next->prev = n->prev; else l->tail = n->prev; free(n); l->len--; }
typedef struct { char *s; size_t len, cap; } SB;
void sb_add(SB *b, const char *s) { size_t n = strlen(s); if (b->len + n + 1 > b->cap) { b->cap = (b->len + n + 1) * 2; char *p = realloc(b->s, b->cap); if (!p) exit(1); b->s = p; } memcpy(b->s + b->len, s, n + 1); b->len += n; }
struct Emp { char name[16]; int age; double pay; };
int by_age_name(const void *x, const void *y) { const struct Emp *a = x, *b = y; return a->age != b->age ? (a->age > b->age) - (a->age < b->age) : strcmp(a->name, b->name); }
int main(void) {
    Stack s = {.top = 0}; for (int i = 0; i < 20; i++) if (!push(&s, i * i)) { printf("full at %d\n", i); break; } int v, sum = 0; while (pop(&s, &v)) sum += v; printf("%d\n", sum);
    Ring r = {0}; for (int i = 1; i <= 8; i++) enq(&r, i); for (size_t i = 0; i < r.count; i++) printf("%d ", r.buf[(r.head + i) % 5]); puts("");
    Map *m = map_new(7); char text[] = "the cat and the dog and the bird sat on the mat"; for (char *w = strtok(text, " "); w; w = strtok(NULL, " ")) ++*map_at(m, w); printf("the=%d and=%d cow=%d used=%zu\n", *map_at(m, "the"), *map_at(m, "and"), *map_at(m, "cow"), m->used); map_free(m);
    Heap h = {0}; int xs[] = {9, 4, 7, 1, 8, 2, 6, 3, 5}; for (size_t i = 0; i < sizeof xs / sizeof *xs; i++) hpush(&h, xs[i]); while (h.n) printf("%d ", hpop(&h)); puts(""); free(h.a);
    Trie *t = calloc(1, sizeof *t); const char *ws[] = {"tea", "ten", "to", "in", "inn", "a"}; for (int i = 0; i < 6; i++) tins(t, ws[i]); char b[32]; tlist(t, b, 0); puts(""); tfree(t);
    DL l = {0}; D *mid = NULL; for (int i = 0; i < 5; i++) { D *n = dadd(&l, i); if (i == 2) mid = n; } ddel(&l, mid); ddel(&l, l.head); for (D *n = l.tail; n; n = n->prev) printf("%d ", n->k); printf("len %d\n", l.len); while (l.head) ddel(&l, l.head);
    SB sb = {0}; for (int i = 0; i < 12; i++) { char num[12]; snprintf(num, sizeof num, "%d,", i * 7); sb_add(&sb, num); } sb.s[sb.len - 1] = '\0'; printf("%s (%zu)\n", sb.s, strlen(sb.s)); free(sb.s);
    struct Emp e[] = {{"zoe", 30, 10.5}, {"adam", 25, 99.99}, {"bob", 30, 7}, {"cy", 19, 1e6}}; qsort(e, 4, sizeof *e, by_age_name); for (int i = 0; i < 4; i++) printf("%-6s|%3d|%10.2f\n", e[i].name, e[i].age, e[i].pay); printf("%d %d\n", INT_MAX, CHAR_BIT); return 0;
}
