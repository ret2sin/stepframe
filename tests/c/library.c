#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

volatile sig_atomic_t caught;
void on_signal(int n) { caught = n; }
void on_alarm(int n) { puts("alarm"); }
void last(void) { puts("last"); }
void first(void) { puts("first"); }
void on_crash(int n) {
    printf("crash %d\n", n);
    exit(4);
}

int main(int argc, char **argv) {
    time_t when = 1709164800; /* 29 February 2024 */
    struct tm *t = gmtime(&when);
    char text[200];
    strftime(text, sizeof text, "%A %d %B %Y, %H:%M:%S, day %j, week %V, %p %I %y %e|%D|%F|%T|%c|%u %w %%", t);
    puts(text);
    printf("%s", asctime(t));
    printf("%.0f\n", difftime(when + 90, when));

    signal(SIGUSR1, on_signal);
    raise(SIGUSR1);
    printf("%d\n", caught);
    struct sigaction act = {0};
    act.sa_handler = on_signal;
    sigemptyset(&act.sa_mask);
    sigaction(SIGINT, &act, NULL);
    kill(getpid(), SIGINT);
    printf("%d\n", caught);
    signal(SIGALRM, on_alarm);
    alarm(1);
    pause();

    int fd = open("stepframe-test.txt", O_CREAT | O_RDWR | O_TRUNC, 0600);
    write(fd, "hello world", 11);
    lseek(fd, 6, SEEK_SET);
    char word[16] = {0};
    printf("%zd %s\n", read(fd, word, 15), word);
    char *map = mmap(NULL, 11, PROT_READ, MAP_PRIVATE, fd, 0);
    printf("%.5s\n", map);
    munmap(map, 11);
    close(fd);
    unlink("stepframe-test.txt");
    printf("%d %s\n", open("no such file", O_RDONLY), strerror(errno));

    div_t d = div(-17, 5);
    printf("%d %d\n", d.quot, d.rem);
    printf("%2$s %1$d %2$s\n", 7, "ab");
    printf("caf\u00e9 \u2713\n");
    printf("%d %d\n", getopt(argc, argv, "ab:"), optind);
    atexit(last);
    atexit(first);
    signal(SIGSEGV, on_crash);
    fflush(stdout);
    int *nowhere = NULL;
    *nowhere = 1;
    return 0;
}
