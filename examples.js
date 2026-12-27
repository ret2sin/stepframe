/* Example programs: [name, code, input]. The first of each language is what a new visitor sees. */
const EXAMPLES = {
c: [
["Big array and a list", `#include <stdio.h>
#include <stdlib.h>

typedef struct Node {
    int value;
    struct Node *next;
} Node;

Node *push(Node *head, int value) {
    Node *n = malloc(sizeof *n);
    n->value = value;
    n->next = head;
    return n;
}

int main(void) {
    int squares[300];
    for (int i = 0; i < 300; i++)
        squares[i] = i * i;

    Node *list = NULL;
    for (int i = 0; i < 3; i++)
        list = push(list, squares[i + 10]);

    printf("%d\\n", list->value);
    return 0;
}
`],
["Swap with pointers", `#include <stdio.h>

void swap(int *a, int *b) {
    int old = *a;
    *a = *b;
    *b = old;
}

int main(void) {
    int x = 3, y = 8;
    int *p = &x;
    swap(p, &y);
    printf("x = %d, y = %d\\n", x, y);
    return 0;
}
`],
["Bubble sort", `#include <stdio.h>

int main(void) {
    int a[] = {29, 4, 17, 8, 23, 2, 11};
    int n = sizeof a / sizeof a[0];

    for (int end = n - 1; end > 0; end--) {
        for (int i = 0; i < end; i++) {
            if (a[i] > a[i + 1]) {
                int t = a[i];
                a[i] = a[i + 1];
                a[i + 1] = t;
            }
        }
    }

    for (int i = 0; i < n; i++)
        printf("%d ", a[i]);
    printf("\\n");
    return 0;
}
`],
["Array of structs", `#include <stdio.h>
#include <string.h>

typedef struct {
    char name[12];
    int hp;
    struct { float x, y; } pos;
} Unit;

int main(void) {
    Unit team[20] = {{"rex", 10, {1.5, 2}}, {"ada", 25, {0, 4}}};
    strcpy(team[2].name, "lin");
    team[2].hp = 40;

    Unit *strongest = &team[0];
    for (int i = 1; i < 20; i++)
        if (team[i].hp > strongest->hp)
            strongest = &team[i];

    printf("%s has %d hp\\n", strongest->name, strongest->hp);
    return 0;
}
`],
["Grid: flood fill", `#include <stdio.h>

#define H 8
#define W 12
int grid[H][W];

void fill(int r, int c) {
    if (r < 0 || r >= H || c < 0 || c >= W || grid[r][c])
        return;
    grid[r][c] = 7;
    fill(r + 1, c);
    fill(r - 1, c);
    fill(r, c + 1);
    fill(r, c - 1);
}

int main(void) {
    for (int i = 0; i < H; i++)
        grid[i][5] = 1;
    fill(3, 2);
    printf("%d\\n", grid[0][0]);
    return 0;
}
`],
["Binary search tree", `#include <stdio.h>
#include <stdlib.h>

typedef struct Tree {
    int key;
    struct Tree *left, *right;
} Tree;

Tree *insert(Tree *t, int key) {
    if (!t) {
        t = calloc(1, sizeof *t);
        t->key = key;
    } else if (key < t->key) {
        t->left = insert(t->left, key);
    } else {
        t->right = insert(t->right, key);
    }
    return t;
}

void show(Tree *t) {
    if (!t) return;
    show(t->left);
    printf("%d ", t->key);
    show(t->right);
}

int main(void) {
    int keys[] = {50, 30, 70, 20, 40, 60};
    Tree *root = NULL;
    for (int i = 0; i < 6; i++)
        root = insert(root, keys[i]);
    show(root);
    return 0;
}
`],
["Mistake: buffer overflow", `#include <stdio.h>
#include <string.h>

int check(const char *password) {
    int admin = 0;
    char buffer[8];
    strcpy(buffer, password);     // copies everything, however long
    if (strcmp(buffer, "s3cret") == 0)
        admin = 1;
    return admin;
}

int main(void) {
    printf("%d\\n", check("guess"));
    printf("%d\\n", check("AAAAAAAAAAA"));     // spills into admin
    printf("%d\\n", check("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"));   // reaches the return address
    return 0;
}
`],
["Mistake: use after free", `#include <stdio.h>
#include <stdlib.h>

int main(void) {
    int *a = malloc(4 * sizeof *a);
    for (int i = 0; i <= 4; i++)     // one step too far
        a[i] = i * 10;
    free(a);

    int *b = malloc(4 * sizeof *b);  // gets the same memory back
    b[1] = 99;
    printf("%d\\n", a[1]);            // a still points there
    free(b);
    printf("%d\\n", b[1]);            // freed, but still read
    return 0;
}
`],
["Read input", `#include <stdio.h>

int main(void) {
    int count, total = 0;
    printf("How many numbers? ");
    scanf("%d", &count);

    for (int i = 1; i <= count; i++) {
        int n;
        printf("Number %d: ", i);
        scanf("%d", &n);
        total += n;
    }
    printf("Total: %d\\n", total);
    return 0;
}
`, "3\n4\n8\n15\n"],
],
python: [
["Big list and a table", `squares = [i * i for i in range(300)]

table = [[row * col for col in range(12)] for row in range(12)]
table[3][4] = -1

def total(items):
    t = 0
    for x in items[:5]:
        t += x
    return t

print(total(squares))
`],
["Two names, one list", `a = [1, 2, 3]
b = a            # the same list
c = a[:]         # a copy

b.append(4)
c.append(99)
print(a, b, c)

rows = [[0] * 3] * 3      # one row, three times
rows[0][1] = 5
print(rows)

rows = [[0] * 3 for _ in range(3)]
rows[0][1] = 5
print(rows)
`],
["Recursion", `def factorial(n):
    if n <= 1:
        return 1
    smaller = factorial(n - 1)
    return n * smaller

print(factorial(5))
`],
["Count words", `text = "the cat and the dog and the bird"

counts = {}
for word in text.split():
    counts[word] = counts.get(word, 0) + 1

best = max(counts, key=counts.get)
print(best, counts[best])
`],
["Linked list with a class", `class Node:
    def __init__(self, value, next=None):
        self.value = value
        self.next = next

def reverse(head):
    done = None
    while head:
        rest = head.next
        head.next = done
        done = head
        head = rest
    return done

items = Node(1, Node(2, Node(3)))
items = reverse(items)
while items:
    print(items.value)
    items = items.next
`],
["Closures", `def counter():
    count = 0
    def step():
        nonlocal count
        count += 1
        return count
    return step

tick = counter()
tick()
tick()
print(tick())
`],
["Generators", `def countdown(n):
    while n > 0:
        yield n
        n -= 1

for x in countdown(3):
    print(x)
`],
["Errors", `def read_age(text):
    age = int(text)
    if age < 0:
        raise ValueError("age cannot be negative")
    return age

for text in ["42", "-1", "old"]:
    try:
        print(read_age(text))
    except ValueError as err:
        print("skipped:", err)
`],
["Bubble sort", `items = [29, 4, 17, 8, 23, 2, 11]

for end in range(len(items) - 1, 0, -1):
    for i in range(end):
        if items[i] > items[i + 1]:
            items[i], items[i + 1] = items[i + 1], items[i]

print(items)
`],
["Read input", `names = []
while True:
    name = input("Name, or nothing to stop: ")
    if not name:
        break
    names.append(name)

print("Hello,", " and ".join(names))
`, "Ada\nGrace\n\n"],
]};
