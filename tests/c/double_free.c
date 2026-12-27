#include <stdio.h>
#include <stdlib.h>
int main(void){char*p=malloc(8);puts("a");free(p);free(p);return 0;}
