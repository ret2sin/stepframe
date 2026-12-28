"use strict";
/* C interpreter for Stepframe. Parses C17, runs it on byte-accurate x86-64 style memory,
   and records every statement. No code leaves the browser. Runs as a Web Worker. */
class CErr extends Error {
  constructor(m, tok) {
    super(m);
    this.tok = tok;
  }
}
class Fault extends Error {
  constructor(sig, m) {
    super(m);
    this.sig = sig;
  }
}
class Exit extends Error {
  constructor(c) {
    super("exit");
    this.code = c;
  }
}
class Wait extends Error {}
/* The name that was probably meant, as " Did you mean 'x'?", or nothing. Counts letters that are wrong, missing, extra or swapped. */
function meant(word, names) {
  if (word.length < 3) return ""; // any short name is close to any other
  let best = null,
    least = Math.max(1, Math.floor(word.length / 3)) + 0.5;
  for (const n of new Set(names)) {
    if (n === word || Math.abs(n.length - word.length) > least) continue;
    const d = Array.from({ length: word.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= n.length; j++) d[0][j] = j;
    for (let i = 1; i <= word.length; i++)
      for (let j = 1; j <= n.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (word[i - 1] !== n[j - 1]));
        if (i > 1 && j > 1 && word[i - 1] === n[j - 2] && word[i - 2] === n[j - 1])
          d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    if (d[word.length][n.length] < least) {
      least = d[word.length][n.length];
      best = n;
    }
  }
  return best ? `. Did you mean '${best}'?` : "";
}
class Limit extends Error {}

/* ---------- lexer and preprocessor ---------- */
const PUNCT = /^(?:\.\.\.|<<=|>>=|->|\+\+|--|<<|>>|<=|>=|==|!=|&&|\|\||[-+*\/%&|^]=|##|[-+*\/%&|^~!<>=?:;,.()[\]{}#])/;
const DIGRAPHS = { "<%": "{", "%>": "}", "<:": "[", ":>": "]", "%:": "#" };
const NUM =
  /^(?:0[xX][\da-fA-F']*(?:\.[\da-fA-F]*)?(?:[pP][-+]?\d+)?|0[bB][01']+|(?:\d[\d']*\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)[uUlLfF]*/;
const ESCS = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, e: 27, "\\": 92, "'": 39, '"': 34, "?": 63 };
const enc = new TextEncoder();
function unescape(s, tok) {
  const o = [];
  for (let i = 0; i < s.length;) {
    if (s[i] !== "\\") {
      const c = String.fromCodePoint(s.codePointAt(i));
      o.push(...enc.encode(c));
      i += c.length;
      continue;
    }
    let m;
    if ((m = /^\\x([\da-fA-F]+)/.exec(s.slice(i, i + 20)))) {
      o.push(parseInt(m[1], 16) & 255);
      i += m[0].length;
    } else if ((m = /^\\([0-7]{1,3})/.exec(s.slice(i, i + 4)))) {
      o.push(parseInt(m[1], 8) & 255);
      i += m[0].length;
    } else if (
      (m = /^\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{8}))/.exec(s.slice(i, i + 10))) &&
      parseInt(m[1] || m[2], 16) < 0x110000
    ) {
      o.push(...enc.encode(String.fromCodePoint(parseInt(m[1] || m[2], 16))));
      i += m[0].length;
    } else if (ESCS[s[i + 1]] != null) {
      o.push(ESCS[s[i + 1]]);
      i += 2;
    } else throw new CErr(`unknown escape sequence: '\\${s[i + 1]}'`, tok);
  }
  return o;
}
function lex(src) {
  /* Tokens: {k: id|num|str|chr|p|nl, s, l, c, sp}. Backslash-newline joins lines. */
  const out = [];
  let i = 0,
    l = 1,
    ls = 0,
    sp = false;
  const n = src.length,
    /* where the next line starts, if the line ends with a backslash at j */
    joined = (j) => (src[j] !== "\\" ? 0 : src[j + 1] === "\n" ? j + 2 : src.startsWith("\r\n", j + 1) ? j + 3 : 0);
  while (i < n) {
    const c = src[i];
    if (c === "\n") {
      out.push({ k: "nl", s: "\n", l, c: i - ls });
      i++;
      l++;
      ls = i;
      sp = false;
      continue;
    }
    if (joined(i)) {
      i = joined(i);
      l++;
      ls = i;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      sp = true;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") {
        const j = joined(i);
        if (j) ((i = j), l++, (ls = i));
        else i++;
      }
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const e = src.indexOf("*/", i + 2);
      if (e < 0) throw new CErr("unterminated comment", { l, c: i - ls });
      for (let j = i; j < e; j++)
        if (src[j] === "\n") {
          l++;
          ls = j + 1;
        }
      i = e + 2;
      sp = true;
      continue;
    }
    const t = { l, c: i - ls, sp };
    sp = false;
    let m;
    if (c === "L" && src[i + 1] === "'") {
      i++;
      continue;
    }
    if ((c === "L" || c === "U" || c === "u") && src[i + 1] === '"')
      throw new CErr("wide strings are not supported in Stepframe", { l, c: i - ls });
    if (src.startsWith('u8"', i)) {
      i += 2;
      continue;
    }
    if ((m = /^[A-Za-z_]\w*/.exec(src.slice(i, i + 256)))) {
      t.k = "id";
      t.s = m[0];
    } else if (/\d/.test(c) || (c === "." && /\d/.test(src[i + 1] || ""))) {
      m = NUM.exec(src.slice(i, i + 256));
      t.k = "num";
      t.s = m[0];
      const bad = /^(?:[eEpP][-+]|[\w.])+/.exec(src.slice(i + m[0].length, i + m[0].length + 60));
      if (bad) {
        t.bad = bad[0]; // only an error if it is still there after macros are done
        t.s += bad[0];
      }
    } else if (c === '"' || c === "'") {
      let j = i + 1,
        from = i,
        s = "";
      while (j < n && src[j] !== c && src[j] !== "\n") {
        const k = joined(j);
        if (k) {
          s += src.slice(from, j);
          j = from = k;
          l++;
          ls = k;
        } else j += src[j] === "\\" ? 2 : 1;
      }
      if (src[j] !== c) throw new CErr(`missing terminating ${c} character`, t);
      t.k = c === '"' ? "str" : "chr";
      t.s = s + src.slice(from, j + 1);
      out.push(t);
      i = j + 1;
      continue;
    } else if ((m = DIGRAPHS[src.slice(i, i + 2)])) {
      t.k = "p";
      t.s = m;
      out.push(t);
      i += 2;
      continue;
    } else if ((m = PUNCT.exec(src.slice(i, i + 3)))) {
      t.k = "p";
      t.s = m[0];
    } else throw new CErr(`stray '${c}' in program`, t);
    out.push(t);
    i += t.s.length;
  }
  out.push({ k: "nl", s: "\n", l, c: 0 });
  return out;
}
const HEADERS = {
  "stdio.h":
    "printf fprintf sprintf snprintf vprintf vfprintf vsprintf vsnprintf scanf fscanf sscanf fopen fclose fseek ftell rewind remove puts putchar putc fputc fputs getchar getc fgetc fgets gets getline ungetc fileno fflush perror fwrite fread feof ferror setbuf setvbuf rename tmpfile tmpnam freopen vfscanf vscanf vsscanf fgetpos fsetpos clearerr getdelim fdopen dprintf asprintf vasprintf",
  "stdlib.h":
    "malloc calloc realloc free exit abort atoi atol atoll atof strtol strtoll strtoul strtoull strtod rand srand random srandom qsort bsearch abs labs llabs aligned_alloc getenv system atexit div ldiv lldiv strtof strtold at_quick_exit _Exit quick_exit setenv unsetenv putenv rand_r mkstemp posix_memalign reallocarray qsort_r drand48 srand48 lrand48 mrand48",
  "string.h":
    "strlen strnlen strcpy strncpy strcat strncat strcmp strncmp strcasecmp strncasecmp strchr strrchr strstr strtok strtok_r strdup strndup memcpy memmove memset memcmp memchr strspn strcspn strpbrk strerror stpcpy strcoll strxfrm strsep stpncpy strcasestr memmem strsignal strchrnul memrchr strlcpy strlcat mempcpy",
  "strings.h": "strcasecmp strncasecmp bzero",
  "ctype.h":
    "isalpha isdigit isalnum isspace isupper islower ispunct isprint isgraph iscntrl isxdigit isblank toupper tolower isascii toascii",
  "math.h":
    "sin cos tan asin acos atan atan2 sinh cosh tanh exp exp2 log log2 log10 pow sqrt cbrt hypot floor ceil copysign round trunc fabs fmod fmin fmax rint nearbyint lround isnan isinf isfinite signbit acosh asinh atanh expm1 frexp ilogb ldexp log1p logb modf scalbn scalbln erf erfc lgamma tgamma lrint llrint llround remainder remquo nan nextafter nexttoward fdim fma",
  "time.h":
    "time clock difftime localtime gmtime localtime_r gmtime_r mktime strftime asctime ctime clock_gettime nanosleep timespec_get strptime tzset",
  "sys/time.h": "gettimeofday",
  "signal.h": "signal raise kill sigaction sigemptyset sigfillset sigaddset sigdelset sigprocmask",
  "fcntl.h": "open creat",
  "sys/stat.h": "stat lstat fstat mkdir chmod umask",
  "dirent.h": "opendir readdir rewinddir closedir",
  "locale.h": "setlocale localeconv",
  "libgen.h": "basename dirname",
  "stdatomic.h": "",
  "sys/mman.h": "mmap munmap mprotect",
  "getopt.h": "",
  "unistd.h":
    "close lseek unlink access dup dup2 isatty pause getopt getpagesize read write sleep usleep alarm getpid getppid getuid geteuid getgid getegid setuid seteuid setgid setegid setreuid setregid setresuid setresgid execve execv execvp execl execlp execle getcwd chdir rmdir sysconf ftruncate fsync gethostname ttyname pipe sbrk brk",
  "assert.h": "",
  "stdint.h": "",
  "inttypes.h": "imaxabs strtoimax strtoumax",
  "stdbool.h": "",
  "stddef.h": "",
  "limits.h": "",
  "stdarg.h": "",
  "float.h": "",
  "errno.h": "",
  "iso646.h": "",
  "sys/types.h": "",
  "stdalign.h": "",
  "stdnoreturn.h": "",
  "alloca.h": "alloca",
  "setjmp.h": "setjmp longjmp sigsetjmp siglongjmp _setjmp",
  "malloc.h": "memalign valloc malloc_usable_size",
};
const HDR_OF = {};
for (const h in HEADERS) for (const f of HEADERS[h].split(" ")) if (f && !HDR_OF[f]) HDR_OF[f] = h;
for (const f of HEADERS["math.h"].split(" ")) for (const x of ["f", "l"]) HDR_OF[f + x] ??= "math.h";
/* The constants and types that each header gives with gcc on Linux. gcc names the first one here that has the name. */
const NAMES = {
  "stddef.h": "NULL offsetof size_t ptrdiff_t wchar_t max_align_t",
  "stdint.h":
    "SIZE_MAX INT8_MIN INT8_MAX UINT8_MAX INT16_MIN INT16_MAX UINT16_MAX INT32_MIN INT32_MAX UINT32_MAX INT64_MIN INT64_MAX UINT64_MAX INTPTR_MAX UINTPTR_MAX UINT64_C INT64_C UINT32_C int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t intptr_t uintptr_t intmax_t uintmax_t int_fast32_t uint_fast32_t int_least32_t uint_least32_t",
  "inttypes.h":
    "SIZE_MAX INT8_MIN INT8_MAX UINT8_MAX INT16_MIN INT16_MAX UINT16_MAX INT32_MIN INT32_MAX UINT32_MAX INT64_MIN INT64_MAX UINT64_MAX INTPTR_MAX UINTPTR_MAX UINT64_C INT64_C UINT32_C PRId8 PRId16 PRId32 PRId64 PRIi32 PRIi64 PRIu8 PRIu16 PRIu32 PRIu64 PRIx8 PRIx16 PRIx32 PRIx64 PRIX32 PRIX64 PRIuPTR PRIxPTR SCNd32 SCNd64 SCNu64 SCNx64 int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t intptr_t uintptr_t intmax_t uintmax_t int_fast32_t uint_fast32_t int_least32_t uint_least32_t",
  "limits.h":
    "CHAR_BIT SCHAR_MIN SCHAR_MAX UCHAR_MAX CHAR_MIN CHAR_MAX SHRT_MIN SHRT_MAX USHRT_MAX INT_MAX INT_MIN UINT_MAX LONG_MAX LONG_MIN ULONG_MAX LLONG_MAX LLONG_MIN ULLONG_MAX PATH_MAX",
  "float.h": "FLT_MAX FLT_MIN FLT_EPSILON DBL_MAX DBL_MIN DBL_EPSILON",
  "math.h": "M_PI M_E INFINITY HUGE_VAL NAN",
  "errno.h": "ENOENT ENOMEM EINVAL ERANGE errno",
  "time.h": "NULL CLOCKS_PER_SEC size_t time_t clock_t pid_t",
  "sys/types.h": "size_t ssize_t int8_t int16_t int32_t int64_t time_t clock_t off_t pid_t uint mode_t uid_t gid_t",
  "stdio.h":
    "NULL EOF BUFSIZ _IONBF _IOLBF _IOFBF SEEK_SET SEEK_CUR SEEK_END stdin stdout stderr size_t ssize_t off_t FILE va_list",
  "stdlib.h":
    "NULL RAND_MAX EXIT_SUCCESS EXIT_FAILURE size_t ssize_t wchar_t int8_t int16_t int32_t int64_t time_t clock_t off_t pid_t uint mode_t uid_t gid_t",
  "string.h": "NULL size_t",
  "stdarg.h": "va_list",
  "assert.h": "assert",
  "unistd.h":
    "NULL STDIN_FILENO STDOUT_FILENO STDERR_FILENO SEEK_SET SEEK_CUR SEEK_END size_t ssize_t intptr_t off_t pid_t uid_t gid_t",
  "setjmp.h": "jmp_buf sigjmp_buf",
  "strings.h": "size_t",
  "signal.h": "size_t time_t pid_t uid_t",
  "fcntl.h": "SEEK_SET SEEK_CUR SEEK_END time_t off_t pid_t mode_t",
  "sys/stat.h": "time_t off_t mode_t uid_t gid_t",
  "sys/mman.h": "size_t off_t mode_t",
  "sys/time.h": "time_t",
  "alloca.h": "size_t",
  "malloc.h":
    "NULL EOF BUFSIZ _IONBF _IOLBF _IOFBF offsetof SEEK_SET SEEK_CUR SEEK_END stdin stdout stderr size_t ssize_t ptrdiff_t wchar_t off_t max_align_t FILE va_list",
};
const NAME_IN = {};
for (const h in NAMES) for (const n of NAMES[h].split(" ")) (NAME_IN[n] ??= []).push(h);
const PRE = `
#define NULL ((void*)0)
#define EOF (-1)
#define CHAR_BIT 8
#define SCHAR_MIN (-128)
#define SCHAR_MAX 127
#define UCHAR_MAX 255
#define CHAR_MIN (-128)
#define CHAR_MAX 127
#define SHRT_MIN (-32768)
#define SHRT_MAX 32767
#define USHRT_MAX 65535
#define INT_MAX 2147483647
#define INT_MIN (-2147483647-1)
#define UINT_MAX 4294967295U
#define LONG_MAX 9223372036854775807L
#define LONG_MIN (-9223372036854775807L-1L)
#define ULONG_MAX 18446744073709551615UL
#define LLONG_MAX 9223372036854775807LL
#define LLONG_MIN (-9223372036854775807LL-1LL)
#define ULLONG_MAX 18446744073709551615ULL
#define SIZE_MAX 18446744073709551615UL
#define INT8_MIN (-128)
#define INT8_MAX 127
#define UINT8_MAX 255
#define INT16_MIN (-32768)
#define INT16_MAX 32767
#define UINT16_MAX 65535
#define INT32_MIN INT_MIN
#define INT32_MAX INT_MAX
#define UINT32_MAX UINT_MAX
#define INT64_MIN LONG_MIN
#define INT64_MAX LONG_MAX
#define UINT64_MAX ULONG_MAX
#define INTPTR_MAX LONG_MAX
#define UINTPTR_MAX ULONG_MAX
#define UINT64_C(x) x##UL
#define INT64_C(x) x##L
#define UINT32_C(x) x##U
#define RAND_MAX 2147483647
#define EXIT_SUCCESS 0
#define EXIT_FAILURE 1
#define BUFSIZ 8192
#define PATH_MAX 4096
#define CLOCKS_PER_SEC 1000000L
#define FLT_MAX 3.40282347e+38F
#define FLT_MIN 1.17549435e-38F
#define FLT_EPSILON 1.19209290e-07F
#define DBL_MAX 1.7976931348623157e+308
#define DBL_MIN 2.2250738585072014e-308
#define DBL_EPSILON 2.2204460492503131e-16
#define M_PI 3.14159265358979323846
#define M_E 2.7182818284590452354
#define INFINITY (1e999F)
#define HUGE_VAL (1e999)
#define NAN (__nan())
#define STDIN_FILENO 0
#define STDOUT_FILENO 1
#define STDERR_FILENO 2
#define ENOENT 2
#define ENOMEM 12
#define EINVAL 22
#define ERANGE 34
#define _IONBF 2
#define _IOLBF 1
#define _IOFBF 0
#define PRId8 "d"
#define PRId16 "d"
#define PRId32 "d"
#define PRId64 "ld"
#define PRIi32 "i"
#define PRIi64 "li"
#define PRIu8 "u"
#define PRIu16 "u"
#define PRIu32 "u"
#define PRIu64 "lu"
#define PRIx8 "x"
#define PRIx16 "x"
#define PRIx32 "x"
#define PRIx64 "lx"
#define PRIX32 "X"
#define PRIX64 "lX"
#define PRIuPTR "lu"
#define PRIxPTR "lx"
#define SCNd32 "d"
#define SCNd64 "ld"
#define SCNu64 "lu"
#define SCNx64 "lx"
#define assert(e) ((e)?(void)0:__assert_fail(#e,__LINE__))
#define offsetof(t,m) ((size_t)&((t*)0)->m)
#define __STDC__ 1
#define __STDC_VERSION__ 201710L
#define __x86_64__ 1
#define __linux__ 1
#define __LP64__ 1
#define __CHAR_BIT__ 8
#define __extension__
#define __inline inline
#define __inline__ inline
#define __restrict restrict
#define __restrict__ restrict
#define __const__ const
#define __signed signed
#define __typeof typeof
#define __const const
#define __thread _Thread_local
#define __volatile__ volatile
#define __signed__ signed
#define __typeof__ typeof
#define __builtin_expect(a,b) (a)
#define __builtin_offsetof(t,m) offsetof(t,m)
#define SEEK_SET 0
#define SEEK_CUR 1
#define SEEK_END 2
#define __INT_MAX__ 2147483647
#define __LONG_MAX__ 9223372036854775807L
#define __LONG_LONG_MAX__ 9223372036854775807LL
#define __SCHAR_MAX__ 127
#define __SHRT_MAX__ 32767
#define __SIZEOF_INT__ 4
#define __SIZEOF_LONG__ 8
#define __SIZEOF_POINTER__ 8
#define __SIZE_TYPE__ unsigned long
#define __PTRDIFF_TYPE__ long
#define __BYTE_ORDER__ 1234
#define __ORDER_LITTLE_ENDIAN__ 1234
#define __ORDER_BIG_ENDIAN__ 4321
#define __GNUC__ 13
#define __attribute __attribute__
#define __alignof__ _Alignof
#define __alignof _Alignof
#define __INT32_TYPE__ int
#define __UINT32_TYPE__ unsigned int
#define __INT64_TYPE__ long
#define __UINT64_TYPE__ unsigned long
#define __INT16_TYPE__ short
#define __UINT16_TYPE__ unsigned short
#define __INT8_TYPE__ signed char
#define __UINT8_TYPE__ unsigned char
#define __UINTPTR_TYPE__ unsigned long
#define __INTPTR_TYPE__ long
#define __WCHAR_TYPE__ int
#define __FLT_MAX__ 3.40282347e+38F
#define __FLT_MIN__ 1.17549435e-38F
#define __DBL_MAX__ 1.7976931348623157e+308
#define __DBL_MIN__ 2.2250738585072014e-308
#define __DBL_EPSILON__ 2.2204460492503131e-16
#define __FLT_EPSILON__ 1.19209290e-07F
#define __SIZEOF_SHORT__ 2
#define __SIZEOF_LONG_LONG__ 8
#define __SIZEOF_FLOAT__ 4
#define __SIZEOF_DOUBLE__ 8
#define __SIZEOF_SIZE_T__ 8
#define __volatile volatile
#define __va_copy va_copy
#define __builtin_huge_val() HUGE_VAL
#define __builtin_inff() INFINITY
`;
const PRE_OF = {
  "stdbool.h": "#define true 1\n#define false 0\n",
  "iso646.h":
    "#define and &&\n#define or ||\n#define not !\n#define xor ^\n#define bitand &\n#define bitor |\n#define compl ~\n#define and_eq &=\n#define or_eq |=\n#define xor_eq ^=\n#define not_eq !=\n",
  "stdalign.h": "#define alignof _Alignof\n#define alignas _Alignas\n",
  "stdnoreturn.h": "#define noreturn _Noreturn\n",
  "assert.h": "#define static_assert _Static_assert\n",
};
Object.assign(PRE_OF, {
  "signal.h":
    "#define SIGHUP 1\n#define SIGINT 2\n#define SIGQUIT 3\n#define SIGILL 4\n#define SIGTRAP 5\n#define SIGABRT 6\n#define SIGBUS 7\n#define SIGFPE 8\n#define SIGKILL 9\n#define SIGUSR1 10\n#define SIGSEGV 11\n#define SIGUSR2 12\n#define SIGPIPE 13\n#define SIGALRM 14\n#define SIGTERM 15\n#define SIGCHLD 17\n#define SIGCONT 18\n#define SIGSTOP 19\n#define SIGTSTP 20\n#define SIG_DFL ((sighandler_t)0)\n#define SIG_IGN ((sighandler_t)1)\n#define SIG_ERR ((sighandler_t)-1)\n#define SIG_BLOCK 0\n#define SIG_UNBLOCK 1\n#define SIG_SETMASK 2\n#define SA_SIGINFO 4\n#define SA_RESTART 268435456\n#define SA_NODEFER 1073741824\n",
  "fcntl.h":
    "#define O_RDONLY 0\n#define O_WRONLY 1\n#define O_RDWR 2\n#define O_CREAT 64\n#define O_EXCL 128\n#define O_TRUNC 512\n#define O_APPEND 1024\n#define O_NONBLOCK 2048\n#define O_CLOEXEC 524288\n",
  "sys/stat.h":
    "#define S_IRWXU 448\n#define S_IRUSR 256\n#define S_IWUSR 128\n#define S_IXUSR 64\n#define S_IRGRP 32\n#define S_IWGRP 16\n#define S_IXGRP 8\n#define S_IROTH 4\n#define S_IWOTH 2\n#define S_IXOTH 1\n#define S_IFMT 61440\n#define S_IFDIR 16384\n#define S_IFREG 32768\n#define S_ISDIR(m) (((m) & S_IFMT) == S_IFDIR)\n#define S_ISREG(m) (((m) & S_IFMT) == S_IFREG)\n#define st_atime st_atim.tv_sec\n#define st_mtime st_mtim.tv_sec\n#define st_ctime st_ctim.tv_sec\n",
  "sys/mman.h":
    "#define PROT_NONE 0\n#define PROT_READ 1\n#define PROT_WRITE 2\n#define PROT_EXEC 4\n#define MAP_SHARED 1\n#define MAP_PRIVATE 2\n#define MAP_FIXED 16\n#define MAP_ANONYMOUS 32\n#define MAP_ANON 32\n#define MAP_FAILED ((void*)-1)\n",
  "unistd.h":
    "#define F_OK 0\n#define X_OK 1\n#define W_OK 2\n#define R_OK 4\n#define _SC_CLK_TCK 2\n#define _SC_OPEN_MAX 4\n#define _SC_PAGESIZE 30\n#define _SC_PAGE_SIZE 30\n#define _SC_NPROCESSORS_CONF 83\n#define _SC_NPROCESSORS_ONLN 84\n",
  "time.h":
    "#define CLOCK_REALTIME 0\n#define CLOCK_MONOTONIC 1\n#define CLOCK_PROCESS_CPUTIME_ID 2\n#define TIME_UTC 1\n",
});
PRE_OF["fcntl.h"] += PRE_OF["sys/stat.h"];
/* With one thread every operation is atomic, so these are ordinary ones. */
const ATOMIC = ["add +", "sub -", "or |", "xor ^", "and &"]
  .map((x) => x.split(" "))
  .map(
    ([n, o]) =>
      `#define atomic_fetch_${n}(p, v) ({ __typeof__(p) __p = (p); __typeof__(*__p) __o = *__p; *__p = __o ${o} (v); __o; })\n#define atomic_fetch_${n}_explicit(p, v, m) atomic_fetch_${n}(p, v)\n`,
  )
  .join("");
Object.assign(PRE_OF, {
  "inttypes.h":
    '#define PRIi8 "i"\n#define PRIo8 "o"\n#define PRIX8 "X"\n#define PRIi16 "i"\n#define PRIo16 "o"\n#define PRIX16 "X"\n#define PRIo32 "o"\n#define PRIo64 "lo"\n#define PRIdMAX "ld"\n#define PRIiMAX "li"\n#define PRIoMAX "lo"\n#define PRIuMAX "lu"\n#define PRIxMAX "lx"\n#define PRIXMAX "lX"\n#define PRIdPTR "ld"\n#define PRIiPTR "li"\n#define PRIoPTR "lo"\n#define PRIXPTR "lX"\n#define PRIdLEAST8 "d"\n#define PRIiLEAST8 "i"\n#define PRIoLEAST8 "o"\n#define PRIuLEAST8 "u"\n#define PRIxLEAST8 "x"\n#define PRIXLEAST8 "X"\n#define PRIdLEAST16 "d"\n#define PRIiLEAST16 "i"\n#define PRIoLEAST16 "o"\n#define PRIuLEAST16 "u"\n#define PRIxLEAST16 "x"\n#define PRIXLEAST16 "X"\n#define PRIdLEAST32 "d"\n#define PRIiLEAST32 "i"\n#define PRIoLEAST32 "o"\n#define PRIuLEAST32 "u"\n#define PRIxLEAST32 "x"\n#define PRIXLEAST32 "X"\n#define PRIdLEAST64 "ld"\n#define PRIiLEAST64 "li"\n#define PRIoLEAST64 "lo"\n#define PRIuLEAST64 "lu"\n#define PRIxLEAST64 "lx"\n#define PRIXLEAST64 "lX"\n#define PRIdFAST8 "d"\n#define PRIiFAST8 "i"\n#define PRIoFAST8 "o"\n#define PRIuFAST8 "u"\n#define PRIxFAST8 "x"\n#define PRIXFAST8 "X"\n#define PRIdFAST16 "ld"\n#define PRIiFAST16 "li"\n#define PRIoFAST16 "lo"\n#define PRIuFAST16 "lu"\n#define PRIxFAST16 "lx"\n#define PRIXFAST16 "lX"\n#define PRIdFAST32 "ld"\n#define PRIiFAST32 "li"\n#define PRIoFAST32 "lo"\n#define PRIuFAST32 "lu"\n#define PRIxFAST32 "lx"\n#define PRIXFAST32 "lX"\n#define PRIdFAST64 "ld"\n#define PRIiFAST64 "li"\n#define PRIoFAST64 "lo"\n#define PRIuFAST64 "lu"\n#define PRIxFAST64 "lx"\n#define PRIXFAST64 "lX"\n#define SCNd8 "hhd"\n#define SCNi8 "hhi"\n#define SCNo8 "hho"\n#define SCNu8 "hhu"\n#define SCNx8 "hhx"\n#define SCNd16 "hd"\n#define SCNi16 "hi"\n#define SCNo16 "ho"\n#define SCNu16 "hu"\n#define SCNx16 "hx"\n#define SCNi32 "i"\n#define SCNo32 "o"\n#define SCNu32 "u"\n#define SCNx32 "x"\n#define SCNi64 "li"\n#define SCNo64 "lo"\n#define SCNdMAX "ld"\n#define SCNiMAX "li"\n#define SCNoMAX "lo"\n#define SCNuMAX "lu"\n#define SCNxMAX "lx"\n#define SCNdPTR "ld"\n#define SCNiPTR "li"\n#define SCNoPTR "lo"\n#define SCNuPTR "lu"\n#define SCNxPTR "lx"\n#define SCNdLEAST8 "hhd"\n#define SCNiLEAST8 "hhi"\n#define SCNoLEAST8 "hho"\n#define SCNuLEAST8 "hhu"\n#define SCNxLEAST8 "hhx"\n#define SCNdLEAST16 "hd"\n#define SCNiLEAST16 "hi"\n#define SCNoLEAST16 "ho"\n#define SCNuLEAST16 "hu"\n#define SCNxLEAST16 "hx"\n#define SCNdLEAST32 "d"\n#define SCNiLEAST32 "i"\n#define SCNoLEAST32 "o"\n#define SCNuLEAST32 "u"\n#define SCNxLEAST32 "x"\n#define SCNdLEAST64 "ld"\n#define SCNiLEAST64 "li"\n#define SCNoLEAST64 "lo"\n#define SCNuLEAST64 "lu"\n#define SCNxLEAST64 "lx"\n#define SCNdFAST8 "hhd"\n#define SCNiFAST8 "hhi"\n#define SCNoFAST8 "hho"\n#define SCNuFAST8 "hhu"\n#define SCNxFAST8 "hhx"\n#define SCNdFAST16 "ld"\n#define SCNiFAST16 "li"\n#define SCNoFAST16 "lo"\n#define SCNuFAST16 "lu"\n#define SCNxFAST16 "lx"\n#define SCNdFAST32 "ld"\n#define SCNiFAST32 "li"\n#define SCNoFAST32 "lo"\n#define SCNuFAST32 "lu"\n#define SCNxFAST32 "lx"\n#define SCNdFAST64 "ld"\n#define SCNiFAST64 "li"\n#define SCNoFAST64 "lo"\n#define SCNuFAST64 "lu"\n#define SCNxFAST64 "lx"\n',
  "stdatomic.h":
    ATOMIC +
    "#define ATOMIC_VAR_INIT(v) (v)\n#define ATOMIC_FLAG_INIT {0}\n#define atomic_init(p, v) ((void)(*(p) = (v)))\n#define atomic_store(p, v) ((void)(*(p) = (v)))\n#define atomic_store_explicit(p, v, m) atomic_store(p, v)\n#define atomic_load(p) (*(p))\n#define atomic_load_explicit(p, m) (*(p))\n#define atomic_exchange(p, v) ({ __typeof__(p) __p = (p); __typeof__(*__p) __o = *__p; *__p = (v); __o; })\n#define atomic_exchange_explicit(p, v, m) atomic_exchange(p, v)\n#define atomic_compare_exchange_strong(p, e, v) ({ __typeof__(p) __p = (p); __typeof__(e) __e = (e); _Bool __r = *__p == *__e; if (__r) *__p = (v); else *__e = *__p; __r; })\n#define atomic_compare_exchange_weak(p, e, v) atomic_compare_exchange_strong(p, e, v)\n#define atomic_flag_test_and_set(p) ({ __typeof__(p) __p = (p); _Bool __o = __p->_Value; __p->_Value = 1; __o; })\n#define atomic_flag_clear(p) ((void)((p)->_Value = 0))\n#define atomic_thread_fence(m) ((void)0)\n#define atomic_is_lock_free(p) 1\n",
  "locale.h":
    "#define LC_CTYPE 0\n#define LC_NUMERIC 1\n#define LC_TIME 2\n#define LC_COLLATE 3\n#define LC_MONETARY 4\n#define LC_ALL 6\n",
  "dirent.h": "#define DT_UNKNOWN 0\n#define DT_DIR 4\n#define DT_REG 8\n",
  "errno.h":
    "#define EPERM 1\n#define ESRCH 3\n#define EINTR 4\n#define EIO 5\n#define E2BIG 7\n#define EBADF 9\n#define EAGAIN 11\n#define EACCES 13\n#define EFAULT 14\n#define EBUSY 16\n#define EEXIST 17\n#define ENOTDIR 20\n#define EISDIR 21\n#define EMFILE 24\n#define ENOSPC 28\n#define ESPIPE 29\n#define ENOTEMPTY 39\n#define EPIPE 32\n#define EDOM 33\n",
  "float.h":
    "#define FLT_RADIX 2\n#define FLT_DIG 6\n#define DBL_DIG 15\n#define FLT_MANT_DIG 24\n#define DBL_MANT_DIG 53\n#define FLT_DECIMAL_DIG 9\n#define DBL_DECIMAL_DIG 17\n#define FLT_MIN_EXP (-125)\n#define FLT_MAX_EXP 128\n#define DBL_MIN_EXP (-1021)\n#define DBL_MAX_EXP 1024\n#define FLT_MIN_10_EXP (-37)\n#define FLT_MAX_10_EXP 38\n#define DBL_MIN_10_EXP (-307)\n#define DBL_MAX_10_EXP 308\n#define FLT_TRUE_MIN 1.40129846432481707092e-45F\n#define DBL_TRUE_MIN 4.94065645841246544177e-324\n",
  "math.h":
    "#define M_PI_2 1.57079632679489661923\n#define M_PI_4 0.78539816339744830962\n#define M_1_PI 0.31830988618379067154\n#define M_2_PI 0.63661977236758134308\n#define M_SQRT2 1.41421356237309504880\n#define M_SQRT1_2 0.70710678118654752440\n#define M_LN2 0.69314718055994530942\n#define M_LN10 2.30258509299404568402\n#define HUGE_VALF (1e999F)\n",
});
/* Types that come with a header. They are read as if they stood where the #include is. */
const TIMESPEC = "struct timespec { time_t tv_sec; long tv_nsec; };",
  DECL_OF = {
    "time.h": [
      TIMESPEC,
      "struct tm { int tm_sec, tm_min, tm_hour, tm_mday, tm_mon, tm_year, tm_wday, tm_yday, tm_isdst; long tm_gmtoff; const char *tm_zone; };",
    ],
    "sys/time.h": ["struct timeval { time_t tv_sec; long tv_usec; };"],
    "signal.h": [
      TIMESPEC,
      "typedef void (*sighandler_t)(int); typedef int sig_atomic_t; typedef struct { unsigned long __val[16]; } sigset_t; typedef struct { int si_signo, si_errno, si_code; void *si_addr; char __pad[104]; } siginfo_t; struct sigaction { union { void (*sa_handler)(int); void (*sa_sigaction)(int, siginfo_t *, void *); }; sigset_t sa_mask; int sa_flags; void (*sa_restorer)(void); };",
    ],
    "stdio.h": ["typedef struct { long __pos; unsigned long __state; } fpos_t;"],
    "sys/stat.h": [
      TIMESPEC,
      "struct stat { unsigned long st_dev, st_ino, st_nlink; mode_t st_mode; uid_t st_uid; gid_t st_gid; int __pad; unsigned long st_rdev; off_t st_size; long st_blksize, st_blocks; struct timespec st_atim, st_mtim, st_ctim; long __unused[3]; };",
    ],
    "dirent.h": [
      "struct dirent { unsigned long d_ino; long d_off; unsigned short d_reclen; unsigned char d_type; char d_name[256]; }; typedef struct __dirstream DIR;",
    ],
    "locale.h": [
      "struct lconv { char *decimal_point, *thousands_sep, *grouping, *int_curr_symbol, *currency_symbol, *mon_decimal_point, *mon_thousands_sep, *mon_grouping, *positive_sign, *negative_sign; char int_frac_digits, frac_digits, p_cs_precedes, p_sep_by_space, n_cs_precedes, n_sep_by_space, p_sign_posn, n_sign_posn, int_p_cs_precedes, int_p_sep_by_space, int_n_cs_precedes, int_n_sep_by_space, int_p_sign_posn, int_n_sign_posn; };",
    ],
    "stdatomic.h": [
      "typedef enum { memory_order_relaxed, memory_order_consume, memory_order_acquire, memory_order_release, memory_order_acq_rel, memory_order_seq_cst } memory_order; typedef _Bool atomic_bool; typedef char atomic_char; typedef signed char atomic_schar; typedef unsigned char atomic_uchar; typedef short atomic_short; typedef unsigned short atomic_ushort; typedef int atomic_int; typedef unsigned int atomic_uint; typedef long atomic_long; typedef unsigned long atomic_ulong; typedef long long atomic_llong; typedef unsigned long long atomic_ullong; typedef unsigned long atomic_size_t; typedef long atomic_intptr_t; typedef unsigned long atomic_uintptr_t; typedef struct { _Bool _Value; } atomic_flag;",
    ],
    "stdlib.h": [
      "typedef struct { int quot, rem; } div_t; typedef struct { long quot, rem; } ldiv_t; typedef struct { long long quot, rem; } lldiv_t;",
    ],
  };
/* what to include for a name that only exists with its header */
const HINT = { bool: "stdbool.h", tm: "time.h" };
for (const h in PRE_OF) for (const m of PRE_OF[h].matchAll(/^#define (\w+)/gm)) HINT[m[1]] ??= h;
for (const h in DECL_OF) for (const d of DECL_OF[h]) for (const m of d.matchAll(/(\w+_t);/g)) HINT[m[1]] ??= h;
Object.assign(HINT, {
  sighandler_t: "signal.h",
  stat: "sys/stat.h",
  dirent: "dirent.h",
  DIR: "dirent.h",
  lconv: "locale.h",
});
/* How tightly operators bind, for macros that paste text without parentheses. */
const BINDS = {};
[
  "= += -= *= /= %= &= |= ^= <<= >>=",
  "?",
  "||",
  "&&",
  "|",
  "^",
  "&",
  "== !=",
  "< > <= >=",
  "<< >>",
  "+ -",
  "* / %",
].forEach((l, k) => l.split(" ").forEach((o) => (BINDS[o] = k)));
const UNARY = 20,
  ends = (t) => t && (t.k !== "p" || t.s === ")" || t.s === "]"), // an operand can end with this token
  /* how tightly the operator at token k of a list binds */
  binds = (l, k) => {
    const t = l[k];
    if (t?.k !== "p") return -1;
    return ends(l[k - 1]) ? (BINDS[t.s] ?? -1) : /^[-!~*&]$/.test(t.s) ? UNARY : -1;
  },
  /* the operator that is carried out last in a piece of an expression */
  loosest = (l) => {
    let d = 0,
      at = -1,
      min = UNARY;
    for (let k = 0; k < l.length; k++) {
      if (l[k].k !== "p") continue;
      if (/^[([{]$/.test(l[k].s)) d++;
      else if (/^[)\]}]$/.test(l[k].s)) d--;
      else if (l[k].s === ";" || (l[k].s === "," && !d)) return -1;
      else if (!d && k + 1 < l.length && ends(l[k - 1])) {
        const b = BINDS[l[k].s];
        if (b < min) {
          min = b;
          at = k;
        }
      }
    }
    return at;
  },
  /* true if the operator of the piece l is torn apart by the operators before and after it */
  torn = (l, before, after) => {
    const k = loosest(l);
    if (k < 0) return false;
    const b = BINDS[l[k].s];
    return b < before || b < after || (b === before && b > 8 && !/^[+*]$/.test(l[k].s));
  };
function preprocess(src, warn) {
  const macros = new Map(),
    out = [],
    included = new Set(),
    told = new Set(); // the headers already asked for
  /* A constant or type of a header is used without that header. Stepframe knows it anyway, but gcc stops there. */
  const needs = (n, t) => {
    const h = NAME_IN[n];
    if (!h || t.sys || told.has(h[0]) || h.some((x) => included.has(x))) return;
    told.add(h[0]);
    warn(`'${n}' needs #include <${h[0]}>. gcc does not compile the program without it`, t);
  };
  function define(t, sys) {
    const nm = t[0];
    if (!nm || nm.k !== "id") throw new CErr("macro names must be identifiers", nm || t.at);
    let i = 1,
      ps = null,
      va = false,
      vn = "__VA_ARGS__";
    if (t[1] && t[1].s === "(" && !t[1].sp) {
      ps = [];
      i = 2;
      while (t[i] && t[i].s !== ")") {
        if (t[i].s === "...") {
          va = true;
          if (t[i - 1].k === "id") vn = ps.pop();
        } else if (t[i].k === "id") ps.push(t[i].s);
        else if (t[i].s !== ",") throw new CErr("bad macro parameter list", t[i]);
        i++;
      }
      i++;
      if (va) ps.push(vn);
    }
    const body = t.slice(i);
    if (!sys && !ps && body.length > 1) {
      const num = (k) => /^(num|chr|str)$/.test(body[k]?.k) || (body[k]?.s === "-" && body[k + 1]?.k === "num");
      if (body.at(-1).s === ";" && (num(0) || body[0].s === "(") && body.every((x) => x.s !== "{"))
        warn(`the ';' is part of ${nm.s} and is pasted wherever ${nm.s} is used. Leave it out`, body.at(-1));
      if (body[0].s === "=" && num(1))
        warn(
          `the '=' is part of ${nm.s} and is pasted wherever ${nm.s} is used. Write #define ${nm.s} ${body[1].s}`,
          body[0],
        );
    }
    if (sys) for (const x of body) x.sys = true; // not written by the user
    macros.set(nm.s, { ps, va, body, from: sys && NAME_IN[nm.s] });
  }
  /* a ## b */
  const paste = (a, b) => lex(a.s + b.s).flatMap((z, k) => (z.k === "nl" ? [] : [{ ...z, sp: k ? z.sp : a.sp }]));
  function expand(toks, hide = new Set()) {
    const r = [];
    let q = toks.slice(),
      i = 0;
    for (; i < q.length; i++) {
      const t = q[i];
      if (t.k !== "id" || t.no) {
        r.push(t);
        continue;
      }
      if (t.s === "__LINE__") {
        r.push({ ...t, k: "num", s: String(t.l) });
        continue;
      }
      if (t.s === "__FILE__") {
        r.push({ ...t, k: "str", s: '"main.c"' });
        continue;
      }
      const m = macros.get(t.s);
      if (!m || (t.h && t.h.has(t.s))) {
        r.push(t);
        continue;
      }
      let body,
        loose = "", // what needs parentheses in the macro
        end = i;
      if (m.ps) {
        let j = i + 1;
        while (q[j] && q[j].k === "nl") j++;
        if (!q[j] || q[j].s !== "(") {
          r.push(t);
          continue;
        }
        const args = [[]];
        let d = 1;
        j++;
        for (; j < q.length; j++) {
          const x = q[j];
          if (x.k === "nl") continue;
          if (x.s === "(" && x.k === "p") d++;
          else if (x.s === ")" && x.k === "p" && !--d) break;
          if (x.s === "," && x.k === "p" && d === 1 && !(m.va && args.length >= m.ps.length)) args.push([]);
          else args.at(-1).push(x);
        }
        if (j >= q.length) throw new CErr(`unterminated argument list invoking macro "${t.s}"`, t);
        end = j;
        if (!m.ps.length && args.length === 1 && !args[0].length) args.pop();
        if (m.va && args.length === m.ps.length - 1) args.push([]);
        if (args.length !== m.ps.length)
          throw new CErr(`macro "${t.s}" passed ${args.length} arguments, but takes ${m.ps.length}`, t);
        const at = (s) => m.ps.indexOf(s),
          ready = [],
          pre = (k) => (ready[k] ??= expand(args[k])),
          /* what replaces a parameter stands where the parameter stood */
          like = (l, x) => l.map((z, k) => (k ? z : { ...z, sp: x.sp }));
        body = [];
        /* SQ(1 + 2) with a macro that says x * x */
        for (let b = 0; b < m.body.length; b++) {
          const x = m.body[b],
            p = x.k === "id" && !x.sys ? at(x.s) : -1;
          if (p < 0 || /^##?$/.test(m.body[b - 1]?.s) || m.body[b + 1]?.s === "##") continue;
          if (torn(pre(p), binds(m.body, b - 1), binds(m.body, b + 1))) loose = `${x.s} in its definition: (${x.s})`;
        }
        let hole = false; // the operand before ## was an empty argument
        for (let b = 0; b < m.body.length; b++) {
          const x = m.body[b],
            y = m.body[b + 1];
          if (x.s === "#" && y && at(y.s) >= 0) {
            const s = args[at(y.s)].map((z, k) => (k && z.sp ? " " : "") + z.s).join("");
            body.push({ k: "str", s: '"' + s.replace(/["\\]/g, "\\$&") + '"', sp: x.sp });
            b++;
            continue;
          }
          if (x.s === "##" && y && (hole || body.length)) {
            let rhs = at(y.s) >= 0 ? args[at(y.s)] : [y];
            b++;
            if (!hole && m.va && y.s === m.ps.at(-1) && body.at(-1).s === ",") {
              if (rhs.length) body.push(...rhs);
              else body.pop();
              continue;
            }
            if (!rhs.length) continue;
            if (hole) body.push(...like(rhs, m.body[b - 2]));
            else body.push(...paste(body.pop(), rhs[0]), ...rhs.slice(1));
            hole = false;
            continue;
          }
          const p = x.k === "id" ? at(x.s) : -1;
          hole = p >= 0 && y?.s === "##" && !args[p].length;
          if (p >= 0) body.push(...like(y?.s === "##" ? args[p] : pre(p), x));
          else body.push(x);
        }
      } else {
        body = [];
        for (let b = 0; b < m.body.length; b++)
          if (m.body[b].s === "##" && body.length && m.body[b + 1]) body.push(...paste(body.pop(), m.body[++b]));
          else body.push(m.body[b]);
      }
      if (m.from) needs(t.s, t);
      const all = [r.at(-2), r.at(-1), ...q.slice(i, end + 1), q[end + 1]],
        n = all.length;
      if (!loose && !m.body[0]?.sys && torn(body, binds(all, 1), q[end + 1] ? binds(all, n - 1) : -1))
        loose = "its whole definition";
      if (loose && !t.h && !m.told) {
        m.told = true;
        const text = (l) => l.map((x, k) => (k && x.sp ? " " : "") + x.s).join(""),
          outer = loose[0] === "i",
          a = outer && binds(all, 1) >= 0 ? r.slice(-(ends(r.at(-2)) ? 2 : 1)) : [],
          z = outer && binds(all, n - 1) >= 0 ? q.slice(end + 1, end + 3) : [],
          old = text([...a, ...q.slice(i, end + 1), ...z]),
          now = text([...a, ...body, ...z]);
        if (now.length < 90)
          warn(`${old} becomes ${now}, because a macro only pastes text. Put parentheses around ${loose}`, t);
      }
      const h = new Set(m.ps ? [...(t.h || [])].filter((z) => q[end].h?.has(z)) : t.h || []);
      h.add(t.s);
      q.splice(
        i,
        end - i + 1,
        ...body.map((x, k) => ({ ...x, sp: k ? x.sp : t.sp, l: t.l, c: t.c, h: x.h ? new Set([...x.h, ...h]) : h })),
      );
      i--;
      if (q.length > 2e6) throw new CErr("macro expansion is too large", t);
    }
    return r;
  }
  function cond(toks, at) {
    const t = [];
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].s === "defined") {
        const p = toks[i + 1]?.s === "(";
        const n = toks[i + (p ? 2 : 1)];
        t.push({ k: "num", s: macros.has(n?.s) ? "1" : "0" });
        i += p ? 3 : 1;
      } else t.push(toks[i]);
    }
    const e = expand(t).filter((x) => x.k !== "nl");
    let i = 0;
    const P = {
      "||": 1,
      "&&": 2,
      "|": 3,
      "^": 4,
      "&": 5,
      "==": 6,
      "!=": 6,
      "<": 7,
      ">": 7,
      "<=": 7,
      ">=": 7,
      "<<": 8,
      ">>": 8,
      "+": 9,
      "-": 9,
      "*": 10,
      "/": 10,
      "%": 10,
    };
    const b = (x) => (x ? 1n : 0n);
    const F = {
      "||": (a, c) => b(a || c),
      "&&": (a, c) => b(a && c),
      "|": (a, c) => a | c,
      "^": (a, c) => a ^ c,
      "&": (a, c) => a & c,
      "==": (a, c) => b(a === c),
      "!=": (a, c) => b(a !== c),
      "<": (a, c) => b(a < c),
      ">": (a, c) => b(a > c),
      "<=": (a, c) => b(a <= c),
      ">=": (a, c) => b(a >= c),
      "<<": (a, c) => a << c,
      ">>": (a, c) => a >> c,
      "+": (a, c) => a + c,
      "-": (a, c) => a - c,
      "*": (a, c) => a * c,
      "/": (a, c) => (c ? a / c : 0n),
      "%": (a, c) => (c ? a % c : 0n),
    };
    const un = () => {
      const x = e[i++];
      if (!x) throw new CErr("#if with no expression", at);
      if (x.s === "!") return b(!un());
      if (x.s === "-") return -un();
      if (x.s === "+") return un();
      if (x.s === "~") return ~un();
      if (x.s === "(") {
        const v = tern();
        i++;
        return v;
      }
      if (x.k === "num") {
        const v = x.s.replace(/[uUlL']/g, "").replace(/^0(?=\d)/, "0o");
        if (!/^(\d+|0o[0-7]+|0x[\da-f]+|0b[01]+)$/i.test(v)) throw new CErr(`invalid number '${x.s}' in #if`, x);
        return BigInt(v);
      }
      if (x.k === "chr") return BigInt(unescape(x.s.slice(1, -1), x)[0]);
      if (x.k === "id") return 0n;
      throw new CErr("bad expression in #if", at);
    };
    const bin = (p) => {
      let a = un();
      while (e[i] && P[e[i].s] >= p) {
        const o = e[i++].s;
        a = F[o](a, bin(P[o] + 1));
      }
      return a;
    };
    const tern = () => {
      const c = bin(1);
      if (e[i]?.s === "?") {
        i++;
        const a = tern();
        i++;
        const d = tern();
        return c ? a : d;
      }
      return c;
    };
    return !!tern();
  }
  /* The names of a header that is not included are free: a program can have its own assert() or EOF. */
  function release(text, toks) {
    const inc = new Set([...text.matchAll(/^[ \t]*#[ \t]*include[ \t]*[<"]([^>"]+)[>"]/gm)].map((m) => m[1]));
    let depth = 0; // of the braces of an enum
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i],
        a = toks[i - 1],
        b = toks[i - 2];
      if (t.s === "{" && (a?.s === "enum" || b?.s === "enum")) depth = 1;
      else if (t.s === "}") depth = 0;
      const from = t.k === "id" && macros.get(t.s)?.from;
      if (!from || !a || from.some((h) => inc.has(h))) continue;
      if (
        depth
          ? /^[{,\n]$/.test(a.s)
          : a.k === "id"
            ? !/^(return|case|else|do|goto|sizeof|defined?|undef|ifn?def|el?if)$/.test(a.s)
            : a.s === "*" && /^(void|char|short|int|long|float|double|signed|unsigned|const)$/.test(b?.s)
      )
        macros.delete(t.s);
    }
  }
  function go(text, sys) {
    const toks = lex(text),
      st = [],
      packs = [];
    let i = 0,
      run = [],
      pack = 0;
    if (!sys) release(text, toks);
    const flush = () => {
      if (run.length) {
        for (const t of expand(run)) out.push(t);
        run = [];
      }
    };
    while (i < toks.length) {
      let j = i;
      while (toks[j].k !== "nl") j++;
      const line = toks.slice(i, j);
      i = j + 1;
      if (pack) for (const t of line) t.pk = pack;
      const on = st.every((s) => s.on);
      if (line[0]?.s !== "#") {
        if (on) for (const t of line) run.push(t);
        continue;
      }
      const d = line[1]?.s,
        rest = line.slice(2),
        at = line[1] || line[0];
      rest.at = at;
      if (d === "ifdef" || d === "ifndef") {
        const v = on && macros.has(rest[0]?.s) === (d === "ifdef");
        st.push({ on: v, done: v || !on, at });
      } else if (d === "if") {
        const v = on && cond(rest, at);
        st.push({ on: v, done: v || !on, at });
      } else if (d === "elif" || d === "else") {
        const s = st.at(-1);
        if (!s) throw new CErr(`#${d} without #if`, at);
        if (s.done) s.on = false;
        else s.on = s.done = d === "else" || cond(rest, at);
      } else if (d === "endif") {
        if (!st.pop()) throw new CErr("#endif without #if", at);
      } else if (!on || d == null || d === "line") continue;
      else if (d === "pragma") {
        if (rest[0]?.s === "pack") {
          const a = rest
            .filter((t) => t.k === "id" || t.k === "num")
            .slice(1)
            .map((t) => t.s);
          if (a[0] === "push") packs.push(pack);
          if (a[0] === "pop") pack = packs.pop() || 0;
          const n = a.find((x) => /^\d/.test(x));
          if (n) pack = +n;
          else if (!a.length) pack = 0;
        }
      } else if (d === "define") {
        flush();
        define(rest, sys);
      } else if (d === "undef") {
        flush();
        macros.delete(rest[0]?.s);
      } else if (d === "include") {
        const n =
          rest[0]?.k === "str"
            ? rest[0].s.slice(1, -1)
            : rest
                .slice(1, -1)
                .map((t) => t.s)
                .join("");
        if (n === "wchar.h" || !(n in HEADERS)) throw new CErr(`${n}: this header is not available in Stepframe`, at);
        if (included.has(n)) continue;
        included.add(n);
        if (DECL_OF[n]) {
          flush();
          for (const d of DECL_OF[n])
            if (!included.has(d)) {
              included.add(d);
              for (const t of lex(d)) if (t.k !== "nl") out.push({ ...t, l: at?.l || 1, c: 0 });
            }
        }
        if (PRE_OF[n]) {
          flush();
          for (const L of PRE_OF[n].trim().split("\n")) define(lex(L).slice(2, -1), true);
        }
      } else if (d === "error") throw new CErr("#error " + rest.map((t) => t.s).join(" "), at);
      else if (d === "warning") warn("#warning " + rest.map((t) => t.s).join(" "), at);
      else throw new CErr(`invalid preprocessing directive #${d}`, at);
    }
    if (st.length) throw new CErr("unterminated #if", st.at(-1).at);
    flush();
  }
  go(PRE, true);
  out.length = 0;
  go(src);
  return { toks: out, included, needs };
}

/* ---------- types ---------- */
const T = {},
  prim = (id, n, k, s, u = 0) => (T[id] = { k, s, al: s, u, n });
prim("void", "void", "void", 0);
prim("bool", "_Bool", "bool", 1, 1);
prim("char", "char", "int", 1);
prim("schar", "signed char", "int", 1);
prim("uchar", "unsigned char", "int", 1, 1);
prim("short", "short", "int", 2);
prim("ushort", "unsigned short", "int", 2, 1);
prim("int", "int", "int", 4);
prim("uint", "unsigned int", "int", 4, 1);
prim("long", "long", "int", 8);
prim("ulong", "unsigned long", "int", 8, 1);
prim("llong", "long long", "int", 8);
prim("ullong", "unsigned long long", "int", 8, 1);
prim("float", "float", "float", 4);
prim("double", "double", "float", 8);
prim("ldouble", "long double", "float", 16);
T.char.ch = true;
const ptr = (t) => ({ k: "ptr", s: 8, al: 8, u: 1, t }),
  arr = (t, n) => ({
    k: "arr",
    t,
    n,
    get s() {
      return n == null || t.s == null ? (n == null && !this.vn ? 0 : undefined) : n * t.s;
    },
    get al() {
      return t.al;
    },
  });
const alias = (t, n) => {
  const a = Object.create(t);
  a.n = n;
  return a;
};
const konst = (t) => {
  if (t.cst) return t;
  const a = Object.create(t);
  a.cst = true;
  return a;
};
const isInt = (t) => t.k === "int" || t.k === "enum" || t.k === "bool",
  isFlt = (t) => t.k === "float",
  isNum = (t) => isInt(t) || isFlt(t),
  isAgg = (t) => t.k === "struct" || t.k === "union",
  isScalar = (t) => isNum(t) || t.k === "ptr",
  wide = (t) => isInt(t) && t.s === 8;
function tname(t, d = "") {
  const q = t.cst && !(t.k === "arr") ? "const " : "";
  if (Object.hasOwn(t, "n") && typeof t.n === "string" && t.k !== "arr") return q + t.n + (d ? " " + d : "");
  if (t.k === "ptr")
    return t.n && typeof t.n === "string"
      ? q + t.n + (d ? " " + d : "")
      : tname(
          t.t,
          /arr|func/.test(t.t.k) && !(typeof t.t.n === "string")
            ? "(*" + (t.cst ? " const" : "") + d + ")"
            : "*" + (t.cst ? " const" : "") + d,
        );
  if (t.k === "arr") return typeof t.n === "string" ? t.n : tname(t.t, d + "[" + (t.n ?? "") + "]");
  if (t.k === "func")
    return typeof t.n === "string"
      ? t.n + (d ? " " + d : "")
      : tname(
          t.r,
          d +
            "(" +
            (t.ps
              .map((p) => tname(p.t))
              .concat(t.va ? ["..."] : [])
              .join(", ") || "void") +
            ")",
        );
  return q + (t.n ?? t.k) + (d ? " " + d : "");
}
const alen = (t) => {
  while (typeof t.n === "string") t = Object.getPrototypeOf(t);
  return t.n;
};
const exactly = (a, b, top) =>
  (top ? !a.cst : !a.cst === !b.cst) &&
  a.k === b.k &&
  (a.k === "ptr"
    ? exactly(a.t, b.t)
    : isAgg(a) || a.k === "enum"
      ? a.id === b.id
      : a.k === "arr"
        ? alen(a) === alen(b) && exactly(a.t, b.t)
        : a.k === "func"
          ? same(a.r, b.r) && a.ps.length === b.ps.length
          : root(a) === root(b));
const root = (t) => {
  while (t && !Object.values(T).includes(t)) t = Object.getPrototypeOf(t);
  return t;
};
const same = (a, b) =>
  a.k === b.k &&
  (a.k === "ptr"
    ? same(a.t, b.t)
    : isAgg(a)
      ? a.id === b.id
      : a.k === "arr"
        ? same(a.t, b.t)
        : a.k === "func" || (a.s === b.s && a.u === b.u));

/* ---------- memory ---------- */
class Seg {
  constructor(b, n, name, ro) {
    this.b = b;
    this.name = name;
    this.ro = ro;
    this.alloc(n);
  }
  alloc(n) {
    this.n = n;
    this.e = this.b + n;
    const u = new Uint8Array(n),
      s = new Uint8Array(n),
      k = new Uint8Array(n),
      v = new Float64Array((n >> 8) + 1);
    if (this.u) {
      u.set(this.u);
      s.set(this.sh);
      k.set(this.k);
      v.set(this.v);
    }
    this.u = u;
    this.sh = s;
    this.k = k;
    this.v = v;
    this.d = new DataView(u.buffer);
  }
}
/* ---------- malloc ----------
   The allocator of glibc 2.39, step by step and in the program's own memory: the size in front of every chunk, the lists of free chunks and
   the heads of these lists are ordinary bytes. So blocks land where they land in a real program, and a program that overwrites them gets
   what it would really get: a block in an odd place, or "corrupted size vs. prev_size".
   M: the memory. rd(p) reads 8 bytes as a signed number, wr(p, x) writes them, lo(p) reads the low 4 bytes, copy(d, s, n), clear(p, n),
   xor(d, a, b) stores the 8 bytes at a XOR (b >> 12), sbrk(n) and mmap(n) return an address or 0, munmap(p), die(text) stops the program,
   arena: where malloc keeps its own variables. */
const MALLOC = { FAST: 0x10, TOP: 0x60, REST: 0x68, BINS: 0x60, MAP: 0x860, SIZE: 0x898, TCACHE: 0x290 };
function ptmalloc(M) {
  const { rd, wr, lo, die, arena } = M,
    PAGE = 4096,
    MIN = 32,
    KEY = [0xa7e2b462, 0x9d3f1c55], // in a real program this is random
    TOP = arena + MALLOC.TOP,
    REST = arena + MALLOC.REST,
    FAST = arena + MALLOC.FAST,
    HAVE_FAST = arena + 8,
    UNSORTED = arena + MALLOC.BINS,
    up = (n, a) => Math.ceil(n / a) * a;
  let tcache = 0, // where the tcache is, once there is one
    system = 0, // how much memory the heap has from the system
    mapFrom = 128 * 1024, // from this size on, a block gets pages of its own
    trimFrom = 128 * 1024,
    maps = 0;
  /* sizes are unsigned: a negative number here is a huge one */
  const U = (x) => (x < 0 ? x + 2 ** 64 : x),
    raw = (p) => U(rd(p + 8)),
    size = (p) => {
      const x = rd(p + 8);
      return x - (lo(p + 8) & 7);
    },
    usize = (p) => U(size(p)),
    prevUsed = (p) => lo(p + 8) & 1,
    mapped = (p) => lo(p + 8) & 2,
    head = (p, x) => wr(p + 8, x),
    foot = (p, n) => wr(p + n, n),
    headSize = (p, n) => head(p, n + (lo(p + 8) & 7)),
    used = (p, n) => prevUsed(p + n), // is the chunk at p, of n bytes, in use? The chunk after it knows
    setUsed = (p, n) => {
      if (!prevUsed(p + n)) wr(p + n + 8, rd(p + n + 8) + 1);
    },
    clearUsed = (p) => {
      if (prevUsed(p)) wr(p + 8, rd(p + 8) - 1);
    },
    fd = (p) => rd(p + 16),
    bk = (p) => rd(p + 24),
    setFd = (p, x) => wr(p + 16, x),
    setBk = (p, x) => wr(p + 24, x),
    fdN = (p) => rd(p + 32),
    bkN = (p) => rd(p + 40),
    setFdN = (p, x) => wr(p + 32, x),
    setBkN = (p, x) => wr(p + 40, x),
    odd = (p) => p % 16 !== 0,
    small = (n) => U(n) < 1024,
    bin = (i) => UNSORTED + (i - 1) * 16,
    largeIndex = (n) => {
      const s = (k) => Math.floor(n / 2 ** k);
      return s(6) <= 48
        ? 48 + s(6)
        : s(9) <= 20
          ? 91 + s(9)
          : s(12) <= 10
            ? 110 + s(12)
            : s(15) <= 4
              ? 119 + s(15)
              : s(18) <= 2
                ? 124 + s(18)
                : 126;
    },
    index = (n) => (small(n) ? n / 16 : largeIndex(n)),
    fastIndex = (n) => (Math.floor(U(n) / 16) % 2 ** 28) - 2,
    request = (n) => Math.max(MIN, up(n + 8, 16));

  /* ----- the tcache: 64 lists of up to 7 free blocks each ----- */
  const slot = (n) => (n < 0 ? 64 : Math.min(64, Math.floor((n - 17) / 16))),
    countAt = (i) => tcache + 2 * i,
    count = (i) => lo(countAt(i)) & 0xffff,
    setCount = (i, n) => M.wr2(countAt(i), n),
    entry = (i) => tcache + 128 + 8 * i,
    room = (i) => tcache && i < 64 && count(i) < 7;
  function stash(p, i) {
    const e = p + 16;
    M.key(e + 8, KEY);
    M.xor(e, entry(i), e); // the pointer to the next one is mixed with the address it stands at
    wr(entry(i), e);
    setCount(i, count(i) + 1);
  }
  function unstash(i) {
    const e = rd(entry(i));
    if (odd(e)) die("malloc(): unaligned tcache chunk detected");
    M.xor(entry(i), e, e);
    setCount(i, count(i) - 1);
    wr(e + 8, 0);
    return e;
  }
  const reveal = (p) => M.reveal(p + 16);
  function begin() {
    if (tcache) return;
    const p = take(MALLOC.TCACHE - 16);
    if (!p) return;
    M.clear(p, MALLOC.TCACHE - 16);
    tcache = p;
  }
  function init() {
    if (rd(TOP)) return;
    for (let i = 1; i < 128; i++) {
      setFd(bin(i), bin(i));
      setBk(bin(i), bin(i));
    }
    wr(TOP, UNSORTED);
  }

  /* ----- lists ----- */
  function unlink(p) {
    if (size(p) !== rd(p + size(p))) die("corrupted size vs. prev_size");
    const f = fd(p),
      b = bk(p);
    if (bk(f) !== p || fd(b) !== p) die("corrupted double-linked list");
    setBk(f, b);
    setFd(b, f);
    if (!small(raw(p)) && fdN(p)) {
      const fn = fdN(p),
        bn = bkN(p);
      if (bkN(fn) !== p || fdN(bn) !== p) die("corrupted double-linked list (not small)");
      if (!fdN(f)) {
        if (fn === p) {
          setFdN(f, f);
          setBkN(f, f);
        } else {
          setFdN(f, fn);
          setBkN(f, bn);
          setBkN(fn, f);
          setFdN(bn, f);
        }
      } else {
        setBkN(fn, bn);
        setFdN(bn, fn);
      }
    }
  }
  const noNext = (p, n) => {
    if (!small(n)) {
      setFdN(p, 0);
      setBkN(p, 0);
    }
  };
  function unsorted(p, n, text) {
    const f = fd(UNSORTED);
    if (bk(f) !== UNSORTED) die(text);
    setFd(p, f);
    setBk(p, UNSORTED);
    noNext(p, n);
    setFd(UNSORTED, p);
    setBk(f, p);
  }
  /* gives n bytes of the chunk p, which has z, and returns the block */
  function split(p, z, n) {
    head(p, n + 1);
    head(p + n, z - n + 1);
    foot(p + n, z - n);
    return p + 16;
  }

  /* ----- free ----- */
  function consolidate() {
    M.wr4(HAVE_FAST, 0);
    for (let i = 0; i < 10; i++) {
      let p = rd(FAST + 8 * i);
      wr(FAST + 8 * i, 0);
      while (p) {
        if (odd(p)) die("malloc_consolidate(): unaligned fastbin chunk detected");
        if (fastIndex(size(p)) !== i) die("malloc_consolidate(): invalid chunk size");
        const next = reveal(p);
        let n = size(p);
        const after = p + n,
          z = size(after);
        if (!prevUsed(p)) {
          const b = rd(p);
          n += b;
          p -= b;
          if (size(p) !== b) die("corrupted size vs. prev_size in fastbins");
          unlink(p);
        }
        if (after !== rd(TOP)) {
          if (!used(after, z)) {
            n += z;
            unlink(after);
          } else clearUsed(after);
          const f = fd(UNSORTED);
          setFd(UNSORTED, p);
          setBk(f, p);
          noNext(p, n);
          head(p, n + 1);
          setBk(p, UNSORTED);
          setFd(p, f);
          foot(p, n);
        } else {
          head(p, n + z + 1);
          wr(TOP, p);
        }
        p = next;
      }
    }
  }
  function trim(pad) {
    const top = rd(TOP),
      n = usize(top),
      area = n - MIN - 1;
    if (area <= pad) return;
    const extra = Math.floor((area - pad) / PAGE) * PAGE;
    if (!extra || M.sbrk(0) !== top + n) return;
    M.sbrk(-extra);
    system -= extra;
    head(top, n - extra + 1);
  }
  /* turns p, whose neighbour before it is in use, into a free chunk */
  function release(p, n, next, z) {
    if (next !== rd(TOP)) {
      if (!used(next, z)) {
        unlink(next);
        n += z;
      } else clearUsed(next);
      unsorted(p, n, "free(): corrupted unsorted chunks");
      head(p, n + 1);
      foot(p, n);
    } else {
      n += z;
      head(p, n + 1);
      wr(TOP, p);
    }
    return n;
  }
  function tidy(n) {
    if (U(n) < 65536) return;
    if (lo(HAVE_FAST)) consolidate();
    if (usize(rd(TOP)) >= trimFrom) trim(128 * 1024);
  }
  function merge(p, n) {
    const top = rd(TOP),
      next = p + n;
    if (p === top) die("double free or corruption (top)");
    if (next >= top + size(top)) die("double free or corruption (out)");
    if (!prevUsed(next)) die("double free or corruption (!prev)");
    const z = size(next);
    if (raw(next) <= 16 || U(z) >= system) die("free(): invalid next size (normal)");
    if (!prevUsed(p)) {
      const b = rd(p);
      n += b;
      p -= b;
      if (size(p) !== b) die("corrupted size vs. prev_size while consolidating");
      unlink(p);
    }
    tidy(release(p, n, next, z));
  }
  function give(p) {
    const n = size(p);
    if (!n || U(p) > 2 ** 64 - U(n) || odd(p)) die("free(): invalid pointer"); // the first is how glibc's test turns out for 0
    if (U(n) < MIN || lo(p + 8) & 8) die("free(): invalid size");
    const i = slot(U(n));
    if (tcache && i < 64) {
      if (M.keyed(p + 24, KEY)) {
        let k = 0;
        for (let t = rd(entry(i)); t; t = M.reveal(t), k++) {
          if (k >= 7) die("free(): too many chunks detected in tcache");
          if (odd(t)) die("free(): unaligned chunk detected in tcache 2");
          if (t === p + 16) die("free(): double free detected in tcache 2");
        }
      }
      if (count(i) < 7) return stash(p, i);
    }
    if (U(n) <= 128) {
      const next = p + n;
      if (raw(next) <= 16 || usize(next) >= system) die("free(): invalid next size (fast)");
      M.wr4(HAVE_FAST, 1);
      const f = FAST + 8 * fastIndex(n);
      if (rd(f) === p) die("double free or corruption (fasttop)");
      M.xor(p + 16, f, p + 16);
      wr(f, p);
    } else merge(p, n);
  }

  /* ----- malloc ----- */
  function grow(n) {
    if (n >= mapFrom && maps < 65536) {
      const z = up(n + 8, PAGE),
        p = M.mmap(z);
      if (p) {
        maps++;
        wr(p, 0);
        head(p, z + 2);
        return p + 16;
      }
    }
    const top = rd(TOP),
      z = top === UNSORTED ? 0 : usize(top),
      end = top + z;
    if (top !== UNSORTED && !(z >= MIN && prevUsed(top) && end % PAGE === 0))
      die(
        "Fatal glibc error: malloc.c:2599 (sysmalloc): assertion failed: (old_top == initial_top (av) && old_size == 0) || ((unsigned long) (old_size) >= MINSIZE && prev_inuse (old_top) && ((unsigned long) old_end & (pagesize - 1)) == 0)",
      );
    const want = up(n + 128 * 1024 + MIN - z, PAGE),
      at = M.sbrk(want);
    if (!at) return 0;
    system += want;
    if (at === end && z) head(top, want + z + 1);
    else {
      /* the first time, or the program called sbrk itself in between */
      if (z) system += at - end;
      const skip = at % 16 ? 16 - (at % 16) : 0;
      let more = skip + z;
      more += up(at + want + more, PAGE) - (at + want + more);
      if (more && !M.sbrk(more)) more = 0;
      const t = at + skip;
      wr(TOP, t);
      head(t, want + more - skip + 1);
      system += more;
      if (z) {
        const keep = Math.floor((z - 32) / 16) * 16;
        head(top, keep + 1);
        head(top + keep, 17);
        head(top + keep + 16, 17);
        if (keep >= MIN) give(top);
      }
    }
    const p = rd(TOP),
      s = usize(p);
    if (s < n + MIN) return 0;
    wr(TOP, p + n);
    head(p, n + 1);
    head(p + n, s - n + 1);
    return p + 16;
  }
  function take(bytes) {
    init();
    const n = request(bytes),
      ti = slot(n),
      cached = tcache && ti < 64;
    let i;
    if (n <= 128) {
      const f = FAST + 8 * fastIndex(n),
        p = rd(f);
      if (p) {
        if (odd(p)) die("malloc(): unaligned fastbin chunk detected 2");
        M.xor(f, p + 16, p + 16);
        if (fastIndex(size(p)) !== fastIndex(n)) die("malloc(): memory corruption (fast)");
        /* others of the same size move to the tcache */
        if (cached)
          for (let q; count(ti) < 7 && (q = rd(f));) {
            if (odd(q)) die("malloc(): unaligned fastbin chunk detected 3");
            M.xor(f, q + 16, q + 16);
            stash(q, ti);
          }
        return p + 16;
      }
    }
    if (small(n)) {
      i = n / 16;
      const b = bin(i),
        p = bk(b);
      if (p !== b) {
        const q = bk(p);
        if (fd(q) !== p) die("malloc(): smallbin double linked list corrupted");
        setUsed(p, n);
        setBk(b, q);
        setFd(q, b);
        if (cached)
          for (let t; count(ti) < 7 && (t = bk(b)) !== b;) {
            const q = bk(t);
            setUsed(t, n);
            setBk(b, q);
            setFd(q, b);
            stash(t, ti);
          }
        return p + 16;
      }
    } else {
      i = largeIndex(n);
      if (lo(HAVE_FAST)) consolidate();
    }
    for (;;) {
      let kept = false;
      for (let k = 0, p; k < 10000 && (p = bk(UNSORTED)) !== UNSORTED;) {
        const b = bk(p),
          z = size(p),
          next = p + z;
        if (U(z) <= 16 || U(z) > system) die("malloc(): invalid size (unsorted)");
        if (raw(next) < 16 || raw(next) > system) die("malloc(): invalid next size (unsorted)");
        if (rd(next) - (lo(next) & 7) !== z) die("malloc(): mismatching next->prev_size (unsorted)");
        if (fd(b) !== p || fd(p) !== UNSORTED) die("malloc(): unsorted double linked list corrupted");
        if (prevUsed(next)) die("malloc(): invalid next->prev_inuse (unsorted)");
        if (small(n) && b === UNSORTED && p === rd(REST) && z > n + MIN) {
          const r = p + n;
          setBk(UNSORTED, r);
          setFd(UNSORTED, r);
          wr(REST, r);
          setBk(r, UNSORTED);
          setFd(r, UNSORTED);
          noNext(r, z - n);
          return split(p, z, n);
        }
        setBk(UNSORTED, b);
        setFd(b, UNSORTED);
        if (z === n) {
          setUsed(p, z);
          if (cached && count(ti) < 7) {
            stash(p, ti);
            kept = true;
            continue;
          }
          return p + 16;
        }
        /* it goes into the bin for its size; the large ones are kept in order */
        const w = index(z);
        let q = bin(w),
          f = fd(q);
        if (!small(z)) {
          if (f !== q) {
            const s = z + 1;
            if (s < raw(bk(q))) {
              f = q;
              q = bk(q);
              const first = fd(f);
              setFdN(p, first);
              setBkN(p, bkN(first));
              setFdN(bkN(first), p);
              setBkN(first, p);
            } else {
              while (s < raw(f)) f = fdN(f);
              if (s === raw(f)) f = fd(f);
              else {
                setFdN(p, f);
                setBkN(p, bkN(f));
                if (fdN(bkN(f)) !== f) die("malloc(): largebin double linked list corrupted (nextsize)");
                setBkN(f, p);
                setFdN(bkN(p), p);
              }
              q = bk(f);
              if (fd(q) !== f) die("malloc(): largebin double linked list corrupted (bk)");
            }
          } else {
            setFdN(p, p);
            setBkN(p, p);
          }
        }
        const word = arena + MALLOC.MAP + 4 * (w >> 5);
        M.wr4(word, (lo(word) | (1 << (w & 31))) >>> 0);
        setBk(p, q);
        setFd(p, f);
        setBk(f, p);
        setFd(q, p);
        k++;
      }
      if (kept) return unstash(ti);
      if (!small(n)) {
        const b = bin(i);
        let p = fd(b);
        if (p !== b && raw(p) >= n) {
          p = bkN(p);
          while (usize(p) < n) p = bkN(p);
          if (p !== bk(b) && raw(p) === raw(fd(p))) p = fd(p);
          return carve(p, n, false, "malloc(): corrupted unsorted chunks");
        }
      }
      /* the next larger bin that has something */
      for (let b = i + 1; b < 128; b++) {
        const word = arena + MALLOC.MAP + 4 * (b >> 5),
          bits = lo(word);
        if (!(bits & (1 << (b & 31)))) continue;
        const p = bk(bin(b));
        if (p === bin(b)) {
          M.wr4(word, (bits & ~(1 << (b & 31))) >>> 0);
          continue;
        }
        return carve(p, n, small(n), "malloc(): corrupted unsorted chunks 2");
      }
      const top = rd(TOP),
        z = top === UNSORTED ? 0 : usize(top);
      if (z > system) die("malloc(): corrupted top size");
      if (z >= n + MIN) {
        wr(TOP, top + n);
        head(top, n + 1);
        head(top + n, z - n + 1);
        return top + 16;
      }
      if (lo(HAVE_FAST)) {
        consolidate();
        i = index(n);
      } else return grow(n);
    }
  }
  /* takes the free chunk p out of its bin and gives n bytes of it */
  function carve(p, n, rest, text) {
    const z = size(p);
    unlink(p);
    if (z - n < MIN) {
      setUsed(p, z);
      return p + 16;
    }
    unsorted(p + n, z - n, text);
    if (rest) wr(REST, p + n);
    return split(p, z, n);
  }

  /* ----- what the program calls ----- */
  const tooMuch = (n) => !(n >= 0 && n <= 2 ** 63 - 1 - 32),
    malloc = (n) => {
      if (tooMuch(n)) return 0;
      init();
      begin();
      const i = slot(request(n));
      return tcache && i < 64 && count(i) ? unstash(i) : take(n);
    },
    free = (mem) => {
      const p = mem - 16;
      init();
      if (mapped(p)) {
        const z = size(p);
        if (raw(p) > mapFrom && raw(p) <= 32 << 20) {
          mapFrom = z;
          trimFrom = 2 * z;
        }
        const from = p - rd(p),
          low = mem % PAGE;
        if (from % PAGE || (rd(p) + z) % PAGE || (low && Math.log2(low) % 1)) die("munmap_chunk(): invalid pointer");
        maps--;
        M.munmap(from);
        return;
      }
      begin();
      give(p);
    };
  function realloc(mem, bytes) {
    const p = mem - 16;
    if (mapped(p)) {
      const lead = rd(p),
        z = up(request(bytes) + lead + 8, PAGE),
        had = lead + size(p);
      if (z === had) return mem;
      const q = M.mmap(z);
      if (!q) return 0;
      M.copy(q, p - lead, Math.min(z, had));
      M.munmap(p - lead);
      head(q + lead, z - lead + 2);
      return q + lead + 16;
    }
    begin();
    const old = size(p);
    if (!old || U(p) > 2 ** 64 - U(old) || odd(p)) die("realloc(): invalid pointer");
    if (tooMuch(bytes)) return 0;
    const n = request(bytes),
      next = p + old,
      z = size(next);
    if (raw(p) <= 16 || U(old) >= system) die("realloc(): invalid old size");
    if (raw(next) <= 16 || U(z) >= system) die("realloc(): invalid next size");
    let have = old;
    if (old < n) {
      const top = rd(TOP);
      if (next === top && old + z >= n + MIN) {
        headSize(p, n);
        wr(TOP, p + n);
        head(p + n, old + z - n + 1);
        return mem;
      }
      if (next !== top && !used(next, z) && old + z >= n) {
        unlink(next);
        have = old + z;
      } else {
        const q = take(n - 15);
        if (!q) return 0;
        if (q - 16 === next) have = old + size(next);
        else {
          M.copy(q, mem, old - 8);
          give(p);
          return q;
        }
      }
    }
    if (have - n < MIN) {
      headSize(p, have);
      setUsed(p, have);
    } else {
      headSize(p, n);
      head(p + n, have - n + 1);
      setUsed(p + n, have - n);
      give(p + n);
    }
    return mem;
  }
  function aligned(a, bytes) {
    if (a <= 16) return malloc(bytes);
    if (tooMuch(bytes)) return 0;
    init();
    begin();
    a = Math.max(a, MIN);
    const n = request(bytes),
      i = slot(n);
    /* a block in the tcache may already stand right */
    if (tcache && i < 64 && count(i))
      for (let at = entry(i), e = rd(at); e; at = e, e = M.reveal(e))
        if (e % a === 0) {
          if (at === entry(i)) return unstash(i);
          M.xor(at, e, e);
          M.xor(at, at, at);
          setCount(i, count(i) - 1);
          wr(e + 8, 0);
          return e;
        }
    const m = take(n + a + MIN);
    if (!m) return 0;
    let p = m - 16;
    if (m % a) {
      let q = up(m, a) - 16;
      if (q - p < MIN) q += a;
      const lead = q - p,
        z = size(p) - lead;
      if (mapped(p)) {
        wr(q, rd(p) + lead);
        head(q, z + 2);
        return q + 16;
      }
      head(q, z + 1);
      setUsed(q, z);
      headSize(p, lead);
      merge(p, lead);
      p = q;
    }
    if (!mapped(p)) {
      const z = size(p),
        next = p + z,
        s = size(next);
      if (z > n && (z - n >= MIN || next === rd(TOP) || !used(next, s))) {
        headSize(p, n);
        head(p + n, z - n + 1);
        tidy(release(p + n, z - n, next, s));
      }
    }
    return p + 16;
  }
  return {
    malloc,
    free,
    realloc,
    aligned,
    /* calloc does not look in the tcache */
    calloc: (n) => {
      if (tooMuch(n)) return 0;
      init();
      begin();
      return take(n);
    },
    usable: (mem) => (mapped(mem - 16) ? size(mem - 16) - 16 : size(mem - 16) - 8),
    get tcache() {
      return tcache;
    },
    /* Walks the whole heap and the free lists, for the Chunks view. heapBase..heapEnd is the sbrk area; maps are the mmapped chunks.
       Each chunk: [addr, prev_size field, size field, where]. where: 0 in use, or "tcache 3", "fastbin", "unsorted", "small 5", "large 97", "top", "mmap".
       Returns {chunks, lists} where lists is for the panel of free lists. Reads only; never throws. */
    view(heapBase, heapEnd, mapChunks) {
      const where = new Map(),
        lists = [],
        safe = (f, d) => {
          try {
            return f();
          } catch {
            return d;
          }
        },
        chain = (name, head, next, max, label) => {
          const items = [];
          let p = head,
            seen = new Set();
          for (let k = 0; k < max && p && !seen.has(p); k++) {
            seen.add(p);
            const c = p - 16;
            items.push(c);
            if (!where.has(c)) where.set(c, label(k));
            p = safe(() => next(p), 0);
          }
          return items;
        };
      if (!rd(TOP)) return { chunks: [], lists: [] };
      /* tcache: 64 singly-linked lists, pointers mixed with their address */
      if (tcache) {
        const T = [];
        for (let i = 0; i < 64; i++) {
          const c = safe(() => count(i), 0);
          if (!c) continue;
          const got = chain(
            "t",
            safe(() => rd(entry(i)), 0),
            (p) => M.reveal(p),
            8,
            () => `tcache ${i}`,
          );
          T.push([i, 16 * i + 32, c, got.length]);
        }
        if (T.length) lists.push(["tcache", T]);
      }
      /* fastbins: 10 singly-linked lists, pointers mixed with their address */
      const F = [];
      for (let i = 0; i < 10; i++) {
        const got = chain(
          "f",
          safe(() => rd(FAST + 8 * i), 0),
          (p) => M.reveal(p),
          40,
          () => "fastbin",
        );
        if (got.length) F.push([(i + 1) * 16 + 16, got.length]);
      }
      if (F.length) lists.push(["fastbins", F]);
      /* the 127 doubly-linked bins; bin 1 is the unsorted list */
      const U = chain(
        "u",
        safe(() => fd(UNSORTED), UNSORTED),
        (p) => fd(p - 16 + 16),
        200,
        () => "unsorted",
      ).filter((c) => c !== UNSORTED - 16);
      if (U.length) lists.push(["unsorted", U.map((c) => [c, safe(() => usize(c), 0)])]);
      const bins = [];
      for (let i = 2; i < 128; i++) {
        const b = bin(i);
        let got = [],
          p = safe(() => fd(b), b),
          seen = new Set();
        for (let k = 0; k < 200 && p !== b && !seen.has(p); k++) {
          seen.add(p);
          got.push(p);
          if (!where.has(p)) where.set(p, small(i * 16) ? `small ${i}` : `large ${i}`);
          p = safe(() => fd(p), b);
        }
        if (got.length) bins.push([i, i < 64 ? i * 16 : 0, got.map((c) => [c, safe(() => usize(c), 0)])]);
      }
      if (bins.length) lists.push(["bins", bins]);
      const top = rd(TOP);
      where.set(top, "top");
      /* now walk straight through memory */
      const chunks = [];
      let p = heapBase,
        guard = 0;
      while (p >= heapBase && p < heapEnd && p <= top && guard++ < 20000) {
        const n = safe(() => raw(p) & -8, 0);
        if (n < 32) break;
        chunks.push([p, safe(() => rd(p), 0), safe(() => raw(p), 0), p === top ? "top" : where.get(p) || 0]);
        if (p === top) break;
        p += n;
      }
      for (const m of mapChunks) chunks.push([m - 16, 0, safe(() => raw(m - 16), 0), "mmap"]);
      return { chunks, lists, tcache, arena: TOP - 8 };
    },
  };
}
function f80put(d, o, x) {
  const b = new DataView(new ArrayBuffer(8));
  b.setFloat64(0, x);
  const h = b.getUint32(0),
    sg = h >>> 31,
    e = (h >>> 20) & 2047;
  let m = b.getBigUint64(0) & 0xfffffffffffffn,
    E;
  if (e === 2047) {
    E = 32767;
    m = (1n << 63n) | (m << 11n);
  } else if (!e && !m) E = 0;
  else if (!e) {
    let k = -1022;
    while (!(m >> 52n)) {
      m <<= 1n;
      k--;
    }
    E = k + 16383;
    m <<= 11n;
  } else {
    E = e - 1023 + 16383;
    m = (m | (1n << 52n)) << 11n;
  }
  d.setBigUint64(o, m, true);
  d.setUint16(o + 8, (sg << 15) | E, true);
}
function f80get(d, o) {
  const m = d.getBigUint64(o, true),
    w = d.getUint16(o + 8, true),
    E = w & 32767,
    s = w >> 15 ? -1 : 1;
  if (!E && !m) return s * 0;
  if (E === 32767) return (m << 1n) & 0xffffffffffffffffn ? NaN : s * Infinity;
  return s * Number(m) * 2 ** (E - 16383 - 63);
}

/* open: more input may still come, so reading past the end of it stops the run instead of reporting the end.
   now: the time of day the program sees, so that running it again with more input gives the same run. */
function runC(source, stdin, maxSteps, fast, secs = 20, { open = false, now = Date.now(), args: argvIn = [] } = {}) {
  const deadline = Date.now() + secs * 1000;
  let count = 0,
    starved = false;
  const srcLines = source.split("\n");
  const warns = [], // {at: [line, column], s: the text}
    /* in the order of the lines: the preprocessor and the parser each go through the whole program */
    told = () =>
      warns
        .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1])
        .map((w) => w.s)
        .join("");
  const show = (kind, m, t) => {
    const l = t?.l || 1,
      c = (t?.c || 0) + 1;
    return `main.c:${l}:${c}: ${kind}: ${m}\n${String(l).padStart(5)} | ${srcLines[l - 1] ?? ""}\n      | ${(srcLines[l - 1] ?? "").slice(0, c - 1).replace(/[^\t]/g, " ")}^\n`;
  };
  const said = new Set();
  const warn = (m, t) => {
    const k = `${t?.l} ${t?.c} ${m}`; // some initializers are read twice
    if (warns.length > 150 || said.has(k)) return;
    said.add(k);
    warns.push({ at: [t?.l || 1, t?.c || 0], s: show("warning", m, t) });
  };
  let prog;
  try {
    prog = build();
  } catch (e) {
    if (e instanceof CErr) return { compile: told() + show("error", e.message, e.tok), line: e.tok?.l || null };
    if (e instanceof Fault)
      return { compile: told() + show("error", e.message + " This constant has no value", e.tok), line: null };
    if (e instanceof RangeError) return { compile: "The program is nested too deeply to parse.", line: null };
    throw e;
  }
  return prog();

  function build() {
    const { toks, included, needs } = preprocess(source, warn);
    /* ----- machine state ----- */
    const RO = new Seg(0x555555556000, 1 << 16, "ro", true),
      DATA = new Seg(0x555555580000, 1 << 16, "data"),
      HEAP = new Seg(0x555560000000, 1 << 16, "heap"),
      MAP = new Seg(0x7ffff7000000, 4096, "map"),
      STK = new Seg(0x7ffffffff000 - (8 << 20), 8 << 20, "stack"),
      LIBC = new Seg(0x7ffff7e03000, 8192, "libc"); // malloc keeps the heads of its lists here
    HEAP.e = HEAP.b; // there is no heap until malloc asks for one
    LIBC.k.fill(1);
    LIBC.sh.fill(1);
    const segs = [STK, HEAP, DATA, RO, MAP, LIBC],
      hex = (n) => "0x" + n.toString(16);
    const BIGP = 2 ** 53,
      np = (v) => (v < 9007199254740992n ? Number(v) : v),
      padd = (p, d) => {
        if (typeof p === "number") {
          const r = p + d;
          if (r >= 0 && r < BIGP) return r;
        }
        return np(BigInt.asUintN(64, BigInt(p) + BigInt(d)));
      };
    let clk = 0,
      FP = 0,
      SP = 0,
      cur = null,
      frames = [],
      gotoT = null,
      roTop = 0,
      dataTop = 0;
    function at(p, n, w) {
      if (typeof p !== "number")
        throw new Fault("SIGSEGV", `This line ${w ? "wrote" : "read"} memory it does not own, at ${hex(p)}.`);
      for (const s of segs)
        if (p >= s.b && p + n <= s.e) {
          const o = p - s.b;
          if (n <= 16 ? s.k[o] !== 1 || s.k[o + n - 1] !== 1 : odd(s, o, n) >= 0) if (!quiet) trespass(s, o, n, w);
          if (w && s.ro)
            throw new Fault(
              "SIGSEGV",
              `This line wrote to read-only memory at ${hex(p)}. String literals cannot be changed.`,
            );
          return s;
        }
      throw new Fault(
        "SIGSEGV",
        p < 4096
          ? `This line ${w ? "wrote" : "read"} ${p ? `address ${hex(p)}, which is next to NULL. A pointer here is NULL or not a real address.` : "through a NULL pointer."}`
          : `This line ${w ? "wrote" : "read"} memory it does not own, at ${hex(p)}.`,
      );
    }
    /* ----- memory errors that real C lets pass: recorded as notes, the program keeps going ----- */
    let quiet = 0,
      pending = [],
      noRet = null;
    const noted = new Set(),
      odd = (s, o, n) => {
        for (let k = o; k < o + n; k++) if (s.k[k] !== 1) return k;
        return -1;
      };
    const note = (m, id) => {
      const k = (cur ? cur.fn.n + cur.l : "") + (id || m);
      if (!cur || quiet || noted.has(k) || noted.size > 300) return;
      noted.add(k);
      pending.push(m);
    };
    const nb = (n) => (n === 1 ? "1 byte" : `${n} bytes`);
    /* What lives at address p: {nm: "team[2].name[4]", an: "team[2].name", lo, hi} for the innermost array or variable. */
    function locate(p) {
      if (typeof p !== "number") return null;
      const hit = (n, b, t) => {
        let S = t.s;
        if (S === undefined || !(p >= b && p < b + Math.max(1, S))) return null;
        let nm = n,
          an = n,
          lo = b,
          hi = b + S,
          any = b === p ? hi : 0,
          up = 0;
        for (;;) {
          const o = p - b;
          if (t.k === "arr" && t.t.s) {
            an = nm;
            lo = b;
            hi = b + t.s;
            up ||= hi;
            any = Math.max(any, up);
            const i = Math.floor(o / t.t.s);
            nm += `[${i}]`;
            b += i * t.t.s;
            t = t.t;
          } else if (isAgg(t) && t.f) {
            const f = t.f.find((f) => !f.b && f.o / 8 <= o && o < f.o / 8 + f.t.s);
            if (!f) break;
            if (f.n) nm += "." + f.n;
            b += f.o / 8;
            t = f.t;
            up = 0;
          } else break;
          if (b === p) any = Math.max(any, b + t.s);
        }
        return { nm, an, lo, hi, any: Math.max(any, hi) };
      };
      for (let i = frames.length - 1; i >= Math.max(0, frames.length - 12); i--) {
        const f = frames[i];
        for (const x of f.v) {
          cur0 = f;
          const h = x.vla
            ? f.vla.has(x) && hit(x.n, f.vla.get(x), fix(x.t))
            : hit(x.n, x.st != null ? x.st : f.fp - x.off, x.t);
          if (h)
            return i === frames.length - 1 ? h : { ...h, nm: `${h.nm} in ${f.fn.n}()`, an: `${h.an} in ${f.fn.n}()` };
        }
      }
      for (const x of globals) {
        const h = hit(x.n, x.st, x.t);
        if (h) return h;
      }
      return null;
    }
    /* Marks the variables of a block as gone when it ends (state 5) and as there again when it starts (state 1). Only those that a pointer
       can reach: arrays, structs and what & was used on. */
    const alive = (list, k) => {
      for (const s of list)
        if (s.addr || !isScalar(s.t)) if (!s.vla) STK.k.fill(k, FP - s.off - STK.b, FP - s.off - STK.b + s.t.s);
    };
    function trespass(s, o, n, w) {
      const q = odd(s, o, n),
        k = s.k[q],
        p = s.b + o,
        verb = w ? "wrote" : "read";
      if (q < 0) return;
      if (s === MAP) {
        if (k === 4)
          throw new Fault(
            "SIGSEGV",
            `This line ${verb} memory that ${blocks.some((b) => b.pages && b.st && p >= b.p && p < b.p + b.n) ? "free already gave back to the system. A large block has pages of its own, which are gone after free" : "munmap already gave back"}.`,
          );
        const b = blocks.find((b) => b.pages && !b.st && p >= b.p - 16 && p < b.p + b.n + 4096);
        return note(
          b
            ? `This line ${verb} ${nb(n)} ${p < b.p ? "before the start" : "past the end"} of a ${b.n}-byte heap block.`
            : `This line ${verb} outside the memory that mmap returned.`,
          "map" + k,
        );
      }
      if (s === HEAP) {
        if (k === 4) return note(`This line ${verb} heap memory that was already freed (use after free).`, "uaf");
        for (const b of blocks)
          if (b.st === 0 && p < b.p + b.sz + 16 && p + n > b.p - 16) {
            const d = p - (b.p + b.n);
            return note(
              p < b.p
                ? `This line ${verb} ${nb(n)} before the start of a ${b.n}-byte heap block.`
                : d >= 0
                  ? `This line ${verb} ${nb(n)} past the end of a ${b.n}-byte heap block${d ? `, ${nb(d)} after it` : ""}.`
                  : `This line ${verb} ${nb(n)} that run past the end of a ${b.n}-byte heap block.`,
              "heap" + w,
            );
          }
        return note(`This line ${verb} heap memory that malloc never handed out.`, "wild" + w);
      }
      if (s === STK) {
        if (k === 5) {
          const a = s.b + q,
            of = frames.flatMap((f) =>
              (f.fn.def.inner || []).filter((x) => a >= f.fp - x.off && a < f.fp - x.off + x.t.s),
            );
          return note(
            `This line ${verb} ${of.length === 1 ? `${of[0].n}, but the block { } that ${of[0].n} belongs to has ended` : "a variable of a block { } that has ended"}. The compiler may use its memory for something else.`,
            "gone",
          );
        }
        if (k === 2) {
          const f = frames.find((f) => s.b + q >= f.fp && s.b + q < f.fp + 16),
            at = f ? s.b + q - f.fp : 0;
          return note(
            `This line ${verb} past the local variables of ${f ? f.fn.n + "()" : "a function"}, into its saved ${at < 8 ? "frame pointer" : "return address"}.`,
            "ret" + at + w,
          );
        }
        return note(
          `This line ${verb} stack memory that belongs to no live variable. A pointer to a local variable stops being valid when its function returns.`,
          "dead",
        );
      }
      note(`This line ${verb} past the end of the global variables.`, "glob" + w);
    }
    const unset = (p, s, o) => {
      if (quiet) return;
      const h = locate(p);
      note(
        `This line read ${h ? h.nm : s === HEAP ? "heap memory" : "memory"} before anything was stored there. Its value is leftover garbage.`,
        "un" + (h ? h.nm : ""),
      );
    };
    /* Library calls that fill a buffer: compare against the array the pointer is in. */
    const room = (p, n, text) => {
      const h = n > 0 && locate(p),
        hi = h && (text ? h.hi : h.any);
      if (h && p + n > hi) note(`This line wrote ${nb(n)} into ${h.an}, which has room for ${hi - p}.`, "room");
    };
    /* fgets(s, 50, stdin) with room for 5: fine for a short line, so it is easy to miss. n: what the call may store, got: what it did store. */
    const allow = (what, p, n, got, text) => {
      if (typeof p !== "number" || !(n > 0)) return;
      const h = locate(p),
        b = !h && blocks.find((b) => b.st === 0 && p >= b.p && p < b.p + b.n),
        has = h ? (text ? h.hi : h.any) - p : b ? b.p + b.n - p : Infinity;
      if (n > has && got <= has)
        note(
          `${what} may store up to ${nb(n)} here, but ${h ? h.an : "the heap block"} has room for ${has}. It fits this time, and a longer input overflows it.`,
          "allow",
        );
    };
    /* Which array or variable a pointer variable points into: address of the pointer variable -> {v: the value it had then, lo, hi, n: the
       name, t: the type}. Known only for a pointer that was set from an array, from &x or from a pointer for which it is known. */
    const aims = new Map(),
      aim = (p) => {
        const r = aims.get(p);
        if (!r) return null;
        const s = p >= STK.b ? STK : p >= HEAP.b && p < HEAP.e ? HEAP : p >= DATA.b && p < DATA.e ? DATA : null;
        if (!s) return null;
        const o = p - s.b;
        return s.d.getUint32(o, true) + s.d.getUint32(o + 4, true) * 4294967296 === r.v ? r : null; // else something else wrote to it
      },
      /* the pointer variable at p was given the value v. r: where that value came from */
      took = (p, v, r) => {
        if (r) aims.set(p, { v, lo: r.lo, hi: r.hi, n: r.n, t: r.t });
        else if (aims.size) aims.delete(p);
      },
      moved = (p, old, v) => {
        const r = aims.get(p);
        if (r) r.v === old ? (r.v = v) : aims.delete(p);
      },
      /* kind: "[" for p[i], "*" for *p, or the name of a member */
      strayed = (r, p, z, kind, by) => {
        if (quiet) return;
        const list = r.t.k === "arr" && r.t.t.s,
          d = (p - r.v) / z,
          what = !by
            ? "This address"
            : kind === "["
              ? `${by}[${Number.isInteger(d) ? d : "…"}]`
              : kind === "*p++"
                ? `*${by}`
                : kind !== "*"
                  ? `${by}->${kind}`
                  : d && Number.isInteger(d)
                    ? `*(${by} ${d < 0 ? "-" : "+"} ${Math.abs(d)})`
                    : `*${by}`,
          k = r.lo >= STK.b ? frames.findIndex((f) => f.fp > r.lo) : -1,
          far = k >= 0 && frames.findLastIndex((f) => f.fp > r.lo) !== frames.length - 1,
          of = far ? frames.findLast((f) => f.fp > r.lo).fn.n : "",
          name = far ? `the ${list ? "array" : "variable"} ${r.n} of ${of}()` : r.n,
          n = list ? alen(r.t) : 0,
          past = p >= r.hi ? p - r.hi : r.lo - p;
        note(
          `${what} is outside ${name}, which ${by || "the pointer"} points into. ${far ? "It" : r.n} ` +
            (!list
              ? `is ${nb(r.hi - r.lo)} long, and this is ${p < r.lo ? `${nb(past)} before it` : past > 0 ? `${nb(past)} after its end` : "right after its end"}.`
              : r.t.t.k === "arr"
                ? `has ${n} rows of ${alen(r.t.t)}.`
                : `has ${n} element${n === 1 ? "" : "s"}, so the last valid index is ${n - 1}.`),
          "aim" + r.n + by,
        );
      };
    const outside = (nm, i, n) =>
      note(
        `${nm ? `${nm}[${i}]` : `Index ${i}`} is outside the array. ${nm ? "It" : "The array"} has ${n} element${n === 1 ? "" : "s"}, so the last valid index is ${n - 1}.`,
        "oob" + nm,
      );
    const touch = (s, o, n) => {
      const c = ++clk;
      s.sh.fill(1, o, o + n);
      for (let k = o >> 8; k <= (o + n - 1) >> 8; k++) s.v[k] = c;
    };
    const popTo = (sp) => {
        if (SP < sp) {
          STK.k.fill(0, SP - STK.b, sp - STK.b);
          SP = sp;
        }
      },
      pushBy = (n) => {
        const sp = Math.floor((SP - n) / 16) * 16;
        if (sp < STK.b + 4096) return false;
        STK.k.fill(1, sp - STK.b, SP - STK.b);
        SP = sp;
        return true;
      };
    const dirty = (s, o, n) => {
      const c = ++clk;
      for (let k = o >> 8; k <= (o + n - 1) >> 8; k++) s.v[k] = c;
    };
    const undef = (p, n) => {
      if (n > 0) {
        const s = at(p, n, 1),
          o = p - s.b;
        s.sh.fill(0, o, o + n);
        dirty(s, o, n);
      }
    };
    /* What the line that is running reads, as [address, bytes, address, bytes, ...], for the page to light up. Two texts that are compared
       byte by byte grow side by side, so the last two places are tried. */
    let seenR = [];
    const saw = (p, n) => {
      const L = seenR.length;
      for (let k = L - 2; k >= 0 && k >= L - 4; k -= 2)
        if (seenR[k] + seenR[k + 1] === p) return void (seenR[k + 1] += n);
      if (L < 400) seenR.push(p, n);
    };
    const LD = {},
      SV = {};
    const def = (k, n, g, st) => {
      LD[k] = (p) => {
        const s = at(p, n, 0),
          o = p - s.b;
        if (!s.sh[o] || !s.sh[o + n - 1]) unset(p, s, o);
        if (!quiet && !fast) saw(p, n);
        return g(s.d, o);
      };
      SV[k] = (p, v) => {
        const s = at(p, n, 1),
          o = p - s.b;
        st(s.d, o, v);
        if (n <= 256 - (o & 255)) {
          const c = ++clk;
          s.v[o >> 8] = c;
          const h = s.sh;
          for (let i = o; i < o + n; i++) h[i] = 1;
        } else touch(s, o, n);
      };
    };
    def(
      "i1",
      1,
      (d, o) => d.getInt8(o),
      (d, o, v) => d.setInt8(o, v),
    );
    def(
      "u1",
      1,
      (d, o) => d.getUint8(o),
      (d, o, v) => d.setUint8(o, v),
    );
    def(
      "i2",
      2,
      (d, o) => d.getInt16(o, true),
      (d, o, v) => d.setInt16(o, v, true),
    );
    def(
      "u2",
      2,
      (d, o) => d.getUint16(o, true),
      (d, o, v) => d.setUint16(o, v, true),
    );
    def(
      "i4",
      4,
      (d, o) => d.getInt32(o, true),
      (d, o, v) => d.setInt32(o, v, true),
    );
    def(
      "u4",
      4,
      (d, o) => d.getUint32(o, true),
      (d, o, v) => d.setUint32(o, v, true),
    );
    def(
      "i8",
      8,
      (d, o) => d.getBigInt64(o, true),
      (d, o, v) => d.setBigInt64(o, v, true),
    );
    def(
      "u8",
      8,
      (d, o) => d.getBigUint64(o, true),
      (d, o, v) => d.setBigUint64(o, v, true),
    );
    def(
      "f4",
      4,
      (d, o) => d.getFloat32(o, true),
      (d, o, v) => d.setFloat32(o, v, true),
    );
    def(
      "f8",
      8,
      (d, o) => d.getFloat64(o, true),
      (d, o, v) => d.setFloat64(o, v, true),
    );
    def("f16", 16, f80get, f80put);
    def(
      "p",
      8,
      (d, o) => {
        const h = d.getUint32(o + 4, true);
        return h < 2097152 ? d.getUint32(o, true) + h * 4294967296 : d.getBigUint64(o, true);
      },
      (d, o, v) => {
        if (typeof v !== "number") return d.setBigUint64(o, v, true);
        d.setUint32(o, v % 4294967296, true);
        d.setUint32(o + 4, Math.floor(v / 4294967296), true);
      },
    );
    const key = (t) => (t.k === "ptr" ? "p" : isFlt(t) ? "f" + t.s : (t.u ? "u" : "i") + t.s);
    const getBytes = (p, n) => {
      if (!n) return { d: new Uint8Array(0), s: new Uint8Array(0) };
      const s = at(p, n, 0),
        o = p - s.b;
      if (!quiet && !fast) saw(p, n);
      return { d: s.u.slice(o, o + n), s: s.sh.slice(o, o + n) };
    };
    const putBytes = (p, b) => {
      const n = b.d.length;
      if (!n) return;
      const s = at(p, n, 1),
        o = p - s.b;
      s.u.set(b.d, o);
      s.sh.set(b.s, o);
      dirty(s, o, n);
    };
    const load = (t) => {
      if (isAgg(t)) return (p) => getBytes(p, t.s);
      if (t.k === "void") return () => 0;
      return LD[key(t)];
    };
    const save = (t) => (isAgg(t) ? putBytes : SV[key(t)]);
    const zero = (p, n) => {
      if (n) {
        const s = at(p, n, 1),
          o = p - s.b;
        s.u.fill(0, o, o + n);
        touch(s, o, n);
      }
    };
    const cstr = (p) => {
      const r = [];
      for (;;) {
        const s = at(p, 1, 0),
          o = p - s.b,
          e = s.u.indexOf(0, o);
        if (e >= 0) {
          if (e > o) {
            if (odd(s, o, e - o + 1) >= 0) trespass(s, o, e - o + 1, 0);
          }
          if (!quiet && !fast) saw(p, e - o + 1);
          for (let k = o; k <= e; k++)
            if (!s.sh[k]) {
              unset(s.b + k, s, k);
              break;
            }
          return s.u.slice(o, e);
        }
        p = s.e;
        r;
      }
    };
    const wstr = (p, b) => {
      room(p, b.length + 1, true);
      putBytes(p, { d: Uint8Array.from([...b, 0]), s: new Uint8Array(b.length + 1).fill(1) });
    };
    const grow = (s, n) => {
      if (n > s.n) s.alloc((Math.max(n, Math.min(s.n * 2, s.n + (32 << 20))) + 255) & ~255);
    };
    const align = (n, a) => Math.ceil(n / a) * a;
    const dataAlloc = (n, a) => {
      dataTop = align(dataTop, Math.max(a, n >= 32 ? 16 : 1));
      const p = DATA.b + dataTop;
      dataTop += Math.max(1, n);
      if (dataTop > 200 << 20) throw new CErr("global data is too large");
      grow(DATA, dataTop);
      if (n) {
        DATA.sh.fill(1, p - DATA.b, p - DATA.b + n);
        DATA.k.fill(1, p - DATA.b, p - DATA.b + n);
      }
      return p;
    };
    const strs = new Map();
    const strAlloc = (b) => {
      const k = b.join();
      let p = strs.get(k);
      if (p == null) {
        p = RO.b + roTop;
        roTop += b.length + 1;
        grow(RO, roTop);
        RO.u.set(b, p - RO.b);
        RO.sh.fill(1, 0, roTop);
        RO.k.fill(1, 0, roTop);
        strs.set(k, p);
      }
      return p;
    };

    /* ----- heap. ptmalloc does what glibc does with the memory; here is what Stepframe itself has to know about the blocks ----- */
    const blocks = [],
      liveBlk = new Map(), // address -> block
      freed = new Set(), // freed blocks whose memory has not been used again
      library = new Map(); // blocks that the C library made for itself: address -> what for
    let heapTop = 0;
    const seg8 = (p, w) =>
        p >= HEAP.b && p + 8 <= HEAP.e ? HEAP : p >= LIBC.b && p + 8 <= LIBC.e ? LIBC : at(p, 8, w),
      hi32 = (p) => Math.floor(p / 17592186044416), // bits 12 and up, in two halves
      lo32 = (p) => Math.floor(p / 4096) >>> 0,
      put64 = (p, lo, hi) => {
        const s = seg8(p, 1),
          o = p - s.b;
        s.d.setUint32(o, lo, true);
        s.d.setUint32(o + 4, hi, true);
        touch(s, o, 8);
      },
      MEM = {
        arena: LIBC.b + 0xac0,
        rd(p) {
          const s = seg8(p, 0),
            o = p - s.b;
          return s.d.getInt32(o + 4, true) * 4294967296 + s.d.getUint32(o, true);
        },
        lo(p) {
          const s = seg8(p, 0);
          return s.d.getUint32(p - s.b, true);
        },
        wr: (p, x) => put64(p, x >>> 0, Math.floor(x / 4294967296) >>> 0),
        wr2: (p, x) => SV.u2(p, x & 65535),
        wr4: (p, x) => SV.u4(p, x),
        key: (p, k) => put64(p, k[0], k[1]),
        keyed(p, k) {
          const s = seg8(p, 0),
            o = p - s.b;
          return s.d.getUint32(o, true) === k[0] && s.d.getUint32(o + 4, true) === k[1];
        },
        xor(to, from, pos) {
          const s = seg8(from, 0),
            o = from - s.b;
          put64(to, (s.d.getUint32(o, true) ^ lo32(pos)) >>> 0, (s.d.getUint32(o + 4, true) ^ hi32(pos)) >>> 0);
        },
        reveal(p) {
          const s = seg8(p, 0),
            o = p - s.b;
          return ((s.d.getUint32(o + 4, true) ^ hi32(p)) | 0) * 4294967296 + ((s.d.getUint32(o, true) ^ lo32(p)) >>> 0);
        },
        copy: (d, s, n) => putBytes(d, getBytes(s, n)),
        clear: (p, n) => zero(p, n),
        sbrk(n) {
          const old = HEAP.b + heapTop;
          if (!n) return old;
          if (heapTop + n > 256 << 20 || heapTop + n < 0) return 0;
          heapTop += n;
          grow(HEAP, heapTop);
          HEAP.e = HEAP.b + heapTop;
          if (n < 0) {
            /* these pages went back to the system */
            HEAP.k.fill(0, heapTop, heapTop - n);
            for (const b of freed) if (b.p + b.n > HEAP.e && b.p < old) forget(b);
          }
          return old;
        },
        mmap: (n) => (n > 128 << 20 ? 0 : pages(n)),
        munmap(p) {
          const o = p - MAP.b,
            n = maps.get(p);
          if (!n) return;
          maps.delete(p);
          MAP.k.fill(4, o, o + n);
        },
        die(text) {
          const f = new Fault("SIGABRT", text);
          f.heap = true;
          throw f;
        },
      },
      maps = new Map();
    let mapTop = 0;
    /* n bytes from the system, with a free page behind them */
    const pages = (n) => {
      const o = mapTop;
      mapTop += n + 4096;
      grow(MAP, mapTop);
      MAP.u.fill(0, o, o + n);
      MAP.sh.fill(1, o, o + n);
      maps.set(MAP.b + o, n);
      return MAP.b + o;
    };
    const forget = (b) => {
      b.st = 2;
      freed.delete(b);
    };
    const PT = ptmalloc(MEM);
    /* p: the pointer that the program gave to free or realloc */
    const heapDo = (f, p) => {
      quiet++;
      try {
        return f();
      } catch (e) {
        if (!(e instanceof Fault)) throw e;
        if (!e.heap) {
          e.sig = "SIGSEGV";
          e.message =
            p && !blockAt(p)
              ? `${hex(p)} was given to free() or realloc(), but malloc never returned it.`
              : "malloc followed a pointer in its own lists that leads nowhere. Something wrote over a free block, or over the header of a block.";
          throw e;
        }
        const b = p && blockAt(p),
          old = p && blocks.findLast((b) => b.p === p && b.st);
        e.message +=
          ". " +
          (!p
            ? "Something wrote over a free block, or over the header of a block."
            : liveBlk.has(p)
              ? "Something wrote over the header of this block, or of the one after it."
              : old
                ? "This pointer was already freed."
                : b
                  ? `This pointer is ${nb(p - b.p)} past the start of a block. free needs the pointer that malloc returned.`
                  : "This pointer did not come from malloc.");
        throw e;
      } finally {
        quiet--;
      }
    };
    const blockAt = (p) => blocks.findLast((b) => b.st === 0 && p >= b.p && p < b.p + Math.max(1, b.n));
    /* The program now owns n bytes at p. The first `kept` of them have a value already. */
    function own(p, n, kept = 0) {
      const s = p >= HEAP.b && p < HEAP.e ? HEAP : p >= MAP.b && p < MAP.e ? MAP : null;
      if (!s) {
        const h = locate(p);
        note(
          `malloc returned ${hex(p)}, which is ${h ? h.nm : "not heap memory"}. The list of free blocks holds this address, so something wrote over a free block.`,
          "astray",
        );
        return p;
      }
      const o = p - s.b,
        end = Math.min(o + n, s.n);
      for (const b of freed) if (b.p < p + Math.max(n, 1) && p < b.p + Math.max(b.n, 1)) forget(b);
      const twice = s.k.subarray(o, end).includes(1) && blocks.find((b) => !b.st && b.p < p + n && p < b.p + b.n);
      if (twice) {
        note(
          `malloc returned ${hex(p)}, and a block of ${nb(twice.n)} at ${hex(twice.p)} still uses that memory. The two now share it.`,
          "twice",
        );
        if (twice.p === p) twice.st = 2;
      } else s.sh.fill(0, Math.min(o + kept, end), end);
      let sz = 0;
      quiet++;
      try {
        sz = PT.usable(p) + 8;
      } finally {
        quiet--;
      }
      if (!(sz >= n && o + sz - 8 <= s.n)) sz = n + 8;
      s.k.fill(0, end, o + sz - 8);
      s.k.fill(1, o, end);
      dirty(s, o, Math.max(1, sz - 8));
      const b = { id: blocks.length, p, n, st: 0, sz };
      if (s === MAP) b.pages = true;
      blocks.push(b);
      liveBlk.set(p, b);
      return p;
    }
    const nomem = () => {
        SV.i4(errnoP, 12);
        return 0;
      },
      malloc = (n) => {
        const p = heapDo(() => PT.malloc(n));
        return p ? own(p, n) : nomem();
      },
      calloc = (n) => {
        const p = heapDo(() => PT.calloc(n));
        if (!p) return nomem();
        own(p, n);
        quiet++;
        zero(p, n);
        quiet--;
        return p;
      },
      aligned8 = (a, n) => {
        const p = heapDo(() => PT.aligned(a, n));
        return p ? own(p, n) : nomem();
      };
    function bury(b) {
      const s = b.pages ? MAP : HEAP,
        o = b.p - s.b;
      liveBlk.delete(b.p);
      b.st = 1;
      freed.add(b);
      if (b.p < s.e) s.k.fill(4, o, Math.min(o + b.n, s.n));
      if (b.p + b.n > s.e) forget(b);
    }
    function free(p) {
      if (!p) return;
      const b = liveBlk.get(p),
        again = !b && blocks.findLast((b) => b.p === p && b.st);
      heapDo(() => PT.free(p), p);
      if (b) return bury(b);
      note(
        again
          ? "This block was already freed, and free did not notice. It is now in the list of free blocks twice, so malloc will return the same address two times."
          : `free accepted ${hex(p)}, which malloc never returned, because what stands in front of it looks like the size of a block. malloc will return this address.`,
        "again",
      );
    }
    function realloc(p, n) {
      if (!p) return malloc(n);
      if (!n) {
        free(p);
        return 0;
      }
      const b = liveBlk.get(p),
        q = heapDo(() => PT.realloc(p, n), p);
      if (!q) return nomem();
      if (!b) return own(q, n, n);
      const had = b.n;
      if (q !== p) {
        bury(b);
        return own(q, n, Math.min(n, had));
      }
      /* the same block, longer or shorter */
      const s = b.pages ? MAP : HEAP,
        o = p - s.b;
      for (const f of freed) if (f.p < p + n && p < f.p + Math.max(f.n, 1)) forget(f);
      b.n = n;
      quiet++;
      b.sz = PT.usable(p) + 8;
      quiet--;
      s.k.fill(0, o + n, o + b.sz - 8);
      s.k.fill(1, o, o + n);
      if (n > had) s.sh.fill(0, o + had, o + n);
      dirty(s, o, b.sz - 8);
      return p;
    }

    /* ----- output, input ----- */
    let out = new Uint8Array(4096),
      outN = 0;
    const input = enc.encode(stdin),
      echo = []; // [step, output so far, line of input] for each line of input, when the program first read from it
    let heardTo = 0,
      heardLines = 0;
    const heard = (p) => {
      while (heardTo < p) {
        echo.push([steps.length, outN, heardLines++]);
        const n = input.indexOf(10, heardTo);
        heardTo = n < 0 ? Infinity : n + 1;
      }
    };
    const write = (b) => {
      if (outN + b.length > out.length) {
        const o = new Uint8Array((outN + b.length) * 2);
        o.set(out);
        out = o;
      }
      out.set(b, outN);
      outN += b.length;
      if (outN > 8 << 20) throw new Limit("Stopped: the program printed more than 8 MB.");
    };

    /* ----- trace recording ----- */
    const steps = [],
      types = [],
      tids = new Map(),
      chunks = [],
      cids = new Map(),
      lists = [],
      globals = [];
    let traceCost = 0,
      ready = false;
    function tid(t) {
      const nm = tname(t),
        k = nm + "|" + t.s + "|" + (t.id ?? "");
      if (tids.has(k)) return tids.get(k);
      const i = types.length,
        d = { n: nm, s: t.s || 0, k: t.k };
      types.push(d);
      tids.set(k, i);
      if (t.k === "int") {
        d.u = t.u;
        if (t.ch) d.k = "char";
      } else if (t.k === "enum") {
        d.u = t.u;
        d.e = t.e;
      } else if (t.k === "ptr") d.t = tid(t.t);
      else if (t.k === "arr") {
        d.t = tid(t.t);
        d.c = alen(t) || 0;
      } else if (isAgg(t)) d.f = (t.f || []).map((f) => [f.n || "", f.o, f.b || 0, tid(f.t)]);
      return i;
    }
    /* Returns the id of the recorded bytes at p. `box` remembers the last snapshot of this region. */
    function mem(p, size, box) {
      size = Math.min(size, 16 << 20);
      if (size <= 0) return -1;
      let S = box.S;
      if (S && (S.p !== p || S.n !== size)) S = null;
      const s = segs.find((s) => p >= s.b && p + size <= s.e);
      if (!s) return -1;
      const o0 = p - s.b,
        c0 = S ? S.clk : -1;
      let any = !S;
      if (S)
        for (let g = o0 >> 8; g <= (o0 + size - 1) >> 8; g++)
          if (s.v[g] > c0) {
            any = true;
            break;
          }
      if (!any) return S.id;
      const nch = Math.ceil(size / 256),
        top = S ? lists[S.id].slice() : [];
      let changed = !S;
      for (let i = 0; i < nch; i++) {
        const o = o0 + i * 256,
          n = Math.min(256, size - i * 256);
        if (S && s.v[o >> 8] <= c0 && s.v[(o + n - 1) >> 8] <= c0) continue;
        const key =
          String.fromCharCode.apply(null, s.u.subarray(o, o + n)) +
          String.fromCharCode.apply(null, s.sh.subarray(o, o + n));
        let id = cids.get(key);
        if (id == null) {
          id = chunks.length;
          cids.set(key, id);
          const u = new Uint8Array(2 * n);
          u.set(s.u.subarray(o, o + n));
          u.set(s.sh.subarray(o, o + n), n);
          chunks.push(u);
          traceCost += 1700;
        }
        const a = i >> 6;
        if (!top[a]) top[a] = new Int32Array(Math.min(64, nch - a * 64)).fill(-1);
        if (top[a][i & 63] === id) continue;
        if (S && top[a] === lists[S.id][a]) {
          top[a] = top[a].slice();
          traceCost += 300;
        }
        top[a][i & 63] = id;
        changed = true;
      }
      if (changed) {
        lists.push(top);
        traceCost += 40 + top.length * 8;
      }
      box.S = { p, n: size, clk, id: changed ? lists.length - 1 : S.id };
      return box.S.id;
    }
    const fix = (t) => {
      if (t.k === "arr" && t.s === undefined) return arr(fix(t.t), t.vn ? (cur0.vn.get(t.vn) ?? 0) : alen(t));
      return t;
    };
    let cur0 = null,
      heapClk = -1;
    /* the chunk walk and free lists for the Chunks view, deduped against the last one */
    /* The chunk walk, deduped cheaply: a chunk that has not changed keeps the exact array from last time, so equal views share memory and the
       whole view is reused by reference when nothing moved. No JSON here: this runs on every step that touches the heap. */
    const heapSnap = () => {
      let v;
      quiet++;
      try {
        v = PT.view(
          HEAP.b,
          HEAP.b + heapTop,
          [...liveBlk.values()].filter((b) => b.pages).map((b) => b.p),
        );
      } catch {
        v = null;
      } finally {
        quiet--;
      }
      if (!v || !v.chunks.length) return null;
      if (v.chunks.length > 4000) v.chunks.length = 4000;
      const old = lastHV,
        oc = old ? old.chunks : EMPTY;
      let same = old && oc.length === v.chunks.length;
      for (let i = 0; i < v.chunks.length; i++) {
        const a = v.chunks[i],
          b = oc[i];
        if (b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]) v.chunks[i] = b;
        else same = false;
      }
      const lj = JSON.stringify(v.lists);
      if (old && old.lj === lj) v.lists = old.lists;
      else v.lj = lj;
      if (same && v.lists === old.lists) return old;
      if (old && !("lj" in v)) v.lj = lj;
      traceCost += 60 + v.chunks.length * 6;
      return v;
    };
    const EMPTY = [];
    let lastH = EMPTY,
      lastG = EMPTY,
      lastHV = null;
    const keep = (box, t) => {
      const o = box.t;
      if (o && o.length === t.length && o.every((x, i) => x === t[i])) return o;
      traceCost += 24 + t.length * 9;
      return (box.t = t);
    };
    const share = (old, now) =>
      old && old.length === now.length && now.every((x, i) => x === old[i])
        ? old
        : ((traceCost += 16 + now.length * 8), now);
    function record(line, e = "") {
      const fr = [],
        n = frames.length;
      frames.forEach((f, i) => {
        if (n > 40 && i >= 5 && i < n - 25) {
          if (i === 5) fr.push({ gap: n - 30 });
          return;
        }
        cur0 = f;
        const v = [],
          M = (f.box ??= new Map());
        for (const x of f.v) {
          let p,
            t = x.t;
          if (x.vla) {
            const w = f.vla.get(x);
            if (!w) continue;
            p = w;
            t = fix(t);
          } else p = x.st != null ? x.st : f.fp - x.off;
          let B = M.get(x);
          if (!B) M.set(x, (B = {}));
          v.push(
            keep(B, [
              x.n,
              p,
              t.s === undefined || x.vla ? tid(t) : (x.tid ??= tid(t)),
              mem(p, t.s || 0, B),
              1,
              x.kind,
              x.l,
            ]),
          );
        }
        const V = share(f.lastV, v),
          L = f.lastF,
          sv = mem(f.fp, 16, (f.sbox ??= {}));
        f.lastV = V;
        if (L && L.v === V && L.l === f.l && L.r === f.r && L.s === sv) return fr.push(L);
        traceCost += 90;
        f.s0 ??= sv; // the saved frame pointer and return address as they were when the function was called
        fr.push((f.lastF = { n: f.fn.n, l: f.l, v: V, r: f.r, fp: f.fp, s: sv, o: f.s0, c: (f.no ??= ++calls) }));
      });
      const h = [];
      for (const b of blocks) if (b.st < 2) h.push(keep((b.box ??= {}), [b.id, b.p, b.n, b.st, mem(b.p, b.n, b.box)]));
      lastH = share(lastH, h.length > 3000 ? h.slice(-3000) : h);
      lastG = share(
        lastG,
        globals.map((x) =>
          keep((x.box ??= {}), [x.n, x.st, (x.tid ??= tid(x.t)), mem(x.st, x.t.s, x.box), 1, "", x.l]),
        ),
      );
      const st = { l: line, f: fr, g: lastG, h: lastH, o: outN, e };
      if (heapTop) {
        let v = heapClk === clk ? lastHV : (lastHV = heapSnap());
        heapClk = clk;
        if (v) st.hv = v;
      }
      if (pending.length) {
        st.n = pending;
        pending = [];
      }
      if (seenR.length) {
        st.r = seenR;
        traceCost += seenR.length * 8;
        seenR = [];
      }
      if (asked) st.q = asked;
      asked = null;
      lastX = share(lastX, pins());
      if (lastX.length) st.x = lastX;
      steps.push(st);
      traceCost += 60 + fr.length * 8;
    }
    function step(line) {
      cur.l = line;
      if (fast) {
        if (++count > maxSteps) throw new Limit("steps");
        if (!steps.length) record(line);
        return;
      }
      record(line);
      if (steps.length >= maxSteps) throw new Limit(`Stopped after ${maxSteps.toLocaleString("en-US")} steps.`);
      if (!(steps.length & 255) && Date.now() > deadline) throw new Limit(`Stopped after ${secs} seconds.`);
      if (traceCost > 6e8)
        throw new Limit(`Stopped after ${steps.length} steps: the recording is too large for the browser.`);
    }

    /* ----- conversions and operators ----- */
    const b2n = (v) => (typeof v === "bigint" ? Number(v) : v);
    function conv(f, t, tok) {
      if (t.k === "void") return () => 0;
      if (isAgg(t) || isAgg(f)) {
        if (!same(f, t)) throw new CErr(`incompatible types: expected '${tname(t)}' but got '${tname(f)}'`, tok);
        return null;
      }
      if (f.k === "void") throw new CErr("void value not ignored as it ought to be", tok);
      if (t.k === "bool") return (v) => (v ? 1 : 0);
      if (t.k === "ptr") {
        if (f.k === "ptr" || f.k === "arr") return null;
        if (isFlt(f)) throw new CErr(`cannot convert '${tname(f)}' to a pointer`, tok);
        return (v) => (typeof v === "bigint" ? np(BigInt.asUintN(64, v)) : v < 0 ? BigInt.asUintN(64, BigInt(v)) : v);
      }
      if (isFlt(t)) {
        if (f.k === "ptr") throw new CErr(`cannot convert a pointer to '${tname(t)}'`, tok);
        if (t.s === 4) return (v) => Math.fround(b2n(v));
        return wide(f) ? b2n : null;
      }
      if (isFlt(f)) {
        if (t.s === 8)
          return t.u
            ? (v) => (isFinite(v) ? BigInt.asUintN(64, BigInt(Math.trunc(v))) : 1n << 63n)
            : (v) => (isFinite(v) && Math.abs(v) < 9223372036854775808 ? BigInt(Math.trunc(v)) : -(1n << 63n));
        if (t.s === 4 && !t.u)
          return (v) => {
            v = Math.trunc(v);
            return v >= -2147483648 && v <= 2147483647 ? v : -2147483648;
          };
        const w = wrap(t);
        if (t.s < 4)
          return (v) => {
            v = Math.trunc(v);
            return v >= -2147483648 && v <= 2147483647 ? w(v) : 0;
          };
        return (v) =>
          w(isFinite(v) && Math.abs(v) < 9223372036854775808 ? Number(BigInt.asIntN(32, BigInt(Math.trunc(v)))) : 0);
      }
      if (t.s === 8) {
        if (wide(f)) return f.u === t.u ? null : t.u ? (v) => BigInt.asUintN(64, v) : (v) => BigInt.asIntN(64, v);
        return t.u
          ? (v) => (v < 0 ? BigInt.asUintN(64, BigInt(v)) : BigInt(v))
          : f.k === "ptr"
            ? (v) => BigInt.asIntN(64, BigInt(v))
            : (v) => BigInt(v);
      }
      if (f.k === "ptr" || f.k === "arr")
        return (v) => wrap(t)(typeof v === "bigint" ? Number(v & 0xffffffffn) : v % 4294967296);
      if (wide(f)) {
        const w = wrap(t);
        return (v) => w(Number(BigInt.asIntN(32, v)));
      }
      if ((f.s < t.s && !(t.u && !f.u)) || (f.s === t.s && !f.u === !t.u)) return null;
      return wrap(t);
    }
    const wrap = (t) =>
      t.s === 4
        ? t.u
          ? (v) => v >>> 0
          : (v) => v | 0
        : t.s === 2
          ? t.u
            ? (v) => v & 65535
            : (v) => (v << 16) >> 16
          : t.u
            ? (v) => v & 255
            : (v) => (v << 24) >> 24;
    const promote = (t) => (isInt(t) && t.s < 4 ? T.int : t.k === "enum" ? (t.u ? T.uint : T.int) : t);
    function usual(a, b) {
      if (isFlt(a) || isFlt(b)) return !isFlt(a) ? b : !isFlt(b) ? a : a.s >= b.s ? a : b;
      a = promote(a);
      b = promote(b);
      if (a.s !== b.s) return a.s > b.s ? a : b;
      return a.u ? a : b.u ? b : a;
    }
    /* signed overflow: undefined in C, though it usually wraps around */
    const tooBig = (type, v, r) => {
      if (!cur && i < toks.length - 1)
        return warn(
          `this does not fit in ${type === "int" ? "an int" : "a long"}. The result is ${r} here, and undefined in C`,
          toks[i - 1],
        );
      note(
        `The result, ${typeof v === "number" && Math.abs(v) > 2 ** 53 ? v.toExponential(3) : v}, does not fit in ${type === "int" ? "an int" : "a long"}. It became ${r} here, but in C the result is undefined.`,
        "big",
      );
    };
    /* a shift by as many bits as the value has, by more, or by a negative number: what an x86 processor does */
    const far = (y, bits) => {
      const n = BigInt(y) & BigInt(bits - 1);
      if (y >= 0 && y < bits) return n;
      note(
        `A ${bits}-bit value was shifted by ${y}, which C does not define. This processor only looks at the low ${bits === 64 ? 6 : 5} bits of the count, so it shifted by ${n}.`,
        "shift",
      );
      return n;
    };
    const fpe = () => {
      throw new Fault("SIGFPE", "Division by zero.");
    };
    const CMP = {
      "==": (a, b) => (a === b ? 1 : 0),
      "!=": (a, b) => (a !== b ? 1 : 0),
      "<": (a, b) => (a < b ? 1 : 0),
      ">": (a, b) => (a > b ? 1 : 0),
      "<=": (a, b) => (a <= b ? 1 : 0),
      ">=": (a, b) => (a >= b ? 1 : 0),
    };
    const chain = (f, A, B) =>
      A && B ? (a, b) => f(A(a), B(b)) : A ? (a, b) => f(A(a), b) : B ? (a, b) => f(a, B(b)) : f;
    function op(o, a, b, tok) {
      const bad = () => {
        throw new CErr(`invalid operands to binary ${o} (have '${tname(a)}' and '${tname(b)}')`, tok);
      };
      if (a.k === "ptr" || b.k === "ptr") {
        if (CMP[o]) {
          if (isFlt(a) || isFlt(b) || isAgg(a) || isAgg(b)) bad();
          return [T.int, chain(CMP[o], conv(a, a.k === "ptr" ? a : b, tok), conv(b, a.k === "ptr" ? a : b, tok))];
        }
        const el = (a.k === "ptr" ? a : b).t,
          z = el.k === "void" || el.k === "func" ? () => 1 : szf(el, tok);
        if (o === "-" && a.k === "ptr" && b.k === "ptr")
          return [
            T.long,
            (x, y) =>
              typeof x === "number" && typeof y === "number"
                ? BigInt(Math.trunc((x - y) / z()))
                : BigInt.asIntN(64, BigInt(x) - BigInt(y)) / BigInt(z()),
          ];
        if (o === "+" && b.k === "ptr") {
          if (!isInt(a)) bad();
          return [b, (x, y) => padd(y, b2n(x) * z())];
        }
        if ((o === "+" || o === "-") && isInt(b)) {
          const s = b.u && b.s === 8 ? (v) => Number(BigInt.asIntN(64, v)) : b2n;
          return [a, o === "+" ? (x, y) => padd(x, s(y) * z()) : (x, y) => padd(x, -s(y) * z())];
        }
        bad();
      }
      if (!isNum(a) || !isNum(b)) bad();
      if (o === "<<" || o === ">>") {
        if (!isInt(a) || !isInt(b)) bad();
        const t = promote(a),
          A = conv(a, t);
        let f;
        if (t.s === 8) {
          const n = (y) => (y >= 0 && y < 64 ? BigInt(y) : far(y, 64));
          f =
            o === "<<"
              ? t.u
                ? (x, y) => BigInt.asUintN(64, x << n(y))
                : (x, y) => BigInt.asIntN(64, x << n(y))
              : (x, y) => x >> n(y);
        } else {
          const n = (y) => (typeof y === "number" && y >= 0 && y < 32 ? y : Number(far(y, 32)));
          f =
            o === "<<"
              ? t.u
                ? (x, y) => (x << n(y)) >>> 0
                : (x, y) => x << n(y)
              : t.u
                ? (x, y) => x >>> n(y)
                : (x, y) => x >> n(y);
        }
        return [t, chain(f, A, null)];
      }
      const t = usual(a, b),
        A = conv(a, t),
        B = conv(b, t);
      if (CMP[o]) return [T.int, chain(CMP[o], A, B)];
      let f;
      if (isFlt(t)) {
        f = { "+": (x, y) => x + y, "-": (x, y) => x - y, "*": (x, y) => x * y, "/": (x, y) => x / y }[o];
        if (!f) bad();
        if (t.s === 4) {
          const g = f;
          f = (x, y) => Math.fround(g(x, y));
        }
      } else if (t.s === 8) {
        const w = t.u
            ? (v) => BigInt.asUintN(64, v)
            : (v) => {
                const r = BigInt.asIntN(64, v);
                if (r !== v) tooBig("long", v, r);
                return r;
              },
          lo = -(1n << 63n);
        f = {
          "+": (x, y) => w(x + y),
          "-": (x, y) => w(x - y),
          "*": (x, y) => w(x * y),
          "/": (x, y) => (y ? (x === lo && y === -1n ? fpe() : x / y) : fpe()),
          "%": (x, y) => (y ? x % y : fpe()),
          "&": (x, y) => x & y,
          "|": (x, y) => x | y,
          "^": (x, y) => x ^ y,
        }[o];
      } else if (t.u)
        f = {
          "+": (x, y) => (x + y) >>> 0,
          "-": (x, y) => (x - y) >>> 0,
          "*": (x, y) => Math.imul(x, y) >>> 0,
          "/": (x, y) => (y ? (x / y) >>> 0 : fpe()),
          "%": (x, y) => (y ? x % y : fpe()),
          "&": (x, y) => (x & y) >>> 0,
          "|": (x, y) => (x | y) >>> 0,
          "^": (x, y) => (x ^ y) >>> 0,
        }[o];
      else
        f = {
          "+": (x, y) => {
            const r = x + y,
              w = r | 0;
            if (w !== r) tooBig("int", r, w);
            return w;
          },
          "-": (x, y) => {
            const r = x - y,
              w = r | 0;
            if (w !== r) tooBig("int", r, w);
            return w;
          },
          "*": (x, y) => {
            const r = x * y,
              w = Math.imul(x, y);
            if (w !== r) tooBig("int", r, w);
            return w;
          },
          "/": (x, y) => (y ? (x === -2147483648 && y === -1 ? fpe() : (x / y) | 0) : fpe()),
          "%": (x, y) => (y ? (x % y) | 0 : fpe()),
          "&": (x, y) => x & y,
          "|": (x, y) => x | y,
          "^": (x, y) => x ^ y,
        }[o];
      return [t, chain(f, A, B)];
    }
    /* size as a closure, so variable-length arrays work */
    function szf(t, tok) {
      if (t.k === "arr" && t.s === undefined) {
        const e = szf(t.t, tok);
        if (t.vn) return () => (cur.vn.get(t.vn) ?? 0) * e();
        const n = alen(t);
        return () => n * e();
      }
      if (t.k === "void" || t.k === "func") return () => 1;
      if (isAgg(t) && !t.f) throw new CErr(`invalid use of incomplete type '${tname(t)}'`, tok);
      const s = t.s;
      return () => s;
    }

    /* ----- parser ----- */
    const labels = new Map();
    let i = 0;
    const EOFT = { k: "eof", s: "end of file", l: srcLines.length, c: 0 };
    const tk = () => toks[i] || EOFT,
      pk = (n = 1) => toks[i + n] || EOFT,
      is = (s) => {
        const t = tk();
        return t.s === s && (t.k === "p" || t.k === "id");
      };
    const acc = (s) => (is(s) ? toks[i++] : null);
    const need = (s) => {
      if (is(s)) return toks[i++];
      const p = toks[i - 1];
      if ((s === ";" || s === ")") && p)
        throw new CErr(`expected '${s}' before '${tk().s}'`, { l: p.l, c: p.c + p.s.length });
      throw new CErr(`expected '${s}' before '${tk().s}'`, tk());
    };
    let goodbye = () => {}, // runs the program's exit handlers
      signalled = () => false; // gives a crash to the program's own signal handler, if it has one
    const handlers = new Map(); // signal number: address of its handler, or 1 to ignore it
    let calls = 0; // every call gets a number, so one call can be followed through the whole run
    let gone = ""; // set when the program was replaced by another one
    const scopes = [new Map()],
      tags = [new Map()];
    let fn = null,
      ids = 0;
    const undefs = new Map(),
      funcs = new Map(),
      byAddr = new Map(),
      startup = [];
    const look = (n) => {
      for (let s = scopes.length - 1; s >= 0; s--) {
        const v = scopes[s].get(n);
        if (v) return v;
      }
    };
    const td = (n, t) => scopes[0].set(n, { k: "type", t: alias(t, n) });
    for (const [n, t] of Object.entries({
      size_t: T.ulong,
      ssize_t: T.long,
      ptrdiff_t: T.long,
      wchar_t: T.int,
      int8_t: T.schar,
      int16_t: T.short,
      int32_t: T.int,
      int64_t: T.long,
      uint8_t: T.uchar,
      uint16_t: T.ushort,
      uint32_t: T.uint,
      uint64_t: T.ulong,
      intptr_t: T.long,
      uintptr_t: T.ulong,
      intmax_t: T.long,
      uintmax_t: T.ulong,
      time_t: T.long,
      clock_t: T.long,
      off_t: T.long,
      pid_t: T.int,
      uint: T.uint,
      mode_t: T.uint,
      uid_t: T.uint,
      gid_t: T.uint,
      int_fast8_t: T.schar,
      uint_fast8_t: T.uchar,
      int_fast16_t: T.long,
      uint_fast16_t: T.ulong,
      int_fast64_t: T.long,
      uint_fast64_t: T.ulong,
      int_least8_t: T.schar,
      uint_least8_t: T.uchar,
      int_least16_t: T.short,
      uint_least16_t: T.ushort,
      int_least64_t: T.long,
      uint_least64_t: T.ulong,
      max_align_t: T.ldouble,
      int_fast32_t: T.long,
      uint_fast32_t: T.ulong,
      int_least32_t: T.int,
      uint_least32_t: T.uint,
    }))
      td(n, t);
    if (included.has("stdbool.h")) scopes[0].set("bool", { k: "type", t: alias(T.bool, "bool") });
    const FILE = { k: "struct", id: ids++, n: "FILE", s: 216, al: 8, f: [] };
    scopes[0].set("FILE", { k: "type", t: FILE });
    const VAT = { k: "struct", id: ids++, n: "struct __va_list_tag", s: 24, al: 8, f: [{ n: "id", o: 0, t: T.ulong }] };
    scopes[0].set("va_list", { k: "type", t: alias(arr(VAT, 1), "va_list") });
    scopes[0].set("__builtin_va_list", scopes[0].get("va_list"));
    scopes.push(new Map());
    tags.push(new Map());
    const TW = new Set(
      "void char short int long float double signed unsigned _Bool struct union enum const volatile restrict typedef static extern register auto inline _Noreturn _Alignas _Thread_local typeof __attribute__ _Atomic _Complex".split(
        " ",
      ),
    );
    const KWS = new Set([
      ...TW,
      ..."if else while do for switch case default break continue return goto sizeof _Alignof _Static_assert _Generic asm".split(
        " ",
      ),
    ]);
    const isType = (t = tk()) =>
      (t.s === "[" && t === tk() && pk().s === "[") || (t.k === "id" && (TW.has(t.s) || look(t.s)?.k === "type"));
    const attr = (o = {}) => {
      while (is("__attribute__") || (is("[") && pk().s === "[")) {
        if (is("[")) {
          while (!(is("]") && pk().s === "]")) {
            if (tk().k === "eof") need("]");
            i++;
          }
          i += 2;
          continue;
        }
        i++;
        let d = 0;
        do {
          if (is("(")) d++;
          if (is(")")) d--;
          if (tk().k === "eof") need(")");
          if (/^(__)?packed(__)?$/.test(tk().s)) o.packed = true;
          if (/^(__)?noreturn(__)?$/.test(tk().s)) o.never = true;
          if (/^(__)?aligned(__)?$/.test(tk().s)) {
            if (pk().s === "(") {
              i += 2;
              o.al = Math.max(o.al || 1, constInt(tk()));
            } else o.al = 16;
          }
          if (
            /^(__)?(vector_size|mode|scalar_storage_order|alias|cleanup|constructor|destructor|ifunc)(__)?$/.test(
              tk().s,
            )
          )
            throw new CErr(`the attribute '${tk().s}' is not supported in Stepframe`, tk());
          i++;
        } while (d);
      }
      return o;
    };
    const aligned = (t, al) => {
      if (!al || al <= t.al) return t;
      const a = Object.create(t);
      Object.defineProperty(a, "al", { value: al });
      return a;
    };
    const constInt = (tok) => {
      const e = rval(cond());
      if (!e.c || !isInt(e.t)) throw new CErr("expression is not an integer constant", tok);
      return Number(e.v());
    };

    const constBig = (tok) => {
      const e = rval(cond());
      if (!e.c || !isInt(e.t)) throw new CErr("case label is not an integer constant", tok);
      if (e.o === "||" || e.o === "&&")
        hint(`this case is ${e.v()}, the answer of '${e.o}'. Give each value a case of its own: case 1: case 2:`, tok);
      return BigInt(e.v());
    };
    function specs() {
      const r = { st: null, t: null },
        w = {};
      let t = null,
        cst = false,
        seen = false;
      for (;;) {
        const k = tk(),
          s = k.s;
        if (s === "[" && pk().s === "[" && !seen) {
          attr(r);
          continue;
        }
        if (k.k !== "id") break;
        if (/^(typedef|static|extern|register|auto|_Thread_local)$/.test(s)) {
          if (r.st !== "static" && r.st !== "typedef") r.st = s;
          i++;
        } else if (/^(inline|_Noreturn|volatile|restrict|_Atomic)$/.test(s)) {
          if (s === "_Noreturn") r.never = true;
          if (s === "volatile") r.vola = true;
          i++;
        } else if (s === "const") {
          cst = true;
          i++;
        } else if (s === "__attribute__") attr(r);
        else if (s === "_Alignas") {
          i++;
          need("(");
          const a = isType() ? typeName().al : constInt(k);
          r.al = Math.max(r.al || 1, a);
          need(")");
        } else if (s === "_Complex") throw new CErr("complex numbers are not supported in Stepframe", k);
        else if (/^(void|char|short|int|long|float|double|signed|unsigned|_Bool)$/.test(s)) {
          if (t) break;
          w[s] = (w[s] || 0) + 1;
          seen = true;
          i++;
        } else if (s === "struct" || s === "union") {
          t = record0();
          seen = true;
        } else if (s === "enum") {
          t = enum0();
          seen = true;
        } else if (s === "typeof") {
          i++;
          need("(");
          t = isType() ? typeName() : idle(expr).t;
          need(")");
          seen = true;
        } else if (!seen && look(s)?.k === "type") {
          if (scopes[0].get(s) === look(s)) needs(s, k);
          t = look(s).t;
          seen = true;
          i++;
        } else break;
      }
      if (!t) {
        if (!seen) {
          if (r.st || cst) t = T.int;
          else if (!fn && tk().k === "id" && pk().s === "(") {
            warn(`return type of '${tk().s}' defaults to 'int'. Write int before it`, tk());
            t = T.int;
          } else
            throw new CErr(
              tk().k === "id"
                ? `unknown type name '${tk().s}'${HINT[tk().s] ? `. Add #include <${HINT[tk().s]}>` : tk().s === "string" ? ". C has no string type; use char * or char[]" : ""}`
                : `expected a declaration before '${tk().s}'`,
              tk(),
            );
        }
        const u = w.unsigned;
        if (w.signed && u) throw new CErr("both 'signed' and 'unsigned' in declaration specifiers", tk());
        t ??= w.void
          ? T.void
          : w._Bool
            ? T.bool
            : w.char
              ? u
                ? T.uchar
                : w.signed
                  ? T.schar
                  : T.char
              : w.short
                ? u
                  ? T.ushort
                  : T.short
                : w.float
                  ? T.float
                  : w.double
                    ? w.long
                      ? T.ldouble
                      : T.double
                    : w.long > 1
                      ? u
                        ? T.ullong
                        : T.llong
                      : w.long
                        ? u
                          ? T.ulong
                          : T.long
                        : u
                          ? T.uint
                          : T.int;
      }
      r.t = cst ? konst(t) : t;
      return r;
    }
    function record0() {
      const kw = toks[i++],
        kind = kw.s,
        at = attr();
      const tag = tk().k === "id" && !is("{") ? toks[i++].s : null;
      let t = null;
      if (tag) {
        if (is("{")) t = tags.at(-1).get(tag);
        else for (let s = tags.length - 1; s >= 0 && !t; s--) t = tags[s].get(tag);
        if (t && t.k !== kind) throw new CErr(`'${tag}' defined as wrong kind of tag`, kw);
      }
      if (!t) {
        t = { k: kind, id: ids++, n: tag ? kind + " " + tag : kind + " {...}", s: 0, al: 1, f: null };
        if (tag) tags.at(-1).set(tag, t);
      }
      if (!acc("{")) {
        if (!tag) need("{");
        return t;
      }
      if (t.f) throw new CErr(`redefinition of '${kind} ${tag}'`, kw);
      const f = [];
      let bits = 0,
        al = 1,
        max = 0,
        body = i;
      {
        let d = 1,
          j = i;
        while (d && toks[j]) {
          if (toks[j].s === "{") d++;
          if (toks[j].s === "}") d--;
          j++;
        }
        const k = i;
        i = j;
        attr(at);
        i = k;
      }
      const P = at.packed ? 1 : kw.pk || 99;
      const put = (n, ty, b, tok, fa = {}) => {
        if (ty.s === undefined)
          throw new CErr(`field '${n}' has a variable size, which is not supported in Stepframe`, tok);
        if (ty.k === "func" || (isAgg(ty) && !ty.f) || ty.k === "void")
          throw new CErr(`field '${n || ""}' has incomplete type`, tok);
        const a = Math.max(fa.al || 1, fa.packed ? 1 : Math.min(P, ty.al)),
          S = ty.s;
        if (n && f.some((x) => x.n === n)) throw new CErr(`duplicate member '${n}'`, tok);
        if (b != null) {
          if (!isInt(ty)) throw new CErr(`bit-field '${n}' has invalid type`, tok);
          if (b > S * 8) throw new CErr(`width of '${n}' exceeds its type`, tok);
          if (kind === "union") bits = 0;
          if (!b) {
            bits = align(bits, S * 8);
            return;
          }
          if (P === 99 && !fa.packed && Math.floor(bits / (S * 8)) !== Math.floor((bits + b - 1) / (S * 8)))
            bits = align(bits, S * 8);
          if (n) {
            f.push({ n, t: ty, o: bits, b });
            al = Math.max(al, a);
          }
          bits += b;
        } else {
          if (kind === "union") bits = 0;
          bits = align(bits, a * 8);
          f.push({ n, t: ty, o: bits, b: 0 });
          bits += S * 8;
          al = Math.max(al, a);
        }
        max = Math.max(max, bits);
      };
      while (!acc("}")) {
        if (tk().k === "eof") need("}");
        if (is("_Static_assert")) {
          sassert();
          continue;
        }
        const sp = specs();
        if (is(";")) {
          if (isAgg(sp.t)) put("", sp.t, null, tk());
          i++;
          continue;
        }
        do {
          if (is(":")) {
            i++;
            put("", sp.t, constInt(tk()), tk());
            continue;
          }
          const d = declr(sp.t);
          let b = null;
          if (acc(":")) b = constInt(tk());
          put(d.n, d.t, b, d.tok, attr({ al: Math.max(sp.al || 1, d.al || 1), packed: sp.packed || d.packed }));
        } while (acc(","));
        need(";");
      }
      attr();
      if (at.al) al = Math.max(al, at.al);
      t.f = f;
      t.al = al;
      t.s = align(Math.ceil(max / 8), al);
      return t;
    }
    function enum0() {
      const kw = toks[i++],
        tag = tk().k === "id" ? toks[i++].s : null;
      let t = null;
      if (tag) for (let s = tags.length - 1; s >= 0 && !t; s--) t = tags[s].get(tag);
      if (!is("{")) {
        if (!t) {
          t = { k: "enum", s: 4, al: 4, u: 1, n: "enum " + tag, e: {}, id: ids++ };
          tags.at(-1).set(tag, t);
        }
        return t;
      }
      i++;
      const e = {};
      let v = 0,
        neg = false;
      const fwd = tag && tags.at(-1).get(tag);
      if (fwd && !Object.keys(fwd.e).length) {
        t = fwd;
        t.e = e;
      } else t = { k: "enum", s: 4, al: 4, u: 1, n: tag ? "enum " + tag : "enum {...}", e, id: ids++ };
      if (tag) tags.at(-1).set(tag, t);
      while (!acc("}")) {
        const n = toks[i++];
        if (!n || n.k !== "id") throw new CErr("expected identifier in enum", n || EOFT);
        if (acc("=")) v = constInt(n);
        e[v] ??= n.s;
        if (v < 0) neg = true;
        const c = v;
        scopes.at(-1).set(n.s, { k: "const", v: c });
        v++;
        if (!acc(",") && !is("}")) need("}");
      }
      if (neg) t.u = 0;
      return t;
    }
    function declr(base, abs) {
      let t = base;
      while (acc("*")) {
        t = ptr(t);
        while (/^(const|volatile|restrict)$/.test(tk().s)) if (toks[i++].s === "const") t = konst(t);
      }
      const da = attr();
      let n = null,
        tok = tk(),
        inner = -1;
      if (
        is("(") &&
        (pk().s === "*" ||
          pk().s === "__attribute__" ||
          pk().s === "(" ||
          (pk().k === "id" && !isType(pk())) ||
          (abs && pk().s === "["))
      ) {
        inner = i;
        let d = 0;
        do {
          if (is("(")) d++;
          if (is(")")) d--;
          if (tk().k === "eof") need(")");
          i++;
        } while (d);
      } else if (tk().k === "id" && !KWS.has(tk().s)) {
        n = toks[i++].s;
      } else if (!abs) throw new CErr(`expected identifier or '(' before '${tk().s}'`, tk());
      let ps = null;
      t = suffix(t, (p) => (ps ??= p));
      if (inner >= 0) {
        const e = i;
        i = inner + 1;
        const d = declr(t, abs);
        need(")");
        i = e;
        return { ...d, ps: d.ps || (d.t === t ? ps : d.ps) };
      }
      attr(da);
      return { n, t, tok, ps, al: da.al, packed: da.packed };
    }
    function suffix(t, setp) {
      if (is("[")) {
        const tok = toks[i++];
        while (/^(static|const|restrict|volatile)$/.test(tk().s)) i++;
        let n = null,
          vn = null;
        if (is("*") && pk().s === "]") i++;
        else if (!is("]")) {
          const e = rval(asg());
          if (!isInt(e.t)) throw new CErr("size of array has non-integer type", tok);
          if (e.c) {
            n = Number(e.v());
            if (n < 0) throw new CErr("size of array is negative", tok);
            if (n > 2 ** 40) throw new CErr("size of array is too large", tok);
          } else {
            if (!fn && !inParams) throw new CErr("variably modified array at file scope", tok);
            vn = { v: e.v };
          }
        }
        need("]");
        const e = suffix(t, setp);
        if (e.k === "func") throw new CErr("array of functions", tok);
        if (e.k === "void" || (isAgg(e) && !e.f))
          throw new CErr(`array type has incomplete element type '${tname(e)}'`, tok);
        const a = arr(e, n);
        if (vn) {
          a.vn = vn;
        }
        return a;
      }
      if (is("(")) {
        i++;
        const ps = [];
        let va = false,
          old = false;
        scopes.push(new Map());
        tags.push(new Map());
        inParams++;
        if (is(")")) old = true;
        else if (is("void") && pk().s === ")") i++;
        else if (tk().k === "id" && !isType() && /^[,)]$/.test(pk().s)) {
          old = true;
          do {
            const t0 = toks[i++],
              p = { n: t0.s, t: T.int, tok: t0 };
            p.sym = { k: "var", n: p.n, t: T.int, off: 0, kind: "arg", l: t0.l };
            ps.push(p);
            scopes.at(-1).set(p.n, p.sym);
            ps.kr = true;
          } while (acc(","));
        } else
          do {
            if (acc("...")) {
              va = true;
              break;
            }
            const sp = specs(),
              d = declr(sp.t, true);
            let q = d.t;
            const vt = q;
            if (q.k === "arr") q = ptr(q.t);
            else if (q.k === "func") q = ptr(q);
            const p = { n: d.n, t: q, tok: d.tok };
            ps.push(p);
            if (d.n) {
              p.sym = { k: "var", n: d.n, t: q, off: 0, kind: "arg", l: d.tok.l };
              if (vt.k === "arr") p.sym.was = vt;
              scopes.at(-1).set(d.n, p.sym);
            }
          } while (acc(","));
        inParams--;
        const sc = scopes.pop(),
          tg = tags.pop();
        need(")");
        setp({ ps, sc, tg });
        const r = suffix(t, () => {});
        if (r.k === "arr" || r.k === "func") throw new CErr("function returns an array or a function", tk());
        return { k: "func", s: 1, al: 1, r, ps, va: va || old, old };
      }
      return t;
    }
    let inParams = 0;
    const typeName = () => {
      const s = specs();
      return declr(s.t, true).t;
    };
    const vns = (t, o = []) => {
      if (t.k === "arr") {
        vns(t.t, o);
        if (t.vn) o.push(t.vn);
      } else if (t.k === "ptr") vns(t.t, o);
      return o;
    };
    const evalVns = (l) => {
      for (const v of l) {
        const n = Number(v.v());
        if (n < 0 || n > 1e8) throw new Fault("SIGSEGV", `A variable-length array was given the size ${n}.`);
        cur.vn.set(v, n);
      }
    };
    function sassert() {
      const k = toks[i++];
      need("(");
      const e = constInt(k);
      let m = "";
      if (acc(",")) m = toks[i++].s;
      need(")");
      need(";");
      if (!e) throw new CErr("static assertion failed" + (m ? ": " + m : ""), k);
    }

    /* ----- expressions. node: {t, v(), a()?, c: constant, bf} ----- */
    const lvn = (t, a, x = {}) => {
      const n = { t, a, ...x };
      if (t.k === "arr" || t.k === "func") n.v = a;
      else {
        const l = load(t);
        n.v = () => l(a());
      }
      return n;
    };
    const local = (s) => () => FP - s.off;
    function rval(n) {
      if (n.t.k === "arr") return { t: ptr(n.t.t), v: n.a || n.v, c: n.sc, loc: n.root, reg: n.area, nm: n.path };
      if (n.t.k === "func") return { t: ptr(n.t), v: n.v, fnsym: n.fnsym };
      if (n.bf?.pt) {
        const c = conv(n.t, n.bf.pt);
        return { t: n.bf.pt, v: c ? () => c(n.v()) : n.v, lv: true };
      }
      if ((n.a && !n.bf && !n.c) || n.bf)
        return {
          t: n.t,
          v: n.v,
          lv: true,
          nm: n.path || n.nm,
          reg: n.pure && n.t.k === "ptr" && !n.bf ? () => aim((n.ua || n.a)()) : undefined,
        };
      return n;
    }
    function cast(n, t, tok) {
      n = rval(n);
      const f = conv(n.t, t, tok);
      const r = f ? { t, v: () => f(n.v()), c: n.c } : { t, v: n.v, c: n.c };
      if (n.loc) r.loc = n.loc;
      if (n.reg && t.k === "ptr") {
        r.reg = n.reg;
        r.nm = n.nm;
      }
      if (n.mem) r.mem = n.mem;
      if (n.c && !isAgg(t)) {
        const v = r.v();
        r.v = () => v;
      }
      return r;
    }
    function assignable(n, t, tok, what = "assignment") {
      n = rval(n);
      const f = n.t;
      if (t.k === "ptr" && isInt(f) && !(n.c && !n.v()))
        warn(`${what} to '${tname(t)}' from '${tname(f)}' makes pointer from integer without a cast`, tok);
      else if (isInt(t) && t.k !== "bool" && f.k === "ptr")
        warn(`${what} to '${tname(t)}' from '${tname(f)}' makes integer from pointer without a cast`, tok);
      else if (t.k === "ptr" && f.k === "ptr" && t.t.k !== "void" && f.t.k !== "void" && !same(t.t, f.t))
        warn(`${what} to '${tname(t)}' from incompatible pointer type '${tname(f)}'`, tok);
      if (n.c && isInt(t) && isNum(f)) fits(n, t, tok);
      return cast(isFlt(t) ? whole(n, tok) : n, t, tok);
    }
    /* a constant that changes when it is stored in type t */
    const fits = (n, t, tok) => {
      if (t.k === "bool" || t.k === "enum" || n.lit?.[0] === "'" || (isInt(n.t) && n.t.s <= t.s && !n.lit)) return;
      const v = n.v(),
        bits = BigInt(t.s * 8),
        lo = t.u ? 0n : -(1n << (bits - 1n)),
        hi = (1n << (t.u ? bits : bits - 1n)) - 1n,
        x = isFlt(n.t) ? (isFinite(v) ? BigInt(Math.trunc(v)) : null) : BigInt(v),
        cut = isFlt(n.t) && !Number.isInteger(v);
      /* 0xff in a char is meant as eight bits, and so is -1 in an unsigned variable */
      const over =
        x === null || x < -(1n << (bits - 1n)) || x >= 1n << bits || (x > hi && t.s === 4 && /^\d+$/.test(n.lit || ""));
      if (over) hint(`${v} does not fit in ${an(t)} (${lo} to ${hi}), so it becomes ${conv(n.t, t)?.(v) ?? v}`, tok);
      else if (cut) hint(`${v} becomes ${x}: ${an(t)} holds whole numbers only`, tok);
    };
    const an = (t) => {
      const s = tname(t).replace(/\bconst /, "");
      return (/^[aeiou]/.test(s) ? "an " : "a ") + s;
    };
    /* An integer division whose result becomes a floating number: the fraction is already gone. part: its operands, if they are constants. */
    const whole = (n, tok) => {
      if (n.part)
        hint(
          `${n.part[0]} / ${n.part[1]} divides whole numbers, so it gives ${n.part[2]} and the fraction is lost. Write ${n.part[0]}.0 / ${n.part[1]}`,
          tok,
        );
      return n.vd && !n.c ? { ...n, v: n.vd } : n;
    };
    /* advice about code that is legal but rarely what was meant: not for code from the headers */
    const hint = (m, t) => {
      if (!t?.sys && !unread) warn(m, t);
    };
    const fold = (n) => {
      if (n.c) {
        const v = n.v();
        n.v = () => v;
      }
      return n;
    };
    function binary(o, l, r, tok) {
      l = rval(l);
      r = rval(r);
      if (CMP[o] && [l, r].some(literal) && !(l.c && r.c && l.t.k !== r.t.k))
        warn("this compares two addresses, not two texts. Use strcmp(a, b) == 0 to compare the text", tok);
      const [t, f] = op(o, l.t, r.t, tok);
      if (isFlt(l.t) && isInt(r.t)) r = whole(r, tok);
      else if (isFlt(r.t) && isInt(l.t)) l = whole(l, tok);
      const a = l.v,
        b = r.v,
        n = { t, v: () => f(a(), b()), c: l.c && r.c && !(/[/%]/.test(o) && !r.v()) };
      if (t.k === "ptr") {
        n.loc = l.loc || r.loc;
        n.reg = l.reg || r.reg;
        n.nm = l.nm || r.nm;
      }
      if (o === "*" && (l.szof || r.szof)) n.szof = l.szof || r.szof;
      if (n.c) {
        fold(n);
        if (o === "/" && isInt(t)) {
          const x = l.v(),
            y = r.v();
          if (BigInt(x) % BigInt(y)) n.part = [x, y, n.v()];
        } else if (isInt(t) && /^[-+*]$/.test(o)) n.part = l.part || r.part;
        return n;
      }
      if (isInt(t) && isInt(l.t)) {
        if (o === "/")
          n.vd = () => {
            const x = a(),
              y = b(),
              z = f(x, y);
            if (Number(x) % Number(y))
              note(
                `${x} / ${y} divides whole numbers, so it gives ${z} and the fraction is lost. To keep it, make one of them a double, as in (double)a / b.`,
                "div",
              );
            return z;
          };
        else if (/^[-+*]$/.test(o) && (l.vd || r.vd)) {
          const p = l.vd || a,
            q = r.vd || b;
          n.vd = () => f(p(), q());
        } else if (/^[<>]=?$/.test(o) && usual(l.t, r.t).u) {
          /* one side is signed: a negative value there turns into a huge one */
          const u = usual(l.t, r.t),
            side = promote(l.t).u ? (promote(r.t).u ? 0 : 2) : 1,
            below = l.o === "-" && l.t.u ? 1 : r.o === "-" && r.t.u ? 2 : 0; // strlen(s) - 5
          const signed = side && !(side === 1 ? l : r).c;
          if (signed || below)
            n.v = () => {
              const x = a(),
                y = b(),
                z = f(x, y),
                s = side === 1 ? x : y,
                d = below === 1 ? x : y;
              if (below && Number(d) >= 2 ** (u.s * 8 - 1))
                note(
                  `The subtraction here went below zero. Its type is unsigned, which has no negative numbers, so the result is ${d}.`,
                  "below",
                );
              else if (signed && s < 0 && CMP[o](Number(x), Number(y)) !== z)
                note(
                  `${s} is compared with an unsigned number here, so C turns it into ${u.s === 8 ? BigInt.asUintN(64, BigInt(s)) : s >>> 0} first. That is why the answer is ${z ? "yes" : "no"}.`,
                  "sign",
                );
              return z;
            };
        }
      } else if (
        (o === "==" || o === "!=") &&
        isFlt(usual(l.t, r.t)) &&
        (l.c || r.c || (o === "==" && (l.sum || r.sum)))
      ) {
        const f4 = [l.t, r.t].filter((t) => isFlt(t) && t.s === 4).length,
          mix = f4 === 1 && isFlt(l.t) && isFlt(r.t),
          eps = f4 ? 1e-6 : 1e-12;
        n.v = () => {
          const x = Number(a()),
            y = Number(b());
          if (x === y) return o === "==" ? 1 : 0;
          if (Math.abs(x - y) <= eps * Math.max(Math.abs(x), Math.abs(y)))
            note(
              `${digits(x, y)} are almost the same, but not equal, so ${o} says ${o === "==" ? "no" : "yes"}. ${mix ? "A float keeps about 7 digits and a double about 16. Use the same type on both sides, as in 0.1f." : "Most fractions have no exact double. Check that the difference is small instead: fabs(a - b) < 1e-9."}`,
              "feq",
            );
          return o === "==" ? 0 : 1;
        };
      }
      if (isFlt(t)) n.sum = true;
      return n;
    }
    /* two floating numbers with as many digits as it takes to tell them apart */
    const digits = (x, y) => {
      for (let k = 6; k < 17; k++)
        if (x.toPrecision(k) !== y.toPrecision(k)) return `${x.toPrecision(k)} and ${y.toPrecision(k)}`;
      return `${x.toPrecision(17)} and ${y.toPrecision(17)}`;
    };
    /* true for a string literal such as "abc" */
    const literal = (e) => {
      if (!e.c || e.t.k !== "ptr" || e.t.t.s !== 1) return false;
      const p = e.v();
      return p >= RO.b && p < RO.e;
    };
    /* An expression whose value nobody uses. was: how many calls and changes there were before it, to see if it does anything at all. */
    let acts = 0;
    const volatile = /\bvolatile\b/.test(source); // reading something volatile is an effect
    const drop = (e, was, tok, first) => {
      if (e.ctx) e.ctx.used = false;
      if (was === undefined || e.t.k === "void" || unread || (e.a && volatile)) return e;
      const at = e.at || tok;
      if (acts > was) {
        if (e.star && !e.at)
          hint(
            `this reads what the pointer points to and throws it away. To change the value itself write (*p)++ with parentheses`,
            tok,
          );
      } else if (e.fnsym || e.bi) hint(`this names a function without calling it. Add parentheses: ${tok.s}()`, tok);
      else
        hint(
          e.o === "=="
            ? "this compares and throws the answer away. To store a value write = instead of =="
            : first
              ? "the comma throws away what stands before it"
              : "this line has no effect: its value is not stored or used anywhere",
          at,
        );
      return e;
    };
    function expr() {
      const from = ops.length;
      let was = acts,
        t0 = tk(),
        e = asg();
      while (is(",")) {
        const at = toks[i++];
        seal(from);
        const l = drop(e, was, at, true);
        was = acts;
        t0 = tk();
        const r = rval(asg());
        e = {
          t: r.t,
          v: () => {
            l.v();
            return r.v();
          },
        };
      }
      return e;
    }
    const lval = (n, tok, what) => {
      if (!n.a || n.t.k === "func") throw new CErr(`lvalue required as ${what}`, tok);
      return n;
    };
    const store = (n) => {
      if (n.bf) return n.bf.set;
      const s = save(n.t);
      return (p, v) => (s(p, v), v);
    };
    const ro = (n, tok) => {
      if (n.t.cst) throw new CErr(`assignment of read-only ${n.nm ? `variable '${n.nm}'` : "location"}`, tok);
      if (n.t.k === "arr") throw new CErr("assignment to expression with array type", tok);
    };
    /* What the expression being read does to plain variables, to find those that are changed and used in no fixed order, as in
       i = i++ + ++i. An entry is {s: the variable, w: it is changed, open: nothing makes that change happen before what comes next}. */
    let ops = [],
      unread = 0;
    const fickle = new Set(),
      loose = (s, tok) => {
        const key = `${tok.l} ${tok.c} ${s.n}`;
        if (unread || fickle.has(key)) return;
        fickle.add(key);
        warn(
          `'${s.n}' is changed and also used in the same expression, and C does not say which comes first. Another compiler can give another result`,
          tok,
        );
      },
      /* entries a to b and those after b belong to operands without an order between them */
      clash = (a, b, tok) => {
        const later = ops.slice(b);
        if (later.length && (later.some((y) => y.w) || ops.some((x, k) => k >= a && k < b && x.w)))
          for (let k = a; k < b; k++)
            for (const y of later) if (y.s === ops[k].s && (y.w || ops[k].w)) return loose(y.s, tok);
      },
      seal = (a) => {
        for (let k = a; k < ops.length; k++) if (ops[k].open) ops[k].open = false;
      },
      /* reads something that is never carried out, such as the operand of sizeof */
      idle = (f) => {
        const n = ops.length;
        unread++;
        const r = f();
        unread--;
        ops.length = n;
        return r;
      };
    function asg() {
      const from = ops.length,
        l = cond(),
        tok = tk();
      if (tok.k !== "p" || !/^(=|[-+*\/%&|^]=|<<=|>>=)$/.test(tok.s)) return l;
      i++;
      acts++;
      if (tok.s === "=" && !tk().sp && tk().k === "p" && tk().l === tok.l && !tok.h) {
        /* x =+ 1 */
        const o = tk().s;
        if (o === "+" || (/^[-*&!]$/.test(o) && tok.sp && pk().sp))
          hint(
            `C has no '=${o}'. This stores ${o}${pk().s} in the variable${/[-+*&]/.test(o) ? `. The other way round, ${o}=, changes the value it has` : ". To compare write !="}`,
            tok,
          );
      }
      lval(l, tok, "left operand of assignment");
      ro(l, tok);
      if (l.who) ops.length = from; // the variable on the left is not read here
      const right = ops.length,
        settle = () => {
          clash(from, right, tok);
          if (!l.who) return;
          if (ops.some((x, k) => k >= right && x.s === l.who && x.w && (x.open || tok.s !== "="))) loose(l.who, tok);
          ops.push({ s: l.who, w: true, open: true });
        };
      const st = store(l),
        a = l.a;
      if (tok.s === "=") {
        if (l.u) l.u.use = null;
        const r0 = asg(),
          { v: r, reg } = assignable(r0, l.t, tok);
        owns(l.t, l.path, r0, tok);
        settle();
        if (l.sym) fn?.ev.push({ def: l.sym });
        return {
          t: l.t,
          asn: true,
          v:
            l.t.k === "ptr"
              ? () => {
                  const x = r(),
                    from = reg && reg(),
                    p = a();
                  took(p, x, from);
                  return st(p, x);
                }
              : () => {
                  const x = r();
                  return st(a(), x);
                },
        };
      }
      const r = rval(asg());
      settle();
      if (l.sym) fn?.ev.push({ def: l.sym });
      const [t, f] = op(tok.s.slice(0, -1), l.t, r.t, tok),
        c = conv(t, l.t, tok),
        g = l.bf ? l.bf.get : load(l.t),
        isPtr = l.t.k === "ptr",
        rv = r.v;
      return {
        t: l.t,
        v: () => {
          const y = rv(),
            p = a();
          const old = g(p);
          let x = f(old, y);
          if (c) x = c(x);
          if (isPtr) moved(p, old, x);
          return st(p, x);
        },
      };
    }
    function cond() {
      const from = ops.length,
        c = binx(0),
        tok = tk();
      if (!acc("?")) return c;
      seal(from);
      const q = rval(c);
      if (!isScalar(q.t)) throw new CErr("used non-scalar where a condition is needed", tok);
      let a = is(":") ? q : rval(expr());
      need(":");
      let b = rval(cond()),
        t;
      if (isNum(a.t) && isNum(b.t)) t = usual(a.t, b.t);
      else if (a.t.k === "void" || b.t.k === "void") t = T.void;
      else if (a.t.k === "ptr" && b.t.k === "ptr")
        t = a.t.t.k === "void" && !(a.c && !a.v()) ? a.t : a.c && !a.v() ? b.t : b.t.t.k === "void" && !b.c ? b.t : a.t;
      else t = a.t.k === "ptr" ? a.t : b.t.k === "ptr" ? b.t : a.t;
      if (t.k !== "void") {
        a = cast(a, t, tok);
        b = cast(b, t, tok);
      }
      const x = a.v,
        y = b.v,
        z = q.v,
        gone = q.c ? (z() ? a : b).gone : a.gone && b.gone;
      return fold({ t, v: () => (z() ? x() : y()), c: q.c && a.c && b.c, gone, may: a.loc || b.loc || a.may || b.may });
    }
    const PR = [
      ["||"],
      ["&&"],
      ["|"],
      ["^"],
      ["&"],
      ["==", "!="],
      ["<", ">", "<=", ">="],
      ["<<", ">>"],
      ["+", "-"],
      ["*", "/", "%"],
    ];
    function binx(p) {
      if (p === PR.length) return unary();
      const from = ops.length;
      let l = binx(p + 1);
      while (tk().k === "p" && PR[p].includes(tk().s)) {
        const tok = toks[i++],
          right = ops.length;
        if (p < 2) seal(from);
        let r = binx(p + 1),
          say;
        if (p >= 2) clash(from, right, tok);
        if (p < 2) {
          const a = probe ? listen(l) : rval(l),
            b = probe ? listen(r) : rval(r);
          if (!isScalar(a.t) || !isScalar(b.t)) throw new CErr(`invalid operands to binary ${tok.s}`, tok);
          const x = a.v,
            y = b.v;
          alone(l, r, tok);
          let both = false; // was the right side needed?
          const yy = probe ? () => ((both = true), y()) : y,
            v = p ? () => (x() && yy() ? 1 : 0) : () => (x() || yy() ? 1 : 0);
          l = { t: T.int, v: probe ? () => ((both = false), v()) : v, c: a.c && b.c };
          if (probe) say = () => `${a.say()} ${tok.s} ${both ? b.say() : "…"}`;
        } else {
          advise(tok.s, l, r, tok);
          if (probe && CMP[tok.s]) {
            const a = (l = listen(rval(l))),
              b = listen(rval(r)),
              v = b.v;
            /* the right side may call this function again, which works out the left side anew */
            r = b.c
              ? b
              : {
                  ...b,
                  v: () => {
                    const x = a.x,
                      y = v();
                    a.x = x;
                    return y;
                  },
                };
            say = () => `${worth(a)} ${tok.s} ${worth(b)}`;
            delete l.say;
            delete r.say;
          }
          l = binary(tok.s, l, r, tok);
        }
        if (say) l.say = say;
        l.o = tok.s;
        l.at = tok;
      }
      return l;
    }
    /* c == 'a' || 'b' */
    const alone = (l, r, tok) => {
      if (!/^[=!]=$/.test(l.o || "") || !r.lit || tok.h || (/^\d/.test(r.lit) && r.v() <= 1)) return;
      hint(
        `${r.lit} is not compared with anything here, so on its own it counts as ${r.v() ? "true" : "false"}. Write the whole comparison again after ${tok.s}`,
        tok,
      );
    };
    /* What gcc -Wall -Wextra says about operators that do not group the way they look, and a few more. l and r are the operands as they
       were written: .o is the operator of one without parentheses around it. */
    const advise = (o, l, r, tok) => {
      if (tok.sys || unread) return;
      if (/^[&|^]$/.test(o) && !CMP[l.o] !== !CMP[r.o]) {
        const c = (CMP[l.o] ? l : r).o;
        return hint(`C does the '${c}' before the '${o}' here. Put parentheses around the part with '${o}'`, tok);
      }
      if (o === "^" && !tok.h) {
        const a = l.lit,
          b = r.lit;
        if (/^\d+$/.test(b || "") && (/^(2|10)$/.test(a || "") || (b === "2" && !l.c && isInt(l.t) && !l.t.u)))
          hint(
            `'^' is XOR in C, not a power${a ? `: ${a}^${b} is ${a ^ b}. Use pow(${a}, ${b})${a === "2" ? `, or 1 << ${b}` : ""}` : ". For a square write x * x"}`,
            tok,
          );
      }
      if ((o === "<<" || o === ">>") && r.c && isInt(l.t) && isInt(r.t)) {
        const n = Number(r.v()),
          bits = promote(l.t).s * 8;
        if (Math.abs(n) < 1e4 && (n < 0 || n >= bits))
          hint(
            `shifting ${an(promote(l.t))} by ${n} is undefined: it has ${bits} bits. A long constant is written 1L`,
            tok,
          );
      }
      if (!CMP[o]) return;
      const bit = (e) =>
        CMP[e.o] || e.t.k === "bool" || e.not || (e.c && isInt(e.t) && (Number(e.v()) === 0 || Number(e.v()) === 1));
      if (l.not && !bit(r) && !l.c)
        return hint(`the '!' only applies to the left side here. Write a != b, or !(a ${o} b)`, tok);
      if (CMP[l.o] && !bit(r))
        return hint(
          `this compares the answer of the first comparison, 0 or 1, with the last value. Write both: a ${l.o} b && b ${o} c`,
          tok,
        );
      if (tok.h || !l.c === !r.c) return;
      const e = l.c ? r : l,
        k = l.c ? l : r,
        t = e.t;
      if (!isInt(t) || !isInt(k.t) || e.bf || t.k === "enum" || (t.s >= 4 && !t.u)) return;
      if (l.c) o = { "<": ">", ">": "<", "<=": ">=", ">=": "<=" }[o] || o;
      const v = Number(k.v()),
        lo = t.k === "bool" || t.u ? 0 : -(2 ** (t.s * 8 - 1)),
        hi = t.k === "bool" ? 1 : 2 ** (t.s * 8 - (t.u ? 0 : 1)) - 1;
      if (t.s >= 4 && v !== 0) return;
      const never = { "<": v <= lo, "<=": v < lo, ">": v >= hi, ">=": v > hi, "==": v < lo || v > hi, "!=": false }[o],
        always = { "<": v > hi, "<=": v >= hi, ">": v < lo, ">=": v <= lo, "!=": v < lo || v > hi, "==": false }[o];
      if (never || always)
        hint(
          t.u && v === 0
            ? `an unsigned value is never negative, so this is always ${always ? "true" : "false"}`
            : `${an(t)} only holds ${lo} to ${hi}, so this is always ${always ? "true" : "false"}${v === -1 && t.s === 1 ? ". A variable that is compared with EOF must be an int" : ""}`,
          tok,
        );
    };
    /* struct node *n = malloc(sizeof(n)); */
    const owns = (t, name, r, tok) => {
      if (!name || !r.mem || t.k !== "ptr" || t.t.s === 8) return;
      const z = r.mem.find((a) => a.szof === name);
      if (z)
        hint(
          `sizeof(${name}) is the size of the pointer, 8 bytes, not of what it points to. Write sizeof(*${name})`,
          tok,
        );
    };
    function incdec(l, o, post, tok) {
      acts++;
      lval(l, tok, o === "+" ? "increment operand" : "decrement operand");
      ro(l, tok);
      if (l.who) ops.push({ s: l.who, w: true, open: true });
      if (l.sym) fn?.ev.push({ def: l.sym });
      const [t, f] = op(o, l.t, T.int, tok),
        c = conv(t, l.t),
        st = store(l),
        g = l.bf ? l.bf.get : load(l.t),
        a = l.a,
        isPtr = l.t.k === "ptr";
      return {
        t: l.t,
        nm: l.path,
        post,
        reg: isPtr && l.pure ? () => aim((l.ua || a)()) : undefined,
        v: () => {
          const p = a(),
            x = g(p);
          let y = f(x, 1);
          if (c) y = c(y);
          if (isPtr) moved(p, x, y);
          y = st(p, y);
          return post ? x : y;
        },
      };
    }
    function unary() {
      const tok = tk(),
        s = tok.s;
      if (tok.k === "p") {
        if (s === "++" || s === "--") {
          i++;
          return incdec(unary(), s[0], false, tok);
        }
        if (s === "&&") {
          i++;
          const n = toks[i++];
          if (!fn || n?.k !== "id") throw new CErr("expected a label name after '&&'", tok);
          const k = fn.labels.get(n.s) || {};
          k.use ??= n;
          fn.labels.set(n.s, k);
          if (!k.addr) {
            k.addr = 0x5555555f0000 + labels.size * 4;
            labels.set(k.addr, k);
          }
          return { t: ptr(T.void), v: () => k.addr, c: true };
        }
        if (s === "&") {
          i++;
          const from = ops.length,
            e = unary();
          if (e.who) ops.length = from; // only its address is used
          if (e.t.k === "func") return rval(e);
          lval(e, tok, "unary '&' operand");
          if (e.sym) e.sym.addr = true;
          if (e.bf) throw new CErr("cannot take address of bit-field", tok);
          return { t: ptr(e.t), v: e.ua || e.a, c: e.sc, loc: e.root, reg: e.area, nm: e.path };
        }
        if (s === "*") {
          i++;
          const was = acts,
            e = rval(unary());
          if (e.t.k !== "ptr") throw new CErr(`invalid type argument of unary '*' (have '${tname(e.t)}')`, tok);
          if (e.t.t.k === "func") return { t: e.t.t, v: e.v, a: e.v, fnsym: e.fnsym };
          if (e.t.t.k === "void") throw new CErr("dereferencing a 'void *' pointer", tok);
          if (isAgg(e.t.t) && !e.t.t.f) throw new CErr(`invalid use of incomplete type '${tname(e.t.t)}'`, tok);
          return lvn(e.t.t, guard(e, 0, e.t.t, e.post ? "*p++" : "*"), {
            star: true,
            ua: e.v,
            area: e.reg,
            pure: acts === was,
          });
        }
        if (s === "-" || s === "+" || s === "~") {
          i++;
          const e = rval(unary());
          if (!isNum(e.t) || (s === "~" && !isInt(e.t))) throw new CErr(`wrong type argument to unary '${s}'`, tok);
          const t = promote(e.t),
            x = cast(e, t, tok);
          if (s === "+") return x;
          if (isFlt(t)) return fold({ t, v: () => -x.v(), c: x.c });
          return s === "~"
            ? binary(
                "^",
                x,
                { t, v: () => (wide(t) ? (t.u ? 0xffffffffffffffffn : -1n) : t.u ? 4294967295 : -1), c: true },
                tok,
              )
            : binary("-", cast({ t: T.int, v: () => 0, c: true }, t), x, tok);
        }
        if (s === "!") {
          i++;
          const e = probe ? listen(unary()) : rval(unary());
          if (!isScalar(e.t)) throw new CErr("wrong type argument to unary '!'", tok);
          return fold({
            say: probe ? () => (/ /.test(e.say()) ? `!(${e.say().replace(/^\((.*)\)$/, "$1")})` : `!${e.say()}`) : null,
            t: T.int,
            v: () => (e.v() ? 0 : 1),
            c: e.c,
            not: !e.not,
          });
        }
        if (s === "(" && isType(pk())) {
          i++;
          const t = typeName();
          need(")");
          if (is("{")) return postfix(compound(t, tok));
          const e = unary();
          if (t.k === "arr" || t.k === "func") throw new CErr("cast specifies array or function type", tok);
          if (isAgg(t) && same(t, e.t)) return { t, v: rval(e).v };
          if (isAgg(t) || (isAgg(rval(e).t) && t.k !== "void"))
            throw new CErr("conversion to or from non-scalar type requested", tok);
          if (t.k === "void") return (drop(e), { t: T.void, v: () => (e.v(), 0) });
          return cast(isFlt(t) && isInt(e.t) ? whole(e, tok) : e, t, tok);
        }
      } else if (s === "sizeof" || s === "_Alignof") {
        i++;
        let t, szof;
        if (is("(") && isType(pk())) {
          i++;
          t = typeName();
          need(")");
          if (is("{")) t = postfix(compound(t, tok)).t;
        } else {
          const from = i,
            e = idle(unary);
          t = e.t;
          if (t.k === "ptr") szof = words(from, i);
          if (e.sym?.was)
            hint(
              `'${e.sym.n}' is a pointer inside this function, not the array, so sizeof gives 8. Pass the number of elements as another argument`,
              tok,
            );
          if (e.bf) throw new CErr("'sizeof' applied to a bit-field", tok);
        }
        if (s === "_Alignof") return { t: T.ulong, v: () => BigInt(t.al), c: true };
        const v = vns(t),
          f = szf(t, tok);
        if (t.s === undefined)
          return {
            t: T.ulong,
            v: () => {
              for (const x of v) if (!cur.vn.has(x)) evalVns([x]);
              return BigInt(f());
            },
          };
        const n = BigInt(f());
        return { t: T.ulong, v: () => n, c: true, szof };
      }
      const from = ops.length,
        was = acts;
      return postfix(primary(), from, was);
    }
    /* The address that the pointer e gives, plus o. If it is known what e points into, the address has to lie in there. */
    const guard = (e, o, t, kind) => {
      const { v, reg, nm } = e;
      if (!reg || e.c) return o ? () => padd(v(), o) : v;
      const z = isScalar(t) ? t.s : 1; // of an array or struct only the start: what is used of it is checked by itself
      return () => {
        const p = o ? padd(v(), o) : v(),
          r = reg();
        if (r && (p < r.lo || p + z > r.hi)) strayed(r, p, t.s, kind, nm);
        return p;
      };
    };
    /* the source from token a to token b, without spaces and outer parentheses */
    const words = (a, b) => {
      while (toks[a]?.s === "(" && toks[b - 1]?.s === ")") {
        a++;
        b--;
      }
      return toks
        .slice(a, b)
        .map((t) => t.s)
        .join("");
    };
    function member(t, n, tok) {
      if (!isAgg(t)) throw new CErr(`request for member '${n}' in something not a structure or union`, tok);
      if (!t.f) throw new CErr(`invalid use of incomplete type '${tname(t)}'`, tok);
      for (const f of t.f) {
        if (f.n === n) return f;
        if (!f.n && isAgg(f.t)) {
          try {
            const g = member(f.t, n, tok);
            return { ...g, o: g.o + f.o };
          } catch (e) {
            if (!(e instanceof CErr)) throw e;
          }
        }
      }
      throw new CErr(`'${tname(t)}' has no member named '${n}'`, tok);
    }
    function access(base, t, n, tok, path) {
      const f = member(t, n, tok),
        ft = t.cst ? konst(f.t) : f.t;
      if (!f.b) {
        const o = f.o / 8;
        return lvn(ft, o ? () => padd(base(), o) : base, {
          path: path ? path + n : "",
          tail: t.k === "union" || f.o === t.f.at(-1).o,
          own: f.t.k === "arr" && f.t.s > 0,
        });
      }
      const U0 = f.t.s,
        o0 = Math.floor(f.o / 8 / U0) * U0,
        odd = f.o + f.b > (o0 + U0) * 8 || o0 + U0 > t.s,
        o = odd ? Math.floor(f.o / 8) : o0,
        U = odd ? (f.o + f.b - o * 8 <= 8 ? 1 : f.o + f.b - o * 8 <= 16 ? 2 : f.o + f.b - o * 8 <= 32 ? 4 : 8) : U0,
        sh = BigInt(f.o - o * 8),
        m = (1n << BigInt(f.b)) - 1n,
        k = "u" + U,
        L = LD[k],
        S = SV[k],
        fin = (v) => {
          const x = f.t.u ? v : BigInt.asIntN(f.b, v);
          return U0 === 8 ? x : Number(x);
        };
      const get = (p) => fin((BigInt(L(p)) >> sh) & m),
        set = (p, v) => {
          const b = BigInt(v) & m;
          quiet++;
          const old = L(p);
          quiet--;
          const x = (BigInt(old) & ~(m << sh) & ((1n << BigInt(8 * U)) - 1n)) | (b << sh);
          S(p, U === 8 ? x : Number(x));
          return fin(b);
        };
      const a = () => base() + o;
      return {
        t: ft,
        a,
        v: () => get(a()),
        bf: { get, set, o, pt: f.b < 32 || (f.b === 32 && !f.t.u) ? T.int : f.b === 32 ? T.uint : null },
      };
    }
    /* an array inside a struct is an object of its own, unless it is the kind at the end that stands for as many as there is memory */
    const field = (e, area, pure) => {
      const { t, a, ua, path } = e;
      e.pure = pure;
      e.area =
        e.own && pure && !(e.tail && alen(t) <= 1)
          ? () => {
              const lo = (ua || a)();
              return { lo, hi: lo + t.s, n: path || "the array", t };
            }
          : area;
      return e;
    };
    /* a[i]: the page shows i at the element it stands for. vars: the variables it takes to work out where that is */
    const indexed = (n, vars, a, s, ok) => {
        if (
          fn.sites.length < 24 &&
          !fn.sites.some((q) => q.n === n && q.vars.length === vars.length && q.vars.every((v) => vars.includes(v)))
        )
          fn.sites.push({ n, vars, a, s, ok });
      },
      /* where every such index points now: [address, bytes, name, ...]. For the running function and the ones that called it. */
      pins = () => {
        const out = [],
          had = new Set(),
          was = [FP, cur];
        quiet++;
        for (let k = frames.length - 1; k >= 0 && had.size < 4; k--) {
          const f = frames[k];
          if (had.has(f.fn)) continue;
          had.add(f.fn);
          if (!f.fn.def.sites) continue;
          FP = f.fp;
          cur = f;
          for (const q of f.fn.def.sites) {
            if (
              !q.vars.every(
                (v) => v.st != null || (f.v.includes(v) && (v.vla || !isScalar(v.t) || STK.sh[FP - v.off - STK.b])),
              )
            )
              continue;
            try {
              const p = q.a();
              if (typeof p === "number" && q.ok(p)) out.push(p, q.s, q.n);
            } catch {
              /* an index that leads nowhere has no place to be shown */
            }
          }
        }
        quiet--;
        [FP, cur] = was;
        return out;
      };
    let lastX = EMPTY;
    function postfix(e, from = ops.length, was = -1) {
      for (;;) {
        const tok = tk();
        if (tok.k !== "p") return e;
        if (acc("[")) {
          const right = ops.length,
            first = i,
            x = expr();
          clash(from, right, tok);
          const calm = fn && !unread && acts === was && !tok.h && !rval(x).c && words(first, i),
            base = calm &&
              calm.length < 15 && [...new Set([...ops.slice(from).map((o) => o.s), ...(e.root ? [e.root] : [])])];
          need("]");
          const n0 = e.t.k === "arr" ? alen(e.t) : null,
            vk = e.t.k === "arr" ? e.t.vn : null;
          let p;
          if (e.t.k === "arr" && (n0 > 0 || vk) && !(e.tail && n0 === 1) && isInt(rval(x).t)) {
            const b = rval(e).v,
              X = rval(x),
              z = szf(e.t.t, tok),
              nm = e.path || "",
              el = e.t.t,
              idx = X.v;
            const q = (chk) => () => {
              const a = b(),
                i = b2n(idx());
              if (chk && (i < 0 || i >= (n0 ?? cur.vn.get(vk)))) outside(nm, i, n0 ?? cur.vn.get(vk));
              return padd(a, i * z());
            };
            e = lvn(el, q(true), {
              root: e.root,
              area: e.area,
              pure: acts === was,
              ua: q(false),
              path: nm && X.c ? `${nm}[${X.v()}]` : nm ? `${nm}[…]` : "",
              sc: e.sc && X.c,
            });
            if (base)
              indexed(calm, base, e.ua, el.s, () => {
                const i = b2n(idx());
                return i >= 0 && i < (n0 ?? cur.vn.get(vk));
              });
            continue;
          }
          p = binary("+", e, x, tok);
          if (p.t.k !== "ptr") throw new CErr("subscripted value is neither array nor pointer", tok);
          if (p.t.t.k === "void") throw new CErr("dereferencing a 'void *' pointer", tok);
          e = lvn(p.t.t, guard(p, 0, p.t.t, "["), {
            sc: p.c,
            ua: p.v,
            area: p.reg,
            pure: acts === was,
          });
          if (base)
            indexed(calm, base, p.v, p.t.t.s, (a) => {
              const r = p.reg && p.reg();
              return !r || (a >= r.lo && a < r.hi);
            });
        } else if (acc(".")) {
          const n = fieldName();
          if (e.t.k === "ptr" && isAgg(e.t.t))
            throw new CErr(`'${tname(e.t)}' is a pointer; did you mean to use '->'?`, tok);
          let b = e.a;
          if (!b) {
            if (!isAgg(e.t)) member(e.t, n.s, n);
            const v = e.v,
              pl = place(e.t);
            b = () => {
              const x = v(),
                p = FP - pl.off;
              putBytes(p, x);
              return p;
            };
          }
          const { sc, root, area } = e;
          e = field(access(b, e.t, n.s, n, e.path ? e.path + "." : ""), area, acts === was);
          e.sc = sc;
          e.root = root;
        } else if (acc("->")) {
          const n = fieldName(),
            p = rval(e);
          if (p.t.k !== "ptr") throw new CErr(`invalid type argument of '->' (have '${tname(p.t)}')`, tok);
          const sc = p.c,
            path = e.path ? e.path + "->" : "";
          if (isAgg(p.t.t) && p.t.t.f && p.reg && !p.c) {
            const m = member(p.t.t, n.s, n),
              o = Math.floor(m.o / 8),
              at = guard(p, o, m.t, n.s),
              raw = access(p.v, p.t.t, n.s, n, path);
            e = field(
              raw.bf ? raw : { ...access(() => at() - o, p.t.t, n.s, n, path), ua: raw.a },
              p.reg,
              acts === was,
            );
          } else e = field(access(p.v, p.t.t, n.s, n, path), p.reg, acts === was);
          e.sc = sc;
        } else if (is("++") || is("--")) {
          i++;
          e = incdec(e, tok.s[0], true, tok);
        } else if (acc("(")) {
          e = call(e, tok);
          seal(from);
        } else return e;
      }
    }
    function fieldName() {
      const n = tk();
      if (n.k !== "id") throw new CErr(`expected a member name before '${n.s}'`, n);
      i++;
      return n;
    }
    /* ----- where the variables of a function go. gcc without optimization puts variables whose address is never taken nearest to the saved
       frame pointer, and arrays, structs and the rest below them in the order of their declarations, inner blocks last. An overflow then
       meets the same variables as in a real program. The places are handed out when the whole function has been read. ----- */
    function place(t, s = { t, tmp: true }) {
      s.vol ||= false;
      if (fn) {
        s.no = fn.count++;
        s.in = fn.ev;
        fn.blk.vars.push(s);
      }
      return s;
    }
    const inner = (f) => {
      const up = fn.blk,
        b = { vars: [], subs: [] };
      up.subs.push(b);
      fn.blk = b;
      const r = f();
      fn.blk = up;
      return r;
    };
    /* runs f and collects what it reads and writes in a list of its own */
    const events = (f) => {
      const up = fn.ev,
        list = (fn.ev = []);
      list.up = up;
      const r = f();
      fn.ev = up;
      return [r, list];
    };
    function layOut() {
      const all = [],
        walk = (b, up = []) => {
          const path = [...up, b];
          for (const s of b.vars) s.path = path;
          all.push(...b.vars);
          for (const c of b.subs) walk(c, path);
        };
      walk(fn.blk);
      const simple = (s) => !s.tmp && !s.addr && !s.vol && isScalar(s.t),
        first = new Map(),
        merged = new Set(),
        inside = (list, s) => {
          for (let l = s.in; l; l = l.up) if (l === list) return true;
          return false;
        },
        has = (list, what, s) => list.some((e) => e[what] === s || (e.parts && e.parts.some((p) => has(p, what, s)))),
        later = (list, k, s) =>
          list.slice(k + 1).some((e) => e.use === s || (e.parts && e.parts.some((p) => has(p, "use", s))));
      /* the order in which gcc meets the first value of each variable: what follows a loop comes before the inside of the loop */
      const visit = (list, again) => {
        const inner = [];
        list.forEach((e, k) => {
          const s = e.def || e.use;
          if (s && !first.has(s)) first.set(s, first.size);
          if (!e.parts) return;
          for (const p of e.parts)
            for (const s of all)
              if (
                simple(s) &&
                !inside(p, s) &&
                has(p, "def", s) &&
                (later(list, k, s) || (e.loop && e.parts.some((p) => has(p, "use", s))) || again?.(s))
              )
                merged.add(s);
          if (e.loop && !e.post) {
            visit(e.parts[0]);
            inner.push(e);
          } else for (const p of e.parts) visit(p, (s) => later(list, k, s) || again?.(s));
        });
        for (const e of inner.reverse())
          for (const p of e.parts.slice(1)) visit(p, (s) => e.parts.some((p) => has(p, "use", s)));
      };
      visit(fn.ev);
      const key = (s) => (merged.has(s) ? s.no - 1e6 : (first.get(s) ?? 1e6 + s.no));
      const plain = all.filter(simple),
        big = all.filter((s) => !simple(s) && s.path.length > 1 && s.t.s >= 32);
      for (const s of plain.filter((s) => first.has(s)).sort((a, b) => key(a) - key(b))) s.off = slot(s.t);
      for (const s of all) if (!simple(s) && !big.includes(s)) s.off = slot(s.t);
      /* large variables of inner blocks come last, and those of blocks that are never active together share their space */
      big.sort((a, b) => b.t.al - a.t.al || b.t.s - a.t.s || a.no - b.no);
      const groups = [];
      for (const s of big) {
        let g = groups.find((g) => g.every((x) => !x.path.includes(s.path.at(-1)) && !s.path.includes(x.path.at(-1))));
        if (!g) groups.push((g = []));
        g.push(s);
      }
      for (const g of groups) {
        const off = slot(g[0].t);
        for (const s of g) s.off = off;
      }
      return plain.filter((s) => !first.has(s)); // never used: a real program has no room for them, so they go out of the way
    }
    function slot(t) {
      if (!fn) return 0;
      const s = Math.max(t.s, 1),
        a = Math.max(t.al, t.k === "arr" && s >= 16 ? 16 : 1);
      fn.top = align(fn.top + s, a);
      fn.size = Math.max(fn.size, fn.top);
      return fn.top;
    }
    function compound(t, tok) {
      const q = initList(t);
      t = q.t;
      if (!fn) {
        const p = dataAlloc(t.s, t.al),
          run = q.run(() => p);
        startup.push(run);
        return lvn(t, () => p, { sc: true });
      }
      const pl = place(t),
        run = q.run(local(pl));
      return lvn(t, () => (run(), FP - pl.off));
    }
    function call(e, tok) {
      const args = [],
        from = ops.length;
      acts++;
      if (!is(")"))
        do {
          const right = ops.length,
            k = i;
          args.push(rval(asg()));
          args.at(-1).txt = [k, i];
          clash(from, right, tok);
        } while (acc(","));
      need(")");
      if (e.bi) return e.bi(args, tok);
      const f = rval(e);
      if (f.t.k !== "ptr" || f.t.t.k !== "func")
        throw new CErr("called object is not a function or function pointer", tok);
      const ft = f.t.t,
        nm = f.fnsym ? `'${f.fnsym.n}'` : "function";
      if (args.length < ft.ps.length) throw new CErr(`too few arguments to ${nm}`, tok);
      if (args.length > ft.ps.length && !ft.va) throw new CErr(`too many arguments to ${nm}`, tok);
      const vs = args.map((a, k) => {
          if (k < ft.ps.length) return assignable(a, ft.ps[k].t, tok, `passing argument ${k + 1} of ${nm}`);
          if (a.t.k === "void") throw new CErr("invalid use of void expression", tok);
          return a.t.k === "float" && a.t.s === 4 ? cast(a, T.double) : isInt(a.t) ? cast(a, promote(a.t)) : a;
        }),
        n = ft.ps.length;
      const ctx = { used: true },
        sym = f.fnsym,
        evs = vs.map((a) => a.v),
        regs = vs.some((a, k) => k < n && a.reg) ? vs.slice(0, n).map((a) => a.reg) : null,
        tv = vs.slice(n).map((a) => a.t);
      /* Recursion passes through v, so v holds as little as possible: what comes before and after the call has its own function. */
      const begin = () => {
        const a = new Array(evs.length);
        for (let k = a.length - 1; k >= 0; k--) a[k] = evs[k]();
        let g = sym;
        if (!g) {
          const p = f.v();
          g = byAddr.get(p);
          if (!g)
            throw new Fault("SIGSEGV", `This line called a function at ${hex(p)}, but there is no function there.`);
        }
        noRet = null;
        const from = regs && regs.map((r) => r && r());
        const x = [];
        for (let k = n; k < a.length; k++) x.push({ t: tv[k - n], v: a[k] });
        a.length = n;
        return g.native ? { v: g.native(a, x) } : enter(g, a, x, from);
      };
      const end = (s, sig) => {
        const v = leave(s, sig);
        if (noRet === s.g.n && ctx.used)
          note(`${s.g.n}() ended without a return statement, so the value used here is garbage.`);
        return v;
      };
      return {
        t: ft.r,
        ctx,
        gone: !!sym?.never,
        v: () => {
          const s = begin();
          return s.g ? end(s, s.g.def.body.r(null)) : s.v;
        },
      };
    }
    function invoke(g, a) {
      if (g.native) return g.native(a, []);
      const s = enter(g, a, []);
      return leave(s, g.def.body.r(null));
    }
    /* Sets up the stack frame of g and returns what leave() needs to take it down again. */
    function enter(g, a, extra, from) {
      const d = g.def,
        sFP = FP,
        sSP = SP,
        up = cur;
      let sp = SP - 8;
      let ret = up?.fn.addr ? up.fn.addr + 5 + (up.l % 34) : 0x7ffff7c2a1ca; // main returns into the C library
      if (!(ret & 255)) ret++;
      if (sp - 32 - d.size - 4096 < STK.b)
        throw new Fault(
          "SIGSEGV",
          d.size > 1 << 20
            ? `Stack overflow: the local variables of ${g.n}() need ${(d.size / 1048576).toFixed(1)} MB, and the whole stack is 8 MB. Make the big array static or global, or get it from malloc.`
            : "Stack overflow: too many nested calls.",
        );
      quiet++;
      SV.p(sp, ret);
      sp -= 8;
      SV.p(sp, FP);
      quiet--;
      FP = sp;
      SP = Math.floor((FP - d.size) / 16) * 16;
      STK.k.fill(1, SP - STK.b, FP - STK.b);
      STK.k.fill(2, FP - STK.b, FP - STK.b + 16);
      if (FP > SP) undef(SP, FP - SP);
      if (a.length < d.args.length)
        for (let k = a.length, given = k; k < d.args.length; k++) {
          const x = extra[k - given];
          if (!x) throw new Fault("SIGSEGV", `${g.n}() was called with too few arguments.`);
          const c = conv(x.t, d.args[k].t);
          a.push(c ? c(x.v) : x.v);
        }
      const f = { fn: g, fp: FP, l: d.l, v: d.args.slice(), vn: new Map(), vla: new Map(), extra, r: undefined, rv: 0 };
      frames.push(f);
      cur = f;
      for (let k = 0; k < d.args.length; k++) {
        const p = FP - d.args[k].off;
        if (d.args[k].t.k === "ptr") took(p, a[k], from && from[k]);
        d.put[k](p, a[k]);
      }
      if (d.vn.length) evalVns(d.vn);
      step(d.l);
      return { g, f, up, sFP, sSP, ret };
    }
    function leave({ g, f, up, sFP, sSP, ret }, sig) {
      const d = g.def;
      if (sig === 4) throw new Fault("SIGABRT", "goto could not find its label.");
      if (sig !== 3) {
        if (g.t.r.k !== "void" && g.n !== "main") {
          f.r = "none";
          noRet = g.n;
        }
        step(d.end);
      }
      quiet++;
      const back = LD.u8(FP + 8);
      quiet--;
      if (back !== BigInt(ret)) {
        const to = [...funcs.values()].find((x) => x.def && BigInt(x.addr) === back);
        const f = new Fault(
          "SIGSEGV",
          to
            ? `${g.n}() overwrote its own return address with the address of ${to.n}(), so ${to.n}() would run next. Stepframe stops here.`
            : `${g.n}() overwrote its own return address with 0x${back.toString(16)}, then tried to return to it.`,
        );
        f.plain = !!to; // this is not a crash yet, so it is not called one
        throw f;
      }
      const v = f.rv;
      STK.k.fill(0, SP - STK.b, FP - STK.b + 16);
      frames.pop();
      cur = up;
      FP = sFP;
      SP = sSP;
      return v;
    }
    function numTok(t) {
      if (t.bad) throw new CErr(`invalid suffix "${t.bad}" on integer constant`, t);
      const s = t.s.replace(/'/g, ""),
        hx = /^0x/i.test(s);
      if (hx ? /[.p]/i.test(s) : /[.eE]/.test(s) || /^\d+[fF]$/.test(s)) {
        const f = (/[fF]$/.test(s) && !hx) || (hx && /p.*f$/i.test(s)),
          L = /[lL]$/.test(s),
          b = s.replace(/[fFlL]$/, (x) => (hx && !/p/i.test(s) ? x : ""));
        let v;
        if (hx) {
          const m = /^0x([\da-f]*)\.?([\da-f]*)p([-+]?\d+)$/i.exec(b);
          if (!m || !(m[1] + m[2])) throw new CErr("invalid hexadecimal floating constant", t);
          v = parseInt(m[1] + m[2] || "0", 16) * 2 ** (+m[3] - 4 * m[2].length);
        } else {
          v = Number(b);
          if (Number.isNaN(v)) throw new CErr(`invalid floating constant '${t.s}'`, t);
        }
        const T0 = f ? T.float : L ? T.ldouble : T.double;
        if (f) v = Math.fround(v);
        return { t: T0, v: () => v, c: true };
      }
      const m = /^(.*?)([uUlL]*)$/.exec(s),
        u = /u/i.test(m[2]),
        L = /l/i.test(m[2]),
        LL = /ll/i.test(m[2]);
      if (/^0\d*[89]/.test(m[1])) throw new CErr("invalid digit in octal constant", t);
      if (!/^(\d+|0x[\da-f]+|0b[01]+)$/i.test(m[1])) throw new CErr(`invalid number '${t.s}'`, t);
      const v = BigInt(/^0\d/.test(m[1]) ? "0o" + m[1].slice(1) : m[1]),
        dec = !/^0/.test(m[1]) || m[1] === "0";
      if (v >> 64n) throw new CErr("integer constant is too large for its type", t);
      const ty =
          !L && !u && v <= 0x7fffffffn
            ? T.int
            : !L && (u || !dec) && v <= 0xffffffffn
              ? T.uint
              : !u && v <= 0x7fffffffffffffffn
                ? LL
                  ? T.llong
                  : T.long
                : LL
                  ? T.ullong
                  : T.ulong,
        x = ty.s === 8 ? v : Number(v);
      if (/^0[0-7]{1,2}$/.test(m[1]) && v > 7n && !octal && !t.h && !/^0(22|27|33|37|77)$/.test(m[1])) {
        octal = true; // once is enough
        hint(`${m[1]} starts with 0, so C reads it as octal: its value is ${v}`, t);
      }
      return { t: ty, v: () => x, c: true, lit: s };
    }
    let octal = false;
    function strTok() {
      const t = tk(),
        b = [];
      while (tk().k === "str") {
        b.push(...unescape(tk().s.slice(1, -1), tk()));
        i++;
      }
      return { b, t };
    }
    function primary() {
      const t = tk();
      if (t.k === "num") {
        i++;
        return numTok(t);
      }
      if (t.k === "chr") {
        i++;
        const b = unescape(t.s.slice(1, -1), t);
        if (!b.length) throw new CErr("empty character constant", t);
        const v = b.length > 1 ? b.reduce((a, c) => (a << 8) | c, 0) : (b[0] << 24) >> 24;
        if (b.length > 1)
          hint(`${t.s} holds ${b.length} characters, and a char has room for one. Text goes in double quotes`, t);
        return { t: T.int, v: () => v, c: true, lit: t.s };
      }
      if (t.k === "str") {
        const { b } = strTok(),
          p = strAlloc(b);
        return { t: arr(T.char, b.length + 1), v: () => p, a: () => p, str: b, sc: true };
      }
      if (acc("(")) {
        if (is("{")) {
          if (!fn) throw new CErr("statement expression outside a function", t);
          const outer = ops,
            at = live,
            b = block();
          ops = outer;
          live = at;
          acts++;
          need(")");
          const e = b.last && rval(b.last);
          return {
            t: e ? e.t : T.void,
            v: () => {
              const g = b.r(null);
              if (g)
                throw new Limit("Stopped: leaving a ({ }) expression with return, break or goto is not supported.");
              return e ? cur.se : 0;
            },
          };
        }
        const e = expr();
        need(")");
        const say = e.say && /^(&&|\|\|)$/.test(e.o) ? () => `(${e.say()})` : e.say;
        return e.asn || e.o || e.not || e.lit || e.star ? { ...e, asn: false, o: null, not: false, lit: null, say } : e;
      }
      if (t.k !== "id" || (KWS.has(t.s) && t.s !== "_Generic"))
        throw new CErr(`expected expression before '${t.s}'`, t);
      i++;
      if (t.s === "_Generic") {
        need("(");
        const c = rval(idle(asg));
        let hit = null,
          dflt = null;
        while (acc(",")) {
          let ty = null;
          if (!acc("default")) ty = typeName();
          need(":");
          const e = asg();
          if (!ty) dflt = e;
          else if (!hit && exactly(ty, c.t, true)) hit = e;
        }
        need(")");
        if (!hit && !dflt) throw new CErr("_Generic selector matches no association", t);
        return hit || dflt;
      }
      if (t.s === "__builtin_constant_p") {
        need("(");
        const e = idle(asg);
        need(")");
        const v = rval(e).c || e.str ? 1 : 0;
        return { t: T.int, v: () => v, c: true };
      }
      if (t.s === "__builtin_types_compatible_p") {
        need("(");
        const a = typeName();
        need(",");
        const b = typeName();
        need(")");
        const v = exactly(a, b, true) ? 1 : 0;
        return { t: T.int, v: () => v, c: true };
      }
      if (t.s === "__builtin_choose_expr") {
        need("(");
        const c = constInt(t);
        need(",");
        const a = asg();
        need(",");
        const b = asg();
        need(")");
        return c ? a : b;
      }
      if (t.s === "va_arg" || t.s === "__builtin_va_arg") {
        need("(");
        const ap = rval(asg());
        need(",");
        const ty = typeName();
        need(")");
        acts++;
        return {
          t: ty,
          v: () => {
            const x = vaOf(ap.v()),
              y = x.a[x.i++];
            if (!y) throw new Fault("SIGSEGV", "va_arg was called more times than there are arguments.");
            const f = conv(y.t, ty, t);
            return f ? f(y.v) : y.v;
          },
        };
      }
      if (/^(__func__|__FUNCTION__|__PRETTY_FUNCTION__)$/.test(t.s) && fn) {
        const p = strAlloc([...enc.encode(fn.n)]);
        return { t: arr(T.char, fn.n.length + 1), v: () => p, a: () => p, sc: true };
      }
      const s = look(t.s);
      if (s) {
        if (s.k === "const") return { t: T.int, v: () => s.v, c: true, lit: t.s };
        if (s.k === "type") throw new CErr(`expected expression before '${t.s}'`, t);
        if (s.k === "fn") {
          s.used ??= t;
          return { t: s.t, v: () => s.addr, fnsym: s, sc: true };
        }
        if (s.vola) acts++; // reading it counts as doing something
        const who = isScalar(s.t) ? s : null;
        if (who) ops.push({ s });
        const pure = !s.vola;
        if (s.st !== undefined)
          return lvn(s.t, () => s.st, {
            nm: t.s,
            path: t.s,
            sc: s.st != null, // null: its own initializer
            who,
            pure,
            area: () =>
              s.st == null || !s.t.s ? null : { lo: s.st, hi: s.st + Math.max(s.t.s, s.ext || 0), n: s.n, t: s.t },
          });
        if (s.vla) return lvn(s.t, () => cur.vla.get(s), { nm: t.s, path: t.s, root: s });
        const off = () => FP - s.off,
          u = { use: s };
        fn?.ev.push(u);
        return lvn(s.t, off, {
          nm: t.s,
          path: t.s,
          sym: s,
          u,
          who,
          root: s,
          pure,
          area: () => {
            const lo = FP - s.off;
            return { lo, hi: lo + s.t.s, n: s.n, t: s.t };
          },
        });
      }
      if (/^_?setjmp$|^sigsetjmp$|^__builtin_setjmp$/.test(t.s)) hasSJ = true;
      const ov = /^__builtin_(add|sub|mul)_overflow$/.exec(t.s);
      if (ov) {
        need("(");
        const a = rval(asg());
        need(",");
        const b = rval(asg());
        need(",");
        const p = rval(asg());
        need(")");
        if (p.t.k !== "ptr" || !isInt(p.t.t) || !isInt(a.t) || !isInt(b.t))
          throw new CErr(`invalid arguments to '${t.s}'`, t);
        acts++;
        const R = p.t.t,
          w = save(R);
        return {
          t: T.int,
          v: () => {
            const x = BigInt(a.v()),
              y = BigInt(b.v()),
              q = p.v(),
              z = ov[1] === "add" ? x + y : ov[1] === "sub" ? x - y : x * y,
              c = R.u ? BigInt.asUintN(R.s * 8, z) : BigInt.asIntN(R.s * 8, z);
            w(q, R.s === 8 ? c : Number(c));
            return c === z ? 0 : 1;
          },
        };
      }
      const b = BI[t.s] || BI[t.s.replace(/^__builtin_/, "")];
      if (b) {
        const h = HDR_OF[t.s];
        if (h && !/^__/.test(t.s) && !included.has(h) && !(h === "string.h" && included.has("strings.h"))) {
          warn(`implicit declaration of function '${t.s}'. Add #include <${h}>`, t);
          included.add(h);
        }
        return builtin(t.s, b);
      }
      if (/^(stdin|stdout|stderr)$/.test(t.s)) {
        needs(t.s, t);
        const p = 0x7ffff7e1b000 + { stdin: 0, stdout: 256, stderr: 512 }[t.s];
        return { t: ptr(FILE), v: () => p, c: true };
      }
      if (t.s === "errno") {
        needs(t.s, t);
        return lvn(T.int, () => errnoP);
      }
      if (/^opt(ind|err|opt|arg)$/.test(t.s) && (included.has("unistd.h") || included.has("getopt.h"))) {
        const p = optVar(t.s);
        return lvn(t.s === "optarg" ? ptr(T.char) : T.int, () => p, { nm: t.s, path: t.s });
      }
      if (is("(") && /^(v?fork|wait(pid)?|popen|socket|pthread_\w+|sem_\w+)$/.test(t.s))
        throw new CErr(`'${t.s}' is not supported: Stepframe runs one program with one thread`, t);
      if (is("(") && !HDR_OF[t.s] && !/^__/.test(t.s)) {
        warn(`implicit declaration of function '${t.s}'. Declare it above this line`, t);
        const g = fnSym(t.s, { k: "func", s: 1, al: 1, r: T.int, ps: [], va: true, old: true }, t);
        g.used = t;
        g.imp = true;
        return { t: g.t, v: () => g.addr, fnsym: g, sc: true };
      }
      if (is("("))
        throw new CErr(
          HDR_OF[t.s]
            ? `'${t.s}' is not supported in Stepframe`
            : `implicit declaration of function '${t.s}': it is not declared here, and Stepframe's C library does not have it`,
          t,
        );
      if (HINT[t.s]) throw new CErr(`'${t.s}' undeclared. Add #include <${HINT[t.s]}>`, t);
      throw new CErr(
        `'${t.s}' undeclared (first use in this function)` +
          meant(
            t.s,
            scopes.flatMap((s) => [...s].filter(([, v]) => v.k !== "type").map(([n]) => n)),
          ),
        t,
      );
    }
    const errnoP = dataAlloc(4, 4),
      optVars = {},
      optVar = (n) => {
        if (!(n in optVars)) {
          optVars[n] = dataAlloc(n === "optarg" ? 8 : 4, 8);
          n === "optarg" ? SV.p(optVars[n], 0) : SV.i4(optVars[n], n === "optopt" ? 63 : 1);
        }
        return optVars[n];
      };

    /* ----- initializers ----- */
    function initList(t) {
      /* returns {t, run(addr) -> closure} */
      const w = [],
        tok = tk();
      const strInit = (ty, o) => {
        let br = false;
        if (is("{") && pk().k === "str") {
          i++;
          br = true;
        }
        const { b, t: st } = strTok();
        if (br) {
          acc(",");
          need("}");
        }
        const n = alen(ty) ?? b.length + 1;
        if (b.length > n) warn("initializer-string for array is too long", st);
        const u = new Uint8Array(n);
        u.set(b.slice(0, n));
        w.push({ o, raw: { d: u, s: new Uint8Array(n).fill(1) } });
        return n;
      };
      const isStr = (ty) =>
        ty.k === "arr" && isInt(ty.t) && ty.t.s === 1 && (tk().k === "str" || (is("{") && pk().k === "str"));
      const one = (ty, o, bf) => {
        const k = tk(),
          e = asg();
        lone(ty, o, e, k, bf);
      };
      const lone = (ty, o, e, k, bf) => {
        if (ty.k === "arr") throw new CErr("invalid initializer", k);
        const x = assignable(e, ty, k, "initialization");
        w.push({ o, v: x.v, s: bf || save(ty), z: bf ? 0 : ty.s });
      };
      const setter = (ag, f) => (f.b ? access(() => 0, ag, f.n, tk()).bf : null);
      const val = (ty, o) => {
        if (isAgg(ty) && !ty.f) throw new CErr(`'${tname(ty)}' is not defined, so it cannot have a value`, tk());
        if (isStr(ty)) return strInit(ty, o);
        if (is("{") && (ty.k === "arr" || isAgg(ty))) {
          i++;
          const n = body(ty, o, true);
          need("}");
          return n;
        }
        if (acc("{")) {
          one(ty, o);
          acc(",");
          need("}");
          return 0;
        }
        if (ty.k === "arr") return body(ty, o, false);
        if (isAgg(ty)) {
          const s = i,
            k = tk(),
            n = w.length,
            e = asg();
          if (isAgg(e.t) && same(e.t, ty)) return (lone(ty, o, e, k), 0);
          i = s;
          w.length = n;
          return body(ty, o, false);
        }
        one(ty, o);
        return 0;
      };
      function body(ty, o, braced) {
        let n = 0,
          idx = 0;
        const len = ty.k === "arr" ? alen(ty) : ty.k === "union" ? 1 : ty.f.filter((f) => f.n || isAgg(f.t)).length,
          fs = ty.f && ty.f.filter((f) => f.n || isAgg(f.t));
        if (is("}")) return 0;
        do {
          if (is("}") && braced) break;
          if (braced && ty.f && tk().k === "id" && pk().s === ":") {
            const n = toks[i];
            toks.splice(i, 2, { ...n, k: "p", s: "." }, n, { ...n, k: "p", s: "=" });
          }
          if (braced && (is("[") || is("."))) {
            let ct = ty,
              co = o,
              first = true,
              bs = null,
              hi = null;
            while (is("[") || is(".")) {
              if (acc("[")) {
                const k = constInt(tk());
                if (acc("...")) hi = constInt(tk());
                need("]");
                if (ct.k !== "arr") throw new CErr("array index in non-array initializer", tk());
                if (alen(ct) != null && k >= alen(ct))
                  throw new CErr("array index in initializer exceeds array bounds", tk());
                co += k * ct.t.s;
                ct = ct.t;
                if (first) idx = k;
              } else {
                i++;
                const nm = toks[i++],
                  f = member(ct, nm.s, nm);
                bs = setter(ct, f);
                co += bs ? bs.o : f.o / 8;
                if (first)
                  idx = Math.max(
                    0,
                    fs.findIndex((g) => g.n === nm.s),
                  );
                ct = f.t;
              }
              first = false;
            }
            need("=");
            const s = i;
            if (bs) one(ct, co, bs.set);
            else val(ct, co);
            if (hi != null)
              for (let k = idx + 1; k <= hi; k++) {
                i = s;
                co += ct.s;
                val(ct, co);
                idx = k;
              }
            idx++;
            n = Math.max(n, idx);
            if (ty.k === "union") idx = 0;
            if (!is(",") || !braced) break;
            continue;
          }
          if (len != null && idx >= len) {
            if (!braced) break;
            warn("excess elements in initializer", tk());
            asg();
            continue;
          }
          if (ty.k === "arr") val(ty.t, o + idx * ty.t.s);
          else {
            const f = fs[idx],
              b = setter(ty, f);
            if (b) one(f.t, o + b.o, b.set);
            else val(f.t, o + f.o / 8);
          }
          idx++;
          n = Math.max(n, idx);
          if (!braced && len != null && idx >= len) break;
          if (!braced && is(",") && pk().s === "}") break;
        } while (acc(","));
        return n;
      }
      const brace = is("{"),
        n = val(t, 0);
      if (t.k === "arr" && alen(t) == null) t = arr(t.t, n);
      const s = t.s;
      if (t.k === "arr" && t.t.k === "void") throw new CErr("bad array type", tok);
      const ext = w.reduce((m, x) => (x.raw ? Math.max(m, x.o + x.raw.d.length) : x.z ? Math.max(m, x.o + x.z) : m), 0);
      return {
        t,
        ext,
        run: (a) =>
          brace || t.k === "arr"
            ? () => {
                const p = a();
                zero(p, s);
                for (const x of w) x.raw ? putBytes(p + x.o, x.raw) : x.s(p + x.o, x.v());
              }
            : () => {
                const x = w[0],
                  v = x.v();
                x.s(a(), v);
              },
      };
    }

    /* ----- statements. r(seek) runs and returns 0 next, 1 break, 2 continue, 3 return, 4 goto ----- */
    const jump = (L, r) => ({ L, r }),
      merge = (...s) => {
        let o = null;
        for (const x of s)
          if (x && x.L) {
            o ??= new Set();
            for (const l of x.L) o.add(l);
          }
        return o;
      };
    let sw = null,
      loopD = 0;
    /* Can the statement that comes next be reached? jumps: what the innermost loop or switch knows about its break and continue. */
    let live = true,
      jumps = null,
      fixed = null; // what the last condition always is: 1, 0, or null if it depends
    function declaration(sp, first) {
      sp ??= specs();
      const R = [];
      if (!first && acc(";")) return null;
      do {
        const d = first || declr(sp.t),
          n = d.n,
          tok = d.tok;
        let t = d.t;
        first = null;
        const va = attr({ al: Math.max(sp.al || 1, d.al || 1), never: sp.never });
        if (is("asm")) throw new CErr("inline assembly is not supported in Stepframe", tk());
        if (va.al > 1 && t.k !== "func") t = aligned(t, va.al);
        const here = scopes.at(-1),
          old = here.get(n);
        if (sp.st === "typedef") {
          here.set(n, { k: "type", t: alias(t, n) });
          if (vns(t).length) {
            const v = vns(t);
            R.push(() => evalVns(v));
          }
          continue;
        }
        if (t.k === "func") {
          if (fn && is("{"))
            throw new CErr(
              `'${n}' is defined inside another function. Functions inside functions are not supported in Stepframe; check for a missing '}' above`,
              tok,
            );
          if (va.never) fnSym(n, t, tok).never = true;
          else fnSym(n, t, tok);
          continue;
        }
        if (t.k === "void") throw new CErr(`variable '${n}' declared void`, tok);
        if (isAgg(t) && !t.f) throw new CErr(`storage size of '${n}' isn't known`, tok);
        if (old && !(scopes.length === 2 && old.k === "var")) throw new CErr(`redeclaration of '${n}'`, tok);
        if (!fn || sp.st === "static" || sp.st === "extern") {
          const s = old || { k: "var", n, t, st: null, kind: fn && sp.st !== "extern" ? "static" : "", l: tok.l };
          s.vola = sp.vola;
          if (sp.st === "extern" && fn) {
            const g = scopes[1].get(n);
            if (g) {
              here.set(n, g);
              continue;
            }
          }
          here.set(n, s);
          if (acc("=")) {
            if (s.init) throw new CErr(`redefinition of '${n}'`, tok);
            s.init = true;
            const q = is("{") || t.k === "arr" ? initList(t) : null;
            if (q) {
              s.t = q.t;
              s.ext = q.ext; // with a flexible array at the end it is longer than its type says
              if (s.st == null) s.st = dataAlloc(Math.max(s.t.s, q.ext), s.t.al);
              startup.push(q.run(() => s.st));
            } else {
              const e = assignable(asg(), t, tok, "initialization"),
                w = save(t);
              s.st ??= dataAlloc(t.s, t.al);
              startup.push(() => {
                const v = e.v();
                if (t.k === "ptr") took(s.st, v, e.reg && e.reg());
                w(s.st, v);
              });
              if (!e.c && e.lv) throw new CErr("initializer element is not constant", tok);
            }
          } else if (s.st == null) {
            if (t.k === "arr" && alen(t) == null) t = s.t = arr(t.t, 1);
            if (t.s === undefined) throw new CErr(`storage size of '${n}' isn't constant`, tok);
            s.st = dataAlloc(t.s, t.al);
          }
          if (!fn && !old && !globals.includes(s)) globals.push(s);
          if (fn && s.kind === "static") fn.scope.push(s);
          continue;
        }
        const s = { k: "var", n, t, off: 0, kind: "", l: tok.l, vola: sp.vola };
        if (t.k === "arr" && t.s === undefined) {
          s.vla = true;
          here.set(n, s);
          fn.scope.push(s);
          if (is("=")) throw new CErr("variable-sized object may not be initialized", tok);
          const v = vns(t),
            z = szf(t);
          R.push(() => {
            step(tok.l);
            evalVns(v);
            const b = z();
            if (!pushBy(b))
              throw new Fault("SIGSEGV", "Stack overflow: this variable-length array does not fit on the stack.");
            undef(SP, b);
            cur.vla.set(s, SP);
          });
          continue;
        }
        const pv = t.k === "ptr" ? vns(t) : [];
        if (pv.length) R.push(() => evalVns(pv));
        if (is("=")) {
          i++;
          if (t.k === "arr" && alen(t) == null) {
            place(t, s);
            here.set(n, s);
            fn.scope.push(s);
            const q = initList(t);
            s.t = t = q.t;
            const r = q.run(local(s));
            R.push(() => {
              step(tok.l);
              r();
            });
            continue;
          }
          place(t, s);
          here.set(n, s);
          fn.scope.push(s);
          if (is("{") || t.k === "arr") {
            const r = initList(t).run(local(s));
            R.push(() => {
              step(tok.l);
              r();
            });
          } else {
            const e0 = asg(),
              { v: e, reg } = assignable(e0, t, tok, "initialization"),
              w = save(t);
            owns(t, n, e0, tok);
            fn.ev.push({ def: s });
            R.push(() => {
              step(tok.l);
              const v = e();
              if (t.k === "ptr") took(FP - s.off, v, reg && reg());
              w(FP - s.off, v);
            });
          }
        } else {
          if (t.k === "arr" && alen(t) == null) throw new CErr(`array size missing in '${n}'`, tok);
          place(t, s);
          here.set(n, s);
          fn.scope.push(s);
          const z = t.s;
          if (loopD) R.push(() => undef(FP - s.off, z));
        }
      } while (acc(","));
      need(";");
      return R.length
        ? jump(null, () => {
            for (const r of R) r();
            return 0;
          })
        : null;
    }
    /* Where function number i starts. Like real code, never at a round address: a return address that loses its last byte must not
       look like the start of a function. */
    const codeAt = (i) => {
      const a = (i < 80 ? 0x555555555149 : 0x5555555b0149) + i * 41;
      return a & 255 ? a : a + 1;
    };
    function fnSym(n, t, tok) {
      let s = scopes[1].get(n);
      if (s && s.k !== "fn") throw new CErr(`'${n}' redeclared as different kind of symbol`, tok);
      if (!s) {
        s = { k: "fn", n, t, id: funcs.size, addr: codeAt(funcs.size), tok, never: LEAVES.test(n) };
        funcs.set(n, s);
        byAddr.set(s.addr, s);
        scopes[1].set(n, s);
      } else if ((s.t.ps.length !== t.ps.length && !s.t.old && !t.old) || !same(s.t.r, t.r))
        throw new CErr(`conflicting types for '${n}'`, tok);
      return s;
    }
    /* setjmp and longjmp: longjmp unwinds to the block that called setjmp, then runs that statement again. */
    class LJ {
      constructor(j, v) {
        this.j = j;
        this.v = v;
      }
    }
    const jbs = [null];
    let hasSJ = false;
    const labelled = (t) =>
        /^(case|default)$/.test(t.s) || (t.k === "id" && toks[toks.indexOf(t, Math.max(0, i - 4000)) + 1]?.s === ":"),
      pk0 = (t) => (/^(exit|_exit|abort|quick_exit|_Exit)$/.test(t.s) ? `${t.s}()` : null);
    const block = (sc, whole) => (whole ? block0(sc, whole) : inner(() => block0(sc)));
    function block0(sc, whole) {
      need("{");
      scopes.push(sc || new Map());
      tags.push(new Map());
      const up = fn.scope,
        L = [];
      fn.scope = L;
      const ss = [];
      let last = null,
        left = null; // the statement of this block after which nothing can run
      while (!is("}")) {
        if (tk().k === "eof") throw new CErr("expected '}' at end of input", tk());
        if (is("_Static_assert")) {
          sassert();
          continue;
        }
        const was = live,
          t = tk(),
          s = isType() && pk().s !== ":" ? declaration() : stmt();
        if (was) left = null;
        else if (left && !labelled(t) && !/^(break|return|;|\}|\{)$/.test(t.s) && s && !s.L) {
          hint(`this can never run: the ${left} above always leaves first`, t);
          left = null;
        }
        if (was && !live) left = /^(return|break|continue|goto)$/.test(t.s) ? `'${t.s}'` : pk0(t);
        last = s?.e || null;
        if (s) ss.push(s);
      }
      const V = L.some((x) => x.vla),
        end = toks[i++].l;
      scopes.pop();
      tags.pop();
      fn.scope = up;
      const S = merge(...ss),
        N = ss.length,
        find = (g) => ss.findIndex((s) => s.L && s.L.has(g));
      const plain = !hasSJ && !V && !S,
        rs = ss.map((s) => s.r),
        hide = (n, sp) => {
          cur.v.length = n;
          if (L.length) alive(L, 5);
          popTo(sp);
        },
        show = () => {
          if (!L.length) return;
          cur.v.push(...L);
          if (!whole) alive(L, 1);
        };
      if (!whole) fn.inner.push(...L);
      /* the common case: no labels, no arrays of variable length, no setjmp. It is on the path of every nested call, so it stays small. */
      const quick = () => {
        const n = cur.v.length,
          sp = SP;
        show();
        let k = 0,
          sig = 0;
        while (k < N && !sig) sig = rs[k++](null);
        if (!whole) hide(n, sp);
        return sig;
      };
      const r = plain
        ? N === 1 && !L.length
          ? rs[0]
          : quick
        : (seek) => {
            const f = cur,
              n = f.v.length,
              sp = SP;
            show();
            let k = seek ? find(seek) : 0;
            const sps = V ? [] : null;
            while (k < N) {
              if (sps) sps[k] = SP;
              let sig;
              if (!hasSJ) sig = ss[k].r(seek);
              else {
                const was = f.at;
                f.at = { blk: r, k };
                try {
                  sig = ss[k].r(seek);
                  f.at = was;
                } catch (e) {
                  if (!(e instanceof LJ) || e.j.f !== f || e.j.blk !== r) throw e;
                  frames.length = e.j.nf;
                  cur = f;
                  FP = f.fp;
                  if (SP < e.j.sp) STK.k.fill(0, SP - STK.b, e.j.sp - STK.b);
                  SP = e.j.sp;
                  f.v.length = e.j.vl;
                  f.jv = e;
                  f.at = was;
                  k = e.j.k;
                  seek = null;
                  continue;
                }
              }
              seek = null;
              if (sig) {
                if (sig === 4 && S && S.has(gotoT)) {
                  k = find(gotoT);
                  seek = gotoT;
                  if (sps && sps[k] !== undefined) popTo(sps[k]);
                  continue;
                }
                if (!whole) hide(n, sp);
                return sig;
              }
              k++;
            }
            if (!whole) hide(n, sp);
            return 0;
          };
      return { L: S, r, end, last };
    }
    /* The values that a condition was decided on, such as 3 > 2, for the page to write beside the line. say() gives the text once the
       condition has been worked out. */
    let probe = 0,
      asked = null;
    const worth = (n) => (n.c ? (n.lit ?? showv(n.t, n.v())) : n.x === undefined ? "?" : showv(n.t, n.x)),
      listen = (n) => {
        if (n.say) return n;
        n = rval(n);
        if (n.c || !isScalar(n.t)) return { ...n, say: () => worth(n) };
        const { v, vd } = n,
          m = { ...n, v: () => (m.x = v()) };
        if (vd) m.vd = () => (m.x = vd());
        m.say = () => worth(m);
        return m;
      },
      probed = (f) => {
        probe++;
        const e = f();
        probe--;
        return e;
      },
      /* runs a condition and keeps what it was decided on */
      decided = (e, l) => {
        if (e.c || fast) return e.v;
        const h = listen(e);
        return () => {
          const z = h.v();
          if (!quiet) asked = [l, h.say().slice(0, 80), z ? 1 : 0];
          return z;
        };
      };
    const test = (tok) => {
      need("(");
      const e0 = probed(expr);
      if (e0.asn)
        warn(
          "this condition assigns with '=' instead of comparing with '=='. Add extra parentheses if you mean it",
          tok,
        );
      const e = rval(e0);
      need(")");
      if (!isScalar(e.t)) throw new CErr("used non-scalar where a condition is needed", tok);
      fixed = always(e);
      return decided(e, tok.l);
    };
    const always = (e) => (e.c ? (e.v() ? 1 : 0) : null);
    /* for (...); { ... }   The semicolon is the whole body, and what looks like the body runs once. */
    const lonely = (what, t) => {
      const semi = tk(),
        next = pk();
      if (semi.s !== ";" || semi.l !== toks[i - 1].l || !next || next.s === "else") return;
      if (what === "if" || next.s === "{" || (next.l > semi.l && next.c > t.c))
        warn(
          `the ';' right after this ${what} (...) ends it, so what follows ${what === "if" ? "always runs" : "is not in the loop"}`,
          semi,
        );
    };
    /* what: a loop or a switch. Returns what f returns, and leaves in hit whether a break and in again whether a continue was seen. */
    let hit = false,
      again = false;
    const within = (f) => {
      const up = jumps,
        j = (jumps = { hit: false, again: false });
      const r = f();
      jumps = up;
      hit = j.hit;
      again = j.again;
      return r;
    };
    const loop = (f) => {
      loopD++;
      const s = sw;
      const r = within(f);
      loopD--;
      sw = s;
      return r;
    };
    /* if (x)
         a();
         b();      looks as if it belonged to the if */
    const indent = (t) => (/^[ \t]*/.exec(srcLines[t.l - 1] ?? "") || [""])[0],
      strays = (what, t, from) => {
        const a = toks[from],
          b = tk(),
          end = toks[i - 1];
        if (
          !a ||
          !b ||
          a.s === "{" ||
          a.h ||
          b.h ||
          t.h ||
          /^(;|\}|else|case|default|while)$/.test(b.s) ||
          b.k === "eof"
        )
          return;
        const x = indent(a),
          y = indent(b);
        if (
          a.l > t.l &&
          b.l > end.l &&
          x === y &&
          a.c === x.length &&
          b.c === y.length &&
          x.length > indent(t).length &&
          pk().s !== ":"
        )
          hint(
            `this line is not part of the '${what}' above, whatever its indentation says. Put { } around everything that belongs to it`,
            b,
          );
      };
    function stmt() {
      const t = tk(),
        l = t.l;
      ops = [];
      if (is("{")) return block();
      if (acc(";")) return jump(null, () => 0);
      if (is("__label__")) {
        while (!is(";")) i++;
        i++;
        return null;
      }
      if (t.k === "id") {
        if (pk().s === ":" && !KWS.has(t.s)) {
          i += 2;
          const k = fn.labels.get(t.s) || {};
          if (k.def) throw new CErr(`duplicate label '${t.s}'`, t);
          k.def = true;
          fn.labels.set(t.s, k);
          return label(k);
        }
        switch (t.s) {
          case "if": {
            i++;
            const c = test(t),
              k = fixed,
              was = live;
            lonely("if", t);
            live = was && k !== 0;
            let from = i,
              what = "if";
            const [a, ev] = events(() => stmt() || NOP);
            const yes = live;
            live = was && k !== 1;
            const [b, ev2] = events(() => {
                if (!acc("else")) return null;
                from = i;
                what = "else";
                return stmt() || NOP;
              }),
              L = merge(a, b);
            live ||= yes;
            strays(what, what === "if" ? t : toks[from - 1], from);
            fn.ev.push({ parts: [ev, ev2] });
            return jump(L, (k) => {
              if (k) return a.L && a.L.has(k) ? a.r(k) : b.r(k);
              step(l);
              return c() ? a.r(null) : b ? b.r(null) : 0;
            });
          }
          case "while": {
            i++;
            const [c, ev] = events(() => test(t)),
              k = fixed,
              was = live,
              from = i;
            lonely("while", t);
            live = was && k !== 0;
            const [b, ev2] = events(() => loop(() => stmt() || NOP));
            live = hit || (k !== 1 && (was || live));
            strays("while", t, from);
            fn.ev.push({ loop: true, parts: [ev, ev2] });
            return jump(b.L, (k) => {
              for (;;) {
                if (!k) {
                  step(l);
                  if (!c()) return 0;
                }
                const s = b.r(k);
                k = null;
                if (s === 1) return 0;
                if (s > 2) return s;
              }
            });
          }
          case "do": {
            i++;
            const [[b, w, c], ev] = events(() => {
              const b = loop(() => stmt() || NOP),
                w = need("while"),
                out = hit;
              live ||= again;
              const c = test(w);
              live = out || (live && fixed !== 1);
              return [b, w, c];
            });
            fn.ev.push({ loop: true, post: true, parts: [ev] });
            need(";");
            return jump(b.L, (k) => {
              for (;;) {
                const s = b.r(k);
                k = null;
                if (s === 1) return 0;
                if (s > 2) return s;
                step(w.l);
                if (!c()) return 0;
              }
            });
          }
          case "for": {
            i++;
            need("(");
            scopes.push(new Map());
            tags.push(new Map());
            const up = fn.scope,
              L = [],
              upB = fn.blk;
            fn.scope = L;
            upB.subs.push((fn.blk = { vars: [], subs: [] }));
            let a = null,
              c = null,
              n = null;
            if (isType()) a = declaration()?.r;
            else if (!acc(";")) {
              const was = acts,
                t0 = tk(),
                e = drop(expr(), was, t0);
              need(";");
              a = () => {
                step(l);
                e.v();
              };
            }
            let k = 1;
            const [, ev] = events(() => {
              if (is(";")) return;
              const e = rval(probed(expr));
              k = always(e);
              if (!isScalar(e.t)) throw new CErr("used non-scalar where a condition is needed", t);
              c = decided(e, l);
            });
            need(";");
            const [, ev3] = events(() => {
              if (is(")")) return;
              const was = acts,
                t0 = tk();
              n = drop(expr(), was, t0).v;
            });
            need(")");
            lonely("for", t);
            const was = live,
              from = i;
            live = was && k !== 0;
            const [b, ev2] = events(() => loop(() => stmt() || NOP));
            live = hit || (k !== 1 && (was || live));
            strays("for", t, from);
            fn.ev.push({ loop: true, parts: [ev, ev2, ev3] });
            scopes.pop();
            tags.pop();
            fn.scope = up;
            fn.blk = upB;
            fn.inner.push(...L);
            const first = (k) => {
                if (L.length) {
                  cur.v.push(...L);
                  alive(L, 1);
                }
                if (!k) {
                  if (a) a(null);
                  else step(l);
                }
              },
              next = () => {
                step(l);
                if (n) n();
                return !c || c();
              },
              last = (m, sp, s) => {
                cur.v.length = m;
                if (L.length) alive(L, 5);
                popTo(sp);
                return s > 2 ? s : 0;
              };
            return jump(b.L, (k) => {
              const m = cur.v.length,
                sp = SP;
              let s = 0;
              first(k);
              if (k || !c || c())
                do {
                  s = b.r(k);
                  k = null;
                } while ((s === 0 || s === 2) && next());
              return last(m, sp, s);
            });
          }
          case "switch": {
            i++;
            need("(");
            const q0 = rval(expr());
            need(")");
            if (!isInt(q0.t)) throw new CErr("switch quantity is not an integer", t);
            const q = cast(q0, promote(q0.t)),
              c = q.v,
              W = q.t.u ? (v) => BigInt.asUintN(q.t.s * 8, v) : (v) => BigInt.asIntN(q.t.s * 8, v),
              S = { m: new Map(), d: null, rg: [], w: W },
              up = sw,
              was = live,
              j = jumps;
            sw = S;
            live = false;
            const [b, ev] = events(() => within(() => stmt() || NOP));
            live ||= hit || (was && !S.d);
            if (j) j.again ||= again;
            fn.ev.push({ parts: [ev] });
            sw = up;
            return jump(b.L, (k) => {
              if (!k) {
                step(l);
                const v = c();
                k = S.m.get(String(v));
                if (!k && S.rg.length) {
                  const b = BigInt(v);
                  k = S.rg.find((r) => b >= r.lo && b <= r.hi)?.k;
                }
                k ||= S.d;
                if (!k) return 0;
              }
              const s = b.r(k);
              return s === 1 ? 0 : s;
            });
          }
          case "case": {
            i++;
            if (!sw) throw new CErr("case label not within a switch statement", t);
            falls(t);
            const lo = sw.w(constBig(t)),
              hi = acc("...") ? sw.w(constBig(t)) : lo;
            need(":");
            const k = {};
            if (sw.m.has(String(lo)) || sw.rg.some((r) => lo <= r.hi && hi >= r.lo))
              throw new CErr("duplicate case value", t);
            if (hi === lo) sw.m.set(String(lo), k);
            else sw.rg.push({ lo, hi, k });
            return label(k);
          }
          case "default": {
            i++;
            if (!sw) throw new CErr("'default' label not within a switch statement", t);
            falls(t);
            need(":");
            return label((sw.d = {}));
          }
          case "break":
            i++;
            need(";");
            if (!loopD && !sw) throw new CErr("break statement not within loop or switch", t);
            jumps.hit ||= live;
            live = false;
            return jump(null, () => (step(l), 1));
          case "continue":
            i++;
            need(";");
            if (!loopD) throw new CErr("continue statement not within a loop", t);
            jumps.again ||= live;
            live = false;
            return jump(null, () => (step(l), 2));
          case "goto": {
            i++;
            live = false;
            if (acc("*")) {
              const e = rval(expr());
              need(";");
              return jump(null, () => {
                step(l);
                gotoT = labels.get(e.v());
                if (!gotoT) throw new Fault("SIGSEGV", "This computed goto jumped to something that is not a label.");
                return 4;
              });
            }
            const n = toks[i++];
            need(";");
            const k = fn.labels.get(n.s) || {};
            k.use ??= n;
            fn.labels.set(n.s, k);
            return jump(null, () => {
              step(l);
              gotoT = k;
              return 4;
            });
          }
          case "return": {
            i++;
            const R = fn.t.r;
            live = false;
            fn.back = true;
            if (acc(";")) {
              if (R.k !== "void") warn("'return' with no value, in function returning non-void", t);
              return jump(null, () => (step(l), 3));
            }
            const e0 = expr();
            need(";");
            if (R.k === "void") {
              if (rval(e0).t.k !== "void") warn("'return' with a value, in function returning void", t);
              return jump(null, () => {
                step(l);
                e0.v();
                return 3;
              });
            }
            const q = assignable(e0, R, t, "return"),
              gone = R.k === "ptr" && (q.loc || rval(e0).may);
            if (gone)
              warn(
                `this returns the address of '${gone.n}', which stops existing when ${fn.n}() returns.${q.loc ? " gcc makes it return NULL." : ""} Use malloc, or let the caller pass the memory`,
                t,
              );
            const e = q.loc
              ? () => {
                  q.v();
                  return 0;
                }
              : q.v;
            return jump(null, () => {
              step(l);
              const v = (cur.rv = e());
              if (!isAgg(R)) cur.r = showv(R, v);
              step(l);
              return 3;
            });
          }
          case "else":
            throw new CErr("'else' without a previous 'if'", t);
          case "asm":
            throw new CErr("inline assembly is not supported in Stepframe", t);
        }
      }
      const was = acts,
        e = expr();
      need(";");
      if (!is("}") || pk().s !== ")") drop(e, was, t);
      if (e.gone) live = false;
      return {
        L: null,
        e,
        r: () => {
          step(l);
          cur.se = e.v();
          return 0;
        },
      };
    }
    const NOP = jump(null, () => 0);
    const LEAVES =
      /^(exit|_exit|_Exit|quick_exit|abort|_?(sig)?longjmp|__assert_fail|__builtin_(abort|exit|trap|unreachable))$/;
    /* A case that the one above runs into. A comment with the word fall in it, or an empty case, says that it is meant. */
    const falls = (t) => {
      const prev = toks[i - 2];
      let k = i - 1; // to the first token after this label and the ones that follow it directly
      while (/^(case|default)$/.test(toks[k]?.s)) {
        while (toks[k] && toks[k].s !== ":") k++;
        k++;
      }
      if (
        live &&
        prev.s !== ":" &&
        !t.h &&
        !/^(break|;|\})$/.test(toks[k]?.s) &&
        !/fall/i.test(srcLines.slice(prev.l - 1, t.l).join("\n"))
      )
        hint(
          `the case above has no 'break', so it runs on into this one. Write /* fall through */ if that is meant`,
          t,
        );
      live = true;
    };
    const label = (k) => {
      live = true;
      const s = is("}") ? NOP : isType() && pk().s !== ":" ? declaration() || NOP : stmt() || NOP,
        L = new Set(s.L || []);
      L.add(k);
      return jump(L, (q) => s.r(q === k ? null : q));
    };
    const showv = (t, v) =>
      t.k === "ptr"
        ? v
          ? hex(v)
          : "NULL"
        : isFlt(t)
          ? fmtNum(v)
          : t.k === "enum"
            ? (t.e[v] ?? String(v))
            : t.ch && v >= 32 && v < 127
              ? `'${String.fromCharCode(v)}'`
              : String(v);
    const fmtNum = (v) => (Number.isInteger(v) && Math.abs(v) < 1e15 ? v + ".0" : String(+v.toPrecision(15)));

    /* A library function the program declared itself: convert between its types and ours. */
    const bind = (b, f) => {
      const P = b.ps.map((t, k) => (f.t.ps[k] ? conv(f.t.ps[k].t, t) : null)),
        R = b.r.k === "void" || f.t.r.k === "void" ? null : conv(b.r, f.t.r);
      return (a, x) => {
        const q = a.map((v, k) => ({ t: b.ps[k] || f.t.ps[k].t, v: P[k] ? P[k](v) : v }));
        for (const e of x) {
          const t = b.ps[q.length],
            c = t && conv(e.t, t);
          q.push({ t: t || e.t, v: c ? c(e.v) : e.v });
        }
        const v = b.f(q);
        return R ? R(v) : v;
      };
    };
    function toplevel() {
      while (tk().k !== "eof") {
        if (acc(";")) continue;
        if (is("_Static_assert")) {
          sassert();
          continue;
        }
        const sp = specs();
        if (acc(";")) continue;
        const d = declr(sp.t);
        attr(sp);
        if (d.t.k === "func" && d.ps?.ps.kr && !is(";") && !is(",")) {
          while (!is("{")) {
            const q = specs();
            do {
              const e = declr(q.t),
                p = d.ps.ps.find((p) => p.n === e.n);
              if (!p) throw new CErr(`declaration for parameter '${e.n}' but no such parameter`, e.tok);
              p.t = p.sym.t = e.t.k === "arr" ? ptr(e.t.t) : e.t.k === "func" ? ptr(e.t) : e.t;
            } while (acc(","));
            need(";");
          }
        }
        if (d.t.k === "func" && is("{")) {
          const g = fnSym(d.n, d.t, d.tok);
          if (sp.never) g.never = true;
          if (g.def) throw new CErr(`redefinition of '${d.n}'`, d.tok);
          g.t = d.t;
          if (d.n === "main" && !(isInt(d.t.r) && d.t.r.s === 4)) warn("return type of 'main' is not 'int'", d.tok);
          const { ps, sc, tg } = d.ps;
          fn = {
            n: d.n,
            t: d.t,
            top: 0,
            size: 0,
            scope: [],
            labels: new Map(),
            blk: { vars: [], subs: [] },
            inner: [], // the variables of inner blocks
            sites: [], // the places that use a variable as an index
            ev: [],
            count: 0,
          };
          g.def = { size: 0, args: [], put: [], l: d.tok.l, end: 0, vn: [] };
          for (const p of ps) {
            p.sym ??= { k: "var", n: "(unnamed)", t: p.t, off: 0, kind: "arg", l: p.tok.l };
            g.def.args.push(p.sym);
            g.def.put.push(save(p.t));
            g.def.vn.push(...vns(p.t));
          }
          const bt = tags;
          bt.push(tg);
          live = true;
          jumps = null;
          const b = block(sc, true);
          bt.pop();
          if (live && d.t.r.k !== "void" && d.n !== "main" && !g.never)
            warn(`${d.n}() can get to its end without a 'return', and then the caller gets garbage`, toks[i - 1]);
          if (!live && !fn.back) g.never = true; // it always exits or loops for ever
          for (const [n, k] of fn.labels) if (!k.def) throw new CErr(`label '${n}' used but not defined`, k.use);
          g.def.body = b;
          g.def.inner = fn.inner;
          g.def.sites = fn.sites;
          g.def.end = b.end;
          /* As gcc does without optimization or a stack protector: the parameters go below the variables, so that an overflow meets the
             same things at the same distances. Each takes the space of the registers it arrives in, and fills gaps left by the ones before. */
          const idle = layOut();
          fn.top = align(fn.size, 16);
          const gaps = []; // [from, to), counted down from the saved frame pointer
          for (const p of g.def.args) {
            const z = p.t.s,
              whole = isAgg(p.t) && z > 8 && z < 16, // comes in two registers, but has no register type of its own
              size = whole ? 16 : Math.max(z, 4),
              al = whole ? Math.max(p.t.al, 4) : Math.min(16, Math.max(p.t.al, size <= 16 ? size : 4)),
              k = gaps.findIndex(([a, b]) => align(a + size, al) <= b),
              [from, to] = k < 0 ? [fn.top, Infinity] : gaps.splice(k, 1)[0];
            p.off = align(from + size, al);
            if (p.off < to && to < Infinity) gaps.unshift([p.off, to]);
            if (p.off - size > from) gaps.unshift([from, p.off - size]);
            if (k < 0) fn.top = p.off;
          }
          for (const v of idle) v.off = slot(v.t);
          g.def.size = align(Math.max(fn.size, fn.top), 16);
          fn = null;
        } else declaration(sp, d);
      }
      for (const f of funcs.values())
        if (!f.def && f.used) {
          if (BI[f.n]) f.native = bind(BI[f.n], f);
          else
            throw new CErr(
              `undefined reference to '${f.n}': ${f.imp ? "no function with that name exists" + meant(f.n, [...[...funcs.values()].filter((g) => g.def).map((g) => g.n), ...Object.keys(BI).filter((n) => HDR_OF[n])]) : "it is declared but has no body"}`,
              f.used,
            );
        }
      if (!funcs.get("main")?.def)
        throw new CErr("undefined reference to 'main': every C program needs a main function", { l: 1, c: 0 });
    }

    /* ----- C library ----- */
    const vas = [null],
      vaOf = (p) => {
        const x = vas[Number(LD.u8(p))];
        if (!x) throw new Fault("SIGSEGV", "This va_list was used before va_start.");
        return x;
      };
    const bytes = (s) => (typeof s === "string" ? enc.encode(s) : s),
      S = (a) => cstr(a.v),
      latin = (b) => {
        let s = "";
        for (const c of b) s += String.fromCharCode(c);
        return s;
      },
      unlatin = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
    function exact(x, p) {
      /* fixed notation with correct half-even rounding */
      const d = new DataView(new ArrayBuffer(8));
      d.setFloat64(0, Math.abs(x));
      const b = d.getBigUint64(0),
        e = Number(b >> 52n) || 1;
      let m = b & 0xfffffffffffffn;
      if (b >> 52n) m |= 1n << 52n;
      const k = e - 1075,
        P = 10n ** BigInt(p);
      let q;
      if (k >= 0) q = (m << BigInt(k)) * P;
      else {
        const n = m * P,
          h = BigInt(-k),
          r = n & ((1n << h) - 1n);
        q = n >> h;
        const half = 1n << (h - 1n);
        if (r > half || (r === half && q & 1n)) q++;
      }
      const s = q.toString().padStart(p + 1, "0");
      return p ? s.slice(0, -p) + "." + s.slice(-p) : s;
    }
    const sci = (x, p) => {
      let r = x.toExponential(Math.min(100, p));
      /* exactly halfway between two results, C takes the even one and JavaScript the larger one */
      if (
        x &&
        p < 25 &&
        /\.\d*5e/.test(x.toExponential()) &&
        x.toExponential().split("e")[0].replace(".", "").length === p + 2
      ) {
        const [m, e] = r.split("e"),
          half = Number(r) - x,
          d = +m.at(-1);
        if (d % 2 && half > 0 && x - Number(m.slice(0, -1) + (d - 1) + "e" + e) === half)
          r = m.slice(0, -1) + (d - 1) + "e" + e;
      }
      return r.replace(/e([-+])(\d)$/, "e$10$2");
    };
    /* What a real printf finds when an argument is missing: what is left in the registers that carry arguments, and after those the stack
       of the function that called it. regs: how many of the registers the format's arguments can use. */
    const LEFT = [0x7fffffffe0e8n, 0x7fffffffe0f8n, 0x555555557dd8n, 0n, 0x7ffff7fca380n],
      stray = (k, given, regs) => {
        note(
          "The format asks for more values than printf was given. It prints whatever is in the registers and on the stack instead.",
          "fmt",
        );
        if (k < regs) return { t: T.ulong, v: LEFT[5 - regs + k] };
        const pushed = Math.max(0, given - regs),
          q = k - regs - pushed - (pushed & 1);
        if (q < 0) return { t: T.ulong, v: 0n };
        quiet++;
        try {
          return { t: T.ulong, v: BigInt(LD.u8(SP + 8 * q)) };
        } finally {
          quiet--;
        }
      };
    function format(f, args, regs = 5) {
      let o = "",
        k = 0;
      const s = latin(f),
        next = (n) => {
          const i = n ? parseInt(n) - 1 : k++;
          return args[i] || stray(i, args.length, regs);
        };
      const re = /%(\d+\$)?([-+ #0']*)(\*|\d+)?(?:\.(\*|\d+)?)?(hh|h|ll|l|L|z|j|t|q)?([a-zA-Z%])|%/g;
      let m,
        p = 0;
      while ((m = re.exec(s))) {
        o += s.slice(p, m.index);
        p = re.lastIndex;
        let [all, pos, fl, w, pr, len, c] = m;
        if (!c) {
          o += "%";
          continue;
        }
        if (c === "%") {
          o += "%";
          continue;
        }
        if (w === "*") {
          w = Number(next().v);
          if (w < 0) {
            fl += "-";
            w = -w;
          }
        } else w = +w || 0;
        let dot = /\./.test(all);
        let prec = pr === "*" ? Number(next().v) : dot ? +pr || 0 : -1;
        if (prec < 0) dot = false; // as if it was not given
        let r = "",
          sg = "",
          z = fl.includes("0") && !fl.includes("-");
        if (/[diuxXob]/.test(c)) {
          const a = next(pos),
            bits = len === "hh" ? 8 : len === "h" ? 16 : len ? 64 : 32;
          let v = typeof a.v === "bigint" ? a.v : isFlt(a.t) ? 0n : BigInt(Math.trunc(a.v));
          v = /[di]/.test(c) ? BigInt.asIntN(bits, v) : BigInt.asUintN(bits, v);
          if (v < 0n) {
            sg = "-";
            v = -v;
          } else if (/[di]/.test(c)) sg = fl.includes("+") ? "+" : fl.includes(" ") ? " " : "";
          r = v.toString(/x/i.test(c) ? 16 : c === "o" ? 8 : c === "b" ? 2 : 10);
          if (prec === 0 && v === 0n) r = "";
          r = r.padStart(prec, "0");
          if (fl.includes("#")) {
            if (/x/i.test(c) && v) sg = "0x";
            if (c === "o" && r[0] !== "0") r = "0" + r;
          }
          if (c === "X") {
            r = r.toUpperCase();
            sg = sg.toUpperCase();
          }
          if (dot) z = false;
        } else if (c === "c") {
          r = String.fromCharCode(Number(next(pos).v) & 255);
          z = false;
        } else if (c === "s") {
          const a = next(pos);
          z = false;
          const ad = typeof a.v === "bigint" ? np(BigInt.asUintN(64, a.v)) : a.v;
          if (!ad) r = prec >= 0 && prec < 6 ? "" : "(null)";
          else if (prec >= 0) {
            const b = [];
            for (let q = 0; q < prec; q++) {
              const x = LD.u1(ad + q);
              if (!x) break;
              b.push(x);
            }
            r = latin(b);
          } else r = latin(cstr(ad));
        } else if (c === "p") {
          const v = next(pos).v;
          r = v && v !== 0n ? v.toString(16).padStart(prec, "0") : "(nil)";
          if (v && v !== 0n) sg = (fl.includes("+") ? "+" : fl.includes(" ") ? " " : "") + "0x";
          if (dot || !sg) z = false;
        } else if (/[fFeEgGaA]/.test(c)) {
          const a = next(pos);
          let v = isFlt(a.t) ? a.v : 0;
          if (v < 0 || Object.is(v, -0)) {
            sg = "-";
            v = -v;
          } else sg = fl.includes("+") ? "+" : fl.includes(" ") ? " " : "";
          const L = c.toLowerCase();
          if (!isFinite(v)) {
            r = v !== v ? "nan" : "inf";
            z = false;
          } else {
            if (prec < 0 && L !== "a") prec = 6;
            if (L === "f") r = exact(v, prec);
            else if (L === "e") r = sci(v, prec);
            else if (L === "g") {
              const P = prec || 1,
                X = v ? +sci(v, P - 1).split("e")[1] : 0;
              r = X < -4 || X >= P ? sci(v, P - 1) : exact(v, P - 1 - X);
              if (!fl.includes("#"))
                r = r.replace(/^(\d+)(\.\d*?)0*(e.*)?$/, (_, a, b, e) => a + (b === "." ? "" : b) + (e || ""));
            } else {
              let e = 0;
              if (v && v < 2 ** -1022) {
                v = v * 2 ** 1000 * 2 ** 22;
                e = -1022;
              } else if (v) {
                while (v >= 2) {
                  v /= 2;
                  e++;
                }
                while (v < 1) {
                  v *= 2;
                  e--;
                }
              }
              if (prec >= 0 && prec < 13) v = even(v * 16 ** prec) / 16 ** prec;
              const [w, f = ""] = v.toString(16).split(".");
              sg += "0x";
              r = w + (prec > 0 || f ? "." + f.padEnd(prec, "0") : "") + "p" + (e < 0 ? "" : "+") + e;
            }
            if (fl.includes("#") && !r.includes(".")) r = r.replace(/(?=[ep][-+]|$)/, ".");
          }
          if (c < "a") r = r.toUpperCase();
        } else if (c === "n") {
          {
            const a = next(pos).v;
            SV.i4(typeof a === "bigint" ? np(a) : a, o.length);
          }
          continue;
        } else if (c === "m") r = ERR[LD.i4(errnoP)] || "Success";
        else {
          o += all;
          continue;
        }
        const n = w - sg.length - r.length;
        o +=
          n <= 0
            ? sg + r
            : fl.includes("-")
              ? sg + r + " ".repeat(n)
              : z
                ? sg + "0".repeat(n) + r
                : " ".repeat(n) + sg + r;
        if (o.length > 1 << 24) throw new Limit("Stopped: the program printed too much at once.");
      }
      return unlatin(o + s.slice(p));
    }
    const ws = (c) => c === 32 || (c >= 9 && c <= 13);
    function scan(get, unget, f, args) {
      const s = latin(f);
      let k = 0,
        n = 0,
        got = 0,
        eof = false,
        i = 0;
      const rd = () => {
          const c = get();
          if (c >= 0) got++;
          else eof = true;
          return c;
        },
        bk = (c) => {
          if (c >= 0) {
            unget(c);
            got--;
          }
        },
        skip = () => {
          let c;
          do c = rd();
          while (ws(c));
          bk(c);
          return c;
        };
      while (i < s.length) {
        if (ws(s.charCodeAt(i))) {
          skip();
          i++;
          continue;
        }
        if (s[i] !== "%") {
          const c = rd();
          if (c !== s.charCodeAt(i)) {
            bk(c);
            return c < 0 && !n ? -1 : n;
          }
          i++;
          continue;
        }
        const m = /^%(\*)?(\d+)?(hh|h|ll|l|L|z|j|t)?(\[\^?\]?[^\]]*\]|[a-zA-Z%])/.exec(s.slice(i));
        if (!m) return n;
        i += m[0].length;
        const [, sup, wd, len, c] = m;
        let max = wd ? +wd : Infinity;
        if (c === "%") {
          skip();
          const x = rd();
          if (x !== 37) {
            bk(x);
            return x < 0 && !n ? -1 : n;
          }
          continue;
        }
        if (c === "n") {
          SV.i4(args[k++].v, got);
          continue;
        }
        if (c !== "c" && c[0] !== "[") if (skip() < 0) return n || -1;
        let b = [],
          x;
        const need = () => {
          const a = args[k++];
          if (!a) throw new Fault("SIGSEGV", "scanf: the format needs more arguments than it was given.");
          if (a.t.k !== "ptr")
            throw new Fault(
              "SIGSEGV",
              "scanf was given the value of a variable, but it needs the address, to know where to store. Put & in front of the name.",
            );
          return typeof a.v === "bigint" ? Number(a.v) : a.v;
        };
        if (c === "c" || c === "s" || c[0] === "[") {
          if (c === "c" && !wd) max = 1;
          let set = null;
          if (c[0] === "[") {
            const neg = c[1] === "^",
              q = c.slice(neg ? 2 : 1, -1),
              h = new Set();
            for (let j = 0; j < q.length; j++)
              if (q[j + 1] === "-" && j + 2 < q.length) {
                for (let y = q.charCodeAt(j); y <= q.charCodeAt(j + 2); y++) h.add(y);
                j += 2;
              } else h.add(q.charCodeAt(j));
            set = (y) => h.has(y) !== neg;
          }
          while (b.length < max) {
            x = rd();
            if (x < 0) break;
            if ((c === "s" && ws(x)) || (set && !set(x))) {
              bk(x);
              break;
            }
            b.push(x);
          }
          if (!b.length) return eof && !n ? -1 : n;
          if (!sup) {
            const p = need();
            if (c === "c") putBytes(p, { d: Uint8Array.from(b), s: new Uint8Array(b.length).fill(1) });
            else wstr(p, b);
            n++;
          }
          continue;
        }
        let str = "";
        const fl = /[fFeEgGa]/.test(c),
          ok = fl
            ? /^[-+]?(\d*\.?\d*(e[-+]?\d*)?|0x[\da-f]*\.?[\da-f]*(p[-+]?\d*)?|i(n(f(i(n(i(ty?)?)?)?)?)?)?|n(a(n)?)?)$/i
            : /[xXp]/.test(c)
              ? /^[-+]?(0?|0[xX][\da-fA-F]*|[\da-fA-F]+)$/
              : c === "i"
                ? /^[-+]?(0?|0[xX][\da-fA-F]*|\d+)$/
                : c === "o"
                  ? /^[-+]?[0-7]*$/
                  : /^[-+]?\d*$/;
        while (str.length < max) {
          x = rd();
          if (x < 0) break;
          if (!ok.test(str + String.fromCharCode(x))) {
            bk(x);
            break;
          }
          str += String.fromCharCode(x);
        }
        if (fl ? !/\d|inf(inity)?$|nan/i.test(str) : !/[\da-fA-F]/.test(str)) return eof && !str && !n ? -1 : n;
        if (sup) continue;
        const p = need();
        if (fl) {
          const m = flt(str);
          if (!m || (/^[-+]?0x$/i.test(str) && max > str.length)) return n;
          const v = toF(m);
          len === "l" ? SV.f8(p, v) : len === "L" ? SV.f16(p, v) : SV.f4(p, v);
        } else {
          const v = fit64(toInt(str, /[xXp]/.test(c) ? 16 : c === "o" ? 8 : c === "i" ? 0 : 10).v, /[uxXop]/.test(c));
          const B = len === "hh" ? 1 : len === "h" ? 2 : len || c === "p" ? 8 : 4;
          B === 8 ? SV.u8(p, BigInt.asUintN(64, v)) : SV["u" + B](p, Number(BigInt.asUintN(B * 8, v)));
        }
        n++;
      }
      return n;
    }
    /* what strtol and strtoul make of a number that is too large: the largest one they have */
    const fit64 = (v, u) => {
      const hi = u ? (1n << 64n) - 1n : (1n << 63n) - 1n,
        lo = u ? -hi : -(1n << 63n),
        r = v > hi ? hi : v < lo ? (u ? hi : lo) : v;
      if (r !== v) SV.i4(errnoP, 34);
      return u ? BigInt.asUintN(64, r) : r;
    };
    const flt = (s) =>
        /^\s*[-+]?(0x([\da-f]+\.?[\da-f]*|\.[\da-f]+)(p[-+]?\d+)?|\d+\.?\d*(e[-+]?\d+)?|\.\d+(e[-+]?\d+)?|inf(inity)?|nan)/i.exec(
          s,
        ),
      toF = (m) => {
        const s = m[0].trim(),
          neg = s[0] === "-",
          x = /^[-+]?0x([\da-f]*)\.?([\da-f]*)(?:p([-+]?\d+))?$/i.exec(s);
        if (/inf/i.test(s)) return neg ? -Infinity : Infinity;
        if (!x) return Number(s);
        const v = Number(BigInt("0x" + (x[1] + x[2]))) * 2 ** (+(x[3] || 0) - 4 * x[2].length);
        return neg ? -v : v;
      };
    function toInt(s, base) {
      const m = /^\s*([-+]?)(0[xX](?=[\da-fA-F]))?/.exec(s);
      let k = m[0].length;
      if (m[2] && base !== 16 && base !== 0) k -= 2;
      if (!base) base = m[2] ? 16 : s[k] === "0" ? 8 : 10;
      let v = 0n,
        st = k;
      for (; k < s.length; k++) {
        const d = parseInt(s[k], 36);
        if (!(d < base)) break;
        v = v * BigInt(base) + BigInt(d);
      }
      if (k === st) return { v: 0n, n: 0 };
      return { v: m[1] === "-" ? -v : v, n: k };
    }
    let cwd = "/home/user";
    const FB = 0x7ffff7e1b000,
      disk = new Map(), // files, by their full path
      dirs = new Set(["/", "/home", "/home/user", "/tmp"]),
      up = (n) => n.slice(0, n.lastIndexOf("/")) || "/",
      where = (path) => {
        const n = typeof path === "string" ? path : latin(path),
          o = [];
        for (const x of ((n[0] === "/" ? "" : cwd + "/") + n).split("/"))
          if (x === "..") o.pop();
          else if (x && x !== ".") o.push(x);
        return "/" + o.join("/");
      },
      fhs = [
        { f: { d: input, n: input.length }, p: 0, r: 1, keys: 1 },
        { std: 1, w: 1 },
        { std: 1, w: 1 },
      ];
    const fh = (p, w) => {
      const h = fhs[(p - FB) / 256];
      if (!h)
        throw new Fault(
          "SIGSEGV",
          p
            ? "This FILE pointer is not valid. It was closed or never opened."
            : "This FILE pointer is NULL. fopen failed or was never checked.",
        );
      return h;
    };
    const outOfInput = () => {
      if (open) throw new Wait();
      starved = true;
    };
    /* a stream is used the wrong way round: real C returns an error that few programs look at */
    const wrongWay = (h, w) => {
      h.err = true;
      SV.i4(errnoP, 9);
      note(
        w
          ? `This file was opened${h.m ? ` with "${h.m}", which is` : ""} for reading only, so nothing was written.`
          : `This file was opened${h.m ? ` with "${h.m}", which is` : ""} for writing only, so nothing can be read from it.`,
        "way" + w,
      );
      return -1;
    };
    /* nothing more comes from this pipe */
    const dry = (h) => {
      if (h.pipe && fhs.some((x) => x && x.f === h.f && x.w))
        throw new Limit(
          "Stopped: this read waits for data from a pipe that is still open for writing, and nothing will write to it. Close the writing end first.",
        );
    };
    const getc = (p = FB) => {
        const h = fh(p);
        if (!h.r) return wrongWay(h, false);
        if (h.p < h.f.n) {
          if (h.keys) heard(h.p + 1);
          return h.f.d[h.p++];
        }
        if (h.keys) outOfInput();
        dry(h);
        h.eof = true;
        return -1;
      },
      ungetc = (p = FB) => {
        const h = fh(p);
        if (h.p) {
          h.p--;
          h.eof = false;
        }
      };
    const fout = (p, b) => {
      const h = fh(p);
      if (h.std) return (write(b), true);
      if (!h.w) return (wrongWay(h, true), false);
      const f = h.f,
        o = h.a ? f.n : h.p;
      if (o + b.length > f.d.length) {
        const d = new Uint8Array((o + b.length) * 2);
        d.set(f.d);
        f.d = d;
      }
      f.d.set(b, o);
      f.n = Math.max(f.n, o + b.length);
      h.p = o + b.length;
      return true;
    };
    const cmpb = (a, b, n, z, lc) => {
      for (let k = 0; k < n; k++) {
        let x = LD.u1(a + k),
          y = LD.u1(b + k);
        if (lc) {
          x = x > 64 && x < 91 ? x + 32 : x;
          y = y > 64 && y < 91 ? y + 32 : y;
        }
        if (x !== y) return x < y ? -1 : 1;
        if (z && !x) return 0;
      }
      return 0;
    };
    const copy = (d, s, n, text) => {
      if (n) {
        const b = getBytes(s, n);
        room(d, n, text);
        putBytes(d, b);
      }
      return d;
    };
    let seed = null;
    const srand = (s) => {
        const r = [s || 1];
        for (let k = 1; k < 31; k++) {
          let w = 16807 * (r[k - 1] % 127773) - 2836 * Math.trunc(r[k - 1] / 127773);
          if (w < 0) w += 2147483647;
          r[k] = w;
        }
        for (let k = 31; k < 34; k++) r[k] = r[k - 31];
        for (let k = 34; k < 344; k++) r[k] = (r[k - 31] + r[k - 3]) | 0;
        seed = r.slice(-31);
      },
      rand = () => {
        if (!seed) srand(1);
        const v = (seed[0] + seed[28]) | 0;
        seed.push(v);
        seed.shift();
        return v >>> 1;
      };
    const callCb = (p, a) => {
      const g = byAddr.get(p);
      if (!g) throw new Fault("SIGSEGV", `The callback pointer ${hex(p)} is not a function.`);
      return invoke(g, a);
    };
    function msort(b, n, z, f, more = []) {
      if (n < 2) return;
      const n1 = n >> 1;
      msort(b, n1, z, f, more);
      msort(b + n1 * z, n - n1, z, f, more);
      const o = [];
      let x = b,
        y = b + n1 * z,
        l = n1,
        r = n - n1;
      while (l && r) {
        if (callCb(f, [x, y, ...more]) <= 0) {
          o.push(getBytes(x, z));
          x += z;
          l--;
        } else {
          o.push(getBytes(y, z));
          y += z;
          r--;
        }
      }
      while (l--) {
        o.push(getBytes(x, z));
        x += z;
      }
      o.forEach((q, k) => putBytes(b + k * z, q));
    }
    let tokp = 0;
    const strtok = (s, d, sv) => {
      let p = s || sv.get();
      if (!p) return 0;
      const h = new Set(cstr(d));
      while (LD.u1(p) && h.has(LD.u1(p))) p++;
      if (!LD.u1(p)) {
        sv.set(p);
        return 0;
      }
      const st = p;
      while (LD.u1(p) && !h.has(LD.u1(p))) p++;
      if (LD.u1(p)) {
        SV.u1(p, 0);
        sv.set(p + 1);
      } else sv.set(p);
      return st;
    };
    const cp = ptr(T.char),
      vp = ptr(T.void),
      ccp = ptr(konst(T.char)),
      cvp = ptr(konst(T.void)),
      I = T.int,
      Z = T.ulong,
      D = T.double,
      V = T.void,
      FL = ptr(FILE),
      VA = ptr(VAT),
      cb = ptr({ k: "func", s: 1, al: 1, r: I, ps: [{ t: cvp }, { t: cvp }], va: false });
    const BI = {},
      bi = (n, r, ps, f, va) => {
        BI[n] = { r, ps, f, va };
      },
      N = Number,
      big = BigInt,
      va2 = (a) => {
        const x = vaOf(a.v),
          r = x.a.slice(x.i);
        return r;
      };
    const snp = (p, n, b) => {
        allow("snprintf", p, n, Math.min(b.length + 1, n), true);
        if (n > 0) wstr(p, b.subarray(0, Math.min(b.length, n - 1)));
        return b.length;
      },
      OUT = FB + 256,
      put = (p, b) => (fout(p, b) ? b.length : -1),
      pr = (b) => put(OUT, b);
    bi("printf", I, [ccp], (a) => pr(format(S(a[0]), a.slice(1))), 1);
    bi("fprintf", I, [FL, ccp], (a) => put(a[0].v, format(S(a[1]), a.slice(2), 4)), 1);
    bi(
      "sprintf",
      I,
      [cp, ccp],
      (a) => {
        const b = format(S(a[1]), a.slice(2), 4);
        wstr(a[0].v, b);
        return b.length;
      },
      1,
    );
    bi("snprintf", I, [cp, Z, ccp], (a) => snp(a[0].v, N(a[1].v), format(S(a[2]), a.slice(3), 3)), 1);
    bi("vprintf", I, [ccp, VA], (a) => pr(format(S(a[0]), va2(a[1]))));
    bi("vfprintf", I, [FL, ccp, VA], (a) => put(a[0].v, format(S(a[1]), va2(a[2]))));
    bi(
      "dprintf",
      I,
      [I, ccp],
      (a) => (fhs[a[0].v] ? put(FB + 256 * a[0].v, format(S(a[1]), a.slice(2), 4)) : fail(9)),
      1,
    );
    for (const n of ["asprintf", "vasprintf"])
      bi(
        n,
        I,
        n[0] === "v" ? [ptr(cp), ccp, VA] : [ptr(cp), ccp],
        (a) => {
          const b = format(S(a[1]), n[0] === "v" ? va2(a[2]) : a.slice(2), 4),
            p = malloc(b.length + 1);
          wstr(p, b);
          SV.p(a[0].v, p);
          return b.length;
        },
        n[0] !== "v",
      );
    bi("vsprintf", I, [cp, ccp, VA], (a) => {
      const b = format(S(a[1]), va2(a[2]));
      wstr(a[0].v, b);
      return b.length;
    });
    bi("vsnprintf", I, [cp, Z, ccp, VA], (a) => snp(a[0].v, N(a[1].v), format(S(a[2]), va2(a[3]))));
    /* scanf and its relatives: from the keyboard, a stream or a string, with a list of arguments or a va_list */
    const reader = (from) => {
      if (from.t.t.s !== 1) return [() => getc(from.v), () => ungetc(from.v)];
      const s = S(from);
      let k = 0;
      return [() => (k < s.length ? s[k++] : -1), () => k--];
    };
    for (const [n, from] of [
      ["scanf", null],
      ["fscanf", FL],
      ["sscanf", ccp],
    ]) {
      const k = from ? 1 : 0,
        src = (a) => (from ? { t: from, v: a[0].v } : { t: FL, v: FB }),
        ps = from ? [from, ccp] : [ccp];
      bi(n, I, ps, (a) => scan(...reader(src(a)), S(a[k]), a.slice(k + 1)), 1);
      bi("v" + n, I, [...ps, VA], (a) => scan(...reader(src(a)), S(a[k]), va2(a[k + 1])));
    }
    bi("puts", I, [ccp], (a) => {
      const s = S(a[0]);
      fout(OUT, s);
      return fout(OUT, [10]) ? s.length + 1 : -1;
    });
    bi("putchar", I, [I], (a) => (fout(OUT, [a[0].v & 255]) ? a[0].v & 255 : -1));
    for (const n of ["putc", "fputc"]) bi(n, I, [I, FL], (a) => (fout(a[1].v, [a[0].v & 255]) ? a[0].v & 255 : -1));
    bi("fputs", I, [ccp, FL], (a) => (fout(a[1].v, S(a[0])) ? 1 : -1));
    bi("getchar", I, [], () => getc());
    for (const n of ["getc", "fgetc"]) bi(n, I, [FL], (a) => getc(a[0].v));
    bi("ungetc", I, [I, FL], (a) => {
      if (a[0].v >= 0) ungetc(a[1].v);
      return a[0].v;
    });
    const line = (n, p, stop = 10) => {
      const b = [];
      while (b.length < n) {
        const c = getc(p);
        if (c < 0) break;
        b.push(c);
        if (c === stop) break;
      }
      return b;
    };
    bi("fgets", cp, [cp, I, FL], (a) => {
      const b = line(a[1].v - 1, a[2].v);
      allow("fgets", a[0].v, a[1].v, b.length + 1, true);
      if (!b.length) return 0;
      wstr(a[0].v, b);
      return a[0].v;
    });
    bi("gets", cp, [cp], (a) => {
      const b = line(Infinity);
      if (!b.length) return 0;
      if (b.at(-1) === 10) b.pop();
      wstr(a[0].v, b);
      return a[0].v;
    });
    const readLine = (a, stop) => {
      const b = line(Infinity, a.at(-1).v, stop);
      if (!b.length) return -1n;
      let p = LD.p(a[0].v),
        n = p ? N(LD.u8(a[1].v)) : 0;
      if (n < b.length + 1) {
        n = Math.max(120, b.length + 1);
        p = realloc(p, n);
        SV.p(a[0].v, p);
        SV.u8(a[1].v, big(n));
      }
      wstr(p, b);
      return big(b.length);
    };
    bi("getline", T.long, [ptr(cp), ptr(Z), FL], (a) => readLine(a, 10));
    bi("getdelim", T.long, [ptr(cp), ptr(Z), I, FL], (a) => readLine(a, a[2].v));
    const take = (p, n) => {
      const h = fh(p);
      if (!h.r) return (wrongWay(h, false), new Uint8Array(0));
      const b = h.f.d.slice(h.p, Math.min(h.f.n, h.p + n));
      if (h.keys) heard(h.p + b.length);
      if (b.length < n) {
        if (h.keys) outOfInput();
        if (!b.length) dry(h);
        h.eof = true;
      }
      h.p += b.length;
      return b;
    };
    bi("fflush", I, [FL], () => 0);
    bi("setbuf", V, [FL, cp], () => 0);
    bi("setvbuf", I, [FL, cp, I, Z], () => 0);
    bi("feof", I, [FL], (a) => (fh(a[0].v).eof ? 1 : 0));
    const openAs = (path, m) => {
        const n = where(path);
        let f = disk.get(n);
        if (dirs.has(n)) return fail(21);
        if (m[0] === "r" && !f) return fail(2);
        if (!f && !dirs.has(up(n))) return fail(2);
        if (!f || m[0] === "w") disk.set(n, (f = { d: new Uint8Array(64), n: 0 }));
        return stream(f, m);
      },
      stream = (f, m) => ({
        f,
        m,
        p: m[0] === "a" && !m.includes("+") ? f.n : 0,
        r: m[0] === "r" || m.includes("+"),
        w: m[0] !== "r" || m.includes("+"),
        a: m[0] === "a",
      });
    bi("fopen", FL, [ccp, ccp], (a) => {
      const h = openAs(S(a[0]), latin(S(a[1])));
      return h === -1 ? 0 : FB + 256 * slotFor(h);
    });
    bi("freopen", FL, [ccp, ccp, FL], (a) => {
      fh(a[2].v);
      const i = (a[2].v - FB) / 256,
        h = a[0].v ? openAs(S(a[0]), latin(S(a[1]))) : fhs[i];
      fhs[i] = h === -1 ? null : h;
      return h === -1 ? 0 : a[2].v;
    });
    bi("fdopen", FL, [I, ccp], (a) => (fhs[a[0].v] ? FB + 256 * a[0].v : (fail(9), 0)));
    bi("tmpfile", FL, [], () => FB + 256 * slotFor(stream({ d: new Uint8Array(64), n: 0 }, "w+")));
    let temps = 0;
    const tempName = () => "file" + (0x41a7 * ++temps).toString(36).padStart(6, "0").toUpperCase();
    bi("tmpnam", cp, [cp], (a) => {
      const b = bytes("/tmp/" + tempName()),
        p = a[0].v || dataAlloc(20, 1);
      wstr(p, b);
      return p;
    });
    bi("mkstemp", I, [cp], (a) => {
      const n = latin(S(a[0]));
      if (!n.endsWith("XXXXXX")) return fail(22);
      const name = n.slice(0, -6) + tempName().slice(-6);
      wstr(a[0].v, bytes(name));
      return openFd(bytes(name), 194);
    });
    bi("fclose", I, [FL], (a) => {
      fh(a[0].v);
      fhs[(a[0].v - FB) / 256] = null;
      return 0;
    });
    bi("fseek", I, [FL, T.long, I], (a) => {
      const h = fh(a[0].v);
      if (h.std) return -1;
      const p = N(a[1].v) + [0, h.p, h.f.n][a[2].v];
      if (!(p >= 0)) return -1;
      h.p = p;
      h.eof = false;
      return 0;
    });
    bi("fgetpos", I, [FL, vp], (a) => (SV.i8(a[1].v, big(fh(a[0].v).p ?? 0)), SV.i8(a[1].v + 8, 0n), 0));
    bi("fsetpos", I, [FL, vp], (a) => {
      const h = fh(a[0].v);
      h.p = N(LD.i8(a[1].v));
      h.eof = false;
      return 0;
    });
    bi("clearerr", V, [FL], (a) => {
      const h = fh(a[0].v);
      h.eof = h.err = false;
      return 0;
    });
    bi("ftell", T.long, [FL], (a) => big(fh(a[0].v).p ?? -1));
    bi("rewind", V, [FL], (a) => {
      const h = fh(a[0].v);
      h.p = 0;
      h.eof = h.err = false;
      return 0;
    });
    const erase = (path, dir) => {
      const n = where(path);
      if (dirs.has(n)) {
        if (!dir) return fail(21);
        if ([...disk.keys(), ...dirs].some((x) => x !== n && up(x) === n)) return fail(39);
        dirs.delete(n);
        return 0;
      }
      return disk.has(n) ? (dir === 1 ? fail(20) : (disk.delete(n), 0)) : fail(2);
    };
    bi("remove", I, [ccp], (a) => erase(S(a[0]), 2));
    bi("rmdir", I, [ccp], (a) => erase(S(a[0]), 1));
    bi("rename", I, [ccp, ccp], (a) => {
      const x = where(S(a[0])),
        y = where(S(a[1]));
      if (dirs.has(x)) {
        for (const d of [...dirs])
          if (d === x || d.startsWith(x + "/")) (dirs.delete(d), dirs.add(y + d.slice(x.length)));
        for (const [k, f] of [...disk]) if (k.startsWith(x + "/")) (disk.delete(k), disk.set(y + k.slice(x.length), f));
        return 0;
      }
      if (!disk.has(x) || !dirs.has(up(y))) return fail(2);
      const f = disk.get(x);
      disk.delete(x);
      disk.set(y, f);
      return 0;
    });
    bi("ferror", I, [FL], (a) => (fh(a[0].v).err ? 1 : 0));
    bi(
      "perror",
      V,
      [ccp],
      (a) => (fout(FB + 512, S(a[0])), fout(FB + 512, bytes(": " + (ERR[LD.i4(errnoP)] || "Success") + "\n")), 0),
    );
    bi("fwrite", Z, [cvp, Z, Z, FL], (a) => {
      const n = N(a[1].v * a[2].v);
      return !n || fout(a[3].v, getBytes(a[0].v, n).d) ? a[2].v : 0n;
    });
    /* n bytes were asked for at p, and b is what came */
    const arrive = (what, p, n, b) => {
      allow(what, p, n, b.length);
      if (!b.length) return;
      room(p, b.length);
      putBytes(p, { d: b, s: new Uint8Array(b.length).fill(1) });
    };
    bi("fread", Z, [vp, Z, Z, FL], (a) => {
      const z = N(a[1].v),
        n = z * N(a[2].v),
        b = take(a[3].v, n);
      arrive("fread", a[0].v, n, b);
      return big(z ? Math.floor(b.length / z) : 0);
    });
    bi("write", T.long, [I, cvp, Z], (a) => {
      const n = N(a[2].v),
        h = fhs[a[0].v];
      if (!h || (a[0].v && !h.std && !h.w)) return big(fail(9));
      if (n) h.w ? fout(FB + 256 * a[0].v, getBytes(a[1].v, n).d) : write(getBytes(a[1].v, n).d); // writing to 0 also reaches the terminal
      return a[2].v;
    });
    bi("read", T.long, [I, vp, Z], (a) => {
      if (a[0].v > 2) {
        const h = fhs[a[0].v];
        if (!h?.r) return big(fail(9));
        const b = take(FB + 256 * a[0].v, N(a[2].v));
        arrive("read", a[1].v, N(a[2].v), b);
        return big(b.length);
      }
      if (a[0].v < 0) return big(fail(9)); // reading from 1 or 2 also reaches the keyboard, as in a terminal
      const h = fhs[0];
      if (!h) return big(fail(9));
      const nl = h.f.d.indexOf(10, h.p),
        rest = (nl < 0 ? h.f.n : nl + 1) - h.p; // like a keyboard, read() gives one line at a time
      const b = take(FB, rest > 0 ? Math.min(N(a[2].v), rest) : N(a[2].v));
      arrive("read", a[1].v, N(a[2].v), b);
      return big(b.length);
    });
    bi("getpid", I, [], () => 4242);
    bi("getppid", I, [], () => 4241);
    for (const n of ["getuid", "geteuid", "getgid", "getegid"]) bi(n, T.uint, [], () => 1000);
    for (const n of ["setuid", "seteuid", "setgid", "setegid"]) bi(n, I, [T.uint], () => 0);
    for (const n of ["setreuid", "setregid"]) bi(n, I, [T.uint, T.uint], () => 0);
    for (const n of ["setresuid", "setresgid"]) bi(n, I, [T.uint, T.uint, T.uint], () => 0);
    /* Other programs cannot be started here. These say what would have been started, which is what matters in an exploit exercise. */
    const start = (words) => write(enc.encode(`[would run: ${words.join(" ")}]\n`)),
      replaced = (n, words) => {
        start(words);
        gone = `${n}() replaces a program with another one, so this program ends here.`;
        throw new Exit(0);
      },
      argv = (p) => {
        const out = [];
        for (let i = 0; p && i < 64; i++) {
          const q = N(LD.u8(p + 8 * i));
          if (!q) break;
          out.push(latin(cstr(q)));
        }
        return out;
      },
      vexec = (n) => (a) => replaced(n, [latin(S(a[0])), ...argv(a[1].v).slice(1)]),
      lexec = (n) => (a) => {
        const end = a.findIndex((x, i) => i > 1 && !N(x.v));
        replaced(n, [latin(S(a[0])), ...a.slice(2, end < 0 ? a.length : end).map((x) => latin(S(x)))]);
      };
    bi("system", I, [ccp], (a) => {
      if (!a[0].v) return 1;
      start([latin(S(a[0]))]);
      return 0;
    });
    bi("execve", I, [ccp, ptr(cp), ptr(cp)], vexec("execve"));
    for (const n of ["execv", "execvp"]) bi(n, I, [ccp, ptr(cp)], vexec(n));
    for (const n of ["execl", "execlp", "execle"]) bi(n, I, [ccp, ccp], lexec(n), 1);
    bi("malloc", vp, [Z], (a) => malloc(N(a[0].v)));
    bi("calloc", vp, [Z, Z], (a) => calloc(N(a[0].v * a[1].v)));
    bi("realloc", vp, [vp, Z], (a) => realloc(a[0].v, N(a[1].v)));
    bi("free", V, [vp], (a) => (free(a[0].v), 0));
    for (const n of ["aligned_alloc", "memalign"]) bi(n, vp, [Z, Z], (a) => aligned8(N(a[0].v), N(a[1].v)));
    bi("valloc", vp, [Z], (a) => aligned8(4096, N(a[0].v)));
    /* memory at the end of the heap, straight from the system */
    const NOWHERE = 18446744073709551615n;
    bi("sbrk", vp, [T.long], (a) => {
      const n = N(a[0].v),
        p = MEM.sbrk(n);
      if (!p) return (nomem(), NOWHERE);
      if (n > 0) {
        HEAP.k.fill(1, p - HEAP.b, p - HEAP.b + n);
        zero(p, n);
        const b = blocks.findLast((b) => b.map === "sbrk" && !b.st && b.p + b.n === p);
        if (b) b.n += n;
        else blocks.push({ id: blocks.length, p, n, st: 0, sz: n, map: "sbrk" });
      } else if (n < 0)
        for (const b of blocks) {
          if (b.map !== "sbrk" || b.st || b.p + b.n <= p + n) continue;
          b.n = p + n - b.p;
          if (b.n <= 0) b.st = 2;
        }
      return p;
    });
    bi("brk", I, [vp], (a) => (BI.sbrk.f([{ v: big(a[0].v - MEM.sbrk(0)) }]) === NOWHERE ? -1 : 0));
    bi("malloc_usable_size", Z, [vp], (a) => {
      if (!a[0].v) return 0n;
      return big(heapDo(() => PT.usable(a[0].v), a[0].v));
    });
    bi("alloca", vp, [Z], (a) => {
      if (!pushBy(N(a[0].v))) throw new Fault("SIGSEGV", "Stack overflow.");
      return SP;
    });
    bi("fileno", I, [FL], (a) => (fh(a[0].v), (a[0].v - FB) / 256));
    bi("exit", V, [I], (a) => {
      goodbye();
      throw new Exit(a[0].v & 255);
    });
    for (const n of ["_exit", "_Exit"])
      bi(n, V, [I], (a) => {
        throw new Exit(a[0].v & 255);
      });
    const quick = [];
    bi("at_quick_exit", I, [ptr({ k: "func", s: 1, al: 1, r: V, ps: [], va: false })], (a) => (quick.push(a[0].v), 0));
    bi("quick_exit", V, [I], (a) => {
      while (quick.length) callCb(quick.pop(), []);
      throw new Exit(a[0].v & 255);
    });
    bi("abort", V, [], () => {
      throw new Fault("SIGABRT", "The program called abort().");
    });
    bi("__assert_fail", V, [ccp, I], (a) => {
      throw new Fault("SIGABRT", `Assertion failed: ${latin(S(a[0]))}`);
    });
    bi("atoi", I, [ccp], (a) => N(big.asIntN(32, fit64(toInt(latin(S(a[0])), 10).v))));
    for (const n of ["atol", "atoll"]) bi(n, T.long, [ccp], (a) => fit64(toInt(latin(S(a[0])), 10).v));
    bi("atof", D, [ccp], (a) => {
      const m = flt(latin(S(a[0])));
      return m ? toF(m) : 0;
    });
    for (const [n, t] of [
      ["strtod", D],
      ["strtof", T.float],
      ["strtold", T.ldouble],
    ])
      bi(n, t, [ccp, ptr(cp)], (a) => {
        const m = flt(latin(S(a[0])));
        if (a[1].v) SV.p(a[1].v, a[0].v + (m ? m[0].length : 0));
        const v = m ? toF(m) : 0;
        return t === T.float ? Math.fround(v) : v;
      });
    for (const [n, t, u] of [
      ["strtol", T.long],
      ["strtoll", T.llong],
      ["strtoul", Z, 1],
      ["strtoull", T.ullong, 1],
      ["strtoimax", T.long],
      ["strtoumax", Z, 1],
    ])
      bi(n, t, [ccp, ptr(cp), I], (a) => {
        const { v, n } = toInt(latin(S(a[0])), a[2].v);
        if (a[1].v) SV.p(a[1].v, a[0].v + n);
        return fit64(v, u);
      });
    bi("rand", I, [], rand);
    bi("random", T.long, [], () => BigInt(rand()));
    bi("srandom", V, [T.uint], (a) => (srand(a[0].v | 0), 0));
    bi("srand", V, [T.uint], (a) => (srand(a[0].v | 0), 0));
    bi("abs", I, [I], (a) => Math.abs(a[0].v) | 0);
    for (const n of ["labs", "llabs"]) bi(n, T.long, [T.long], (a) => (a[0].v < 0n ? big.asIntN(64, -a[0].v) : a[0].v));
    bi("qsort", V, [vp, Z, Z, cb], (a) => (msort(a[0].v, N(a[1].v), N(a[2].v), a[3].v), 0));
    bi(
      "qsort_r",
      V,
      [vp, Z, Z, ptr({ k: "func", s: 1, al: 1, r: I, ps: [{ t: cvp }, { t: cvp }, { t: vp }], va: false }), vp],
      (a) => (msort(a[0].v, N(a[1].v), N(a[2].v), a[3].v, [a[4].v]), 0),
    );
    bi("bsearch", vp, [cvp, cvp, Z, Z, cb], (a) => {
      let l = 0,
        h = N(a[2].v);
      const z = N(a[3].v);
      while (l < h) {
        const m = (l + h) >> 1,
          p = a[1].v + m * z,
          c = callCb(a[4].v, [a[0].v, p]);
        if (!c) return p;
        if (c < 0) h = m;
        else l = m + 1;
      }
      return 0;
    });
    bi("strlen", Z, [ccp], (a) => big(S(a[0]).length));
    bi("strnlen", Z, [ccp, Z], (a) => {
      let n = 0;
      const m = N(a[1].v);
      while (n < m && LD.u1(a[0].v + n)) n++;
      return big(n);
    });
    bi("strcpy", cp, [cp, ccp], (a) => {
      const n = S(a[1]).length + 1;
      apart("strcpy", a[0].v, a[1].v, n);
      return copy(a[0].v, a[1].v, n, true);
    });
    bi("stpcpy", cp, [cp, ccp], (a) => {
      const n = S(a[1]).length;
      copy(a[0].v, a[1].v, n + 1, true);
      return a[0].v + n;
    });
    bi("strncpy", cp, [cp, ccp, Z], (a) => {
      const n = N(a[2].v);
      let k = 0;
      while (k < n && LD.u1(a[1].v + k)) k++;
      room(a[0].v, n, true);
      copy(a[0].v, a[1].v, k);
      zero(a[0].v + k, n - k);
      return a[0].v;
    });
    bi("strcat", cp, [cp, ccp], (a) => (copy(a[0].v + S(a[0]).length, a[1].v, S(a[1]).length + 1, true), a[0].v));
    bi("strncat", cp, [cp, ccp, Z], (a) => {
      const n = N(a[2].v);
      let k = 0;
      while (k < n && LD.u1(a[1].v + k)) k++;
      const e = a[0].v + S(a[0]).length;
      room(e, k + 1, true);
      copy(e, a[1].v, k);
      SV.u1(e + k, 0);
      return a[0].v;
    });
    bi("strcmp", I, [ccp, ccp], (a) => cmpb(a[0].v, a[1].v, Infinity, 1));
    bi("strncmp", I, [ccp, ccp, Z], (a) => cmpb(a[0].v, a[1].v, N(a[2].v), 1));
    bi("strcasecmp", I, [ccp, ccp], (a) => cmpb(a[0].v, a[1].v, Infinity, 1, 1));
    bi("strncasecmp", I, [ccp, ccp, Z], (a) => cmpb(a[0].v, a[1].v, N(a[2].v), 1, 1));
    bi("memcmp", I, [cvp, cvp, Z], (a) => cmpb(a[0].v, a[1].v, N(a[2].v)));
    bi("strchr", cp, [ccp, I], (a) => {
      const s = S(a[0]),
        c = a[1].v & 255,
        k = c ? s.indexOf(c) : s.length;
      return k < 0 ? 0 : a[0].v + k;
    });
    bi("strrchr", cp, [ccp, I], (a) => {
      const s = S(a[0]),
        c = a[1].v & 255,
        k = c ? s.lastIndexOf(c) : s.length;
      return k < 0 ? 0 : a[0].v + k;
    });
    bi("strstr", cp, [ccp, ccp], (a) => {
      const k = latin(S(a[0])).indexOf(latin(S(a[1])));
      return k < 0 ? 0 : a[0].v + k;
    });
    bi("strtok", cp, [cp, ccp], (a) => strtok(a[0].v, a[1].v, { get: () => tokp, set: (v) => (tokp = v) }));
    bi("strtok_r", cp, [cp, ccp, ptr(cp)], (a) =>
      strtok(a[0].v, a[1].v, { get: () => LD.p(a[2].v), set: (v) => SV.p(a[2].v, v) }),
    );
    bi("strdup", cp, [ccp], (a) => {
      const n = S(a[0]).length + 1;
      return copy(malloc(n), a[0].v, n);
    });
    bi("strndup", cp, [ccp, Z], (a) => {
      const m = N(a[1].v);
      let n = 0;
      while (n < m && LD.u1(a[0].v + n)) n++;
      const p = malloc(n + 1);
      copy(p, a[0].v, n);
      SV.u1(p + n, 0);
      return p;
    });
    bi("strspn", Z, [ccp, ccp], (a) => {
      const h = new Set(S(a[1])),
        s = S(a[0]);
      let k = 0;
      while (k < s.length && h.has(s[k])) k++;
      return big(k);
    });
    bi("strcspn", Z, [ccp, ccp], (a) => {
      const h = new Set(S(a[1])),
        s = S(a[0]);
      let k = 0;
      while (k < s.length && !h.has(s[k])) k++;
      return big(k);
    });
    bi("strpbrk", cp, [ccp, ccp], (a) => {
      const h = new Set(S(a[1])),
        k = S(a[0]).findIndex((c) => h.has(c));
      return k < 0 ? 0 : a[0].v + k;
    });
    const ERR = {
      0: "Success",
      1: "Operation not permitted",
      2: "No such file or directory",
      3: "No such process",
      4: "Interrupted system call",
      5: "Input/output error",
      7: "Argument list too long",
      9: "Bad file descriptor",
      11: "Resource temporarily unavailable",
      12: "Cannot allocate memory",
      13: "Permission denied",
      14: "Bad address",
      16: "Device or resource busy",
      17: "File exists",
      20: "Not a directory",
      25: "Inappropriate ioctl for device",
      39: "Directory not empty",
      21: "Is a directory",
      22: "Invalid argument",
      24: "Too many open files",
      28: "No space left on device",
      29: "Illegal seek",
      32: "Broken pipe",
      33: "Numerical argument out of domain",
      34: "Numerical result out of range",
    };
    bi("strerror", cp, [I], (a) => strAlloc([...bytes(ERR[a[0].v] || "Unknown error " + a[0].v)]));
    /* memcpy and strcpy may copy in any order, so real ones garble texts that overlap */
    const apart = (n, d, s, k) => {
      if (k && typeof d === "number" && typeof s === "number" && d !== s && d < s + k && s < d + k)
        note(
          `${n} was given two areas that overlap, which gives a different result on different machines. ${/^mem/.test(n) ? "Use memmove" : "Use memmove with the length"} when they can overlap.`,
          "overlap",
        );
    };
    bi(
      "memcpy",
      vp,
      [vp, cvp, Z],
      (a) => (apart("memcpy", a[0].v, a[1].v, N(a[2].v)), copy(a[0].v, a[1].v, N(a[2].v))),
    );
    bi("memmove", vp, [vp, cvp, Z], (a) => copy(a[0].v, a[1].v, N(a[2].v)));
    bi("memset", vp, [vp, I, Z], (a) => {
      const n = N(a[2].v);
      if (n) {
        room(a[0].v, n);
        const s = at(a[0].v, n, 1),
          o = a[0].v - s.b;
        s.u.fill(a[1].v & 255, o, o + n);
        touch(s, o, n);
      }
      return a[0].v;
    });
    bi("bzero", V, [vp, Z], (a) => (zero(a[0].v, N(a[1].v)), 0));
    BI.strcoll = BI.strcmp;
    BI.isascii = { r: I, ps: [I], f: (a) => (a[0].v >= 0 && a[0].v < 128 ? 1 : 0) };
    BI.toascii = { r: I, ps: [I], f: (a) => a[0].v & 127 };
    BI.imaxabs = BI.llabs;
    bi("strxfrm", Z, [cp, ccp, Z], (a) => {
      const b = S(a[1]);
      if (a[2].v) snp(a[0].v, N(a[2].v), b);
      return big(b.length);
    });
    bi("strlcpy", Z, [cp, ccp, Z], (a) => big(snp(a[0].v, N(a[2].v), S(a[1]))));
    bi("strlcat", Z, [cp, ccp, Z], (a) => {
      const n = Math.min(S(a[0]).length, N(a[2].v));
      return big(n + snp(a[0].v + n, N(a[2].v) - n, S(a[1])));
    });
    bi("stpncpy", cp, [cp, ccp, Z], (a) => (BI.strncpy.f(a), a[0].v + Math.min(S(a[1]).length, N(a[2].v))));
    bi("strchrnul", cp, [ccp, I], (a) => BI.strchr.f(a) || a[0].v + S(a[0]).length);
    bi("strcasestr", cp, [ccp, ccp], (a) => {
      const k = latin(S(a[0]))
        .toLowerCase()
        .indexOf(latin(S(a[1])).toLowerCase());
      return k < 0 ? 0 : a[0].v + k;
    });
    bi("strsep", cp, [ptr(cp), ccp], (a) => {
      const p = LD.p(a[0].v);
      if (!p) return 0;
      const h = new Set(S(a[1]));
      let q = p;
      while (LD.u1(q) && !h.has(LD.u1(q))) q++;
      if (LD.u1(q)) {
        SV.u1(q, 0);
        SV.p(a[0].v, q + 1);
      } else SV.p(a[0].v, 0);
      return p;
    });
    bi("memmem", vp, [cvp, Z, cvp, Z], (a) => {
      const k = latin(getBytes(a[0].v, N(a[1].v)).d).indexOf(latin(getBytes(a[2].v, N(a[3].v)).d));
      return k < 0 ? 0 : a[0].v + k;
    });
    bi("memrchr", vp, [cvp, I, Z], (a) => {
      for (let k = N(a[2].v) - 1; k >= 0; k--) if (LD.u1(a[0].v + k) === (a[1].v & 255)) return a[0].v + k;
      return 0;
    });
    const SIGS = {
      1: "Hangup",
      2: "Interrupt",
      3: "Quit",
      4: "Illegal instruction",
      5: "Trace/breakpoint trap",
      6: "Aborted",
      7: "Bus error",
      8: "Floating point exception",
      9: "Killed",
      10: "User defined signal 1",
      11: "Segmentation fault",
      12: "User defined signal 2",
      13: "Broken pipe",
      14: "Alarm clock",
      15: "Terminated",
      17: "Child exited",
      18: "Continued",
      19: "Stopped (signal)",
      20: "Stopped",
    };
    bi("strsignal", cp, [I], (a) => strAlloc([...bytes(SIGS[a[0].v] || "Unknown signal " + a[0].v)]));
    bi("basename", cp, [cp], (a) => {
      const s = a[0].v ? latin(S(a[0])) : "";
      if (!s) return strAlloc([46]);
      const e = s.replace(/\/+$/, "").length;
      if (!e) return a[0].v + s.length - 1;
      if (e < s.length) SV.u1(a[0].v + e, 0);
      return a[0].v + s.slice(0, e).lastIndexOf("/") + 1;
    });
    bi("dirname", cp, [cp], (a) => {
      const s = a[0].v ? latin(S(a[0])) : "",
        m = /^(.*?)\/+[^/]*\/*$/.exec(s.replace(/(.)\/+$/, "$1"));
      if (!m) return strAlloc([46]);
      SV.u1(a[0].v + (m[1].length || 1), 0);
      return a[0].v;
    });

    /* the environment: a few variables that most systems have, and those that the program sets */
    const env = new Map(
        Object.entries({
          HOME: "/home/user",
          USER: "user",
          PATH: "/usr/local/bin:/usr/bin:/bin",
          SHELL: "/bin/bash",
          TERM: "xterm-256color",
          LANG: "C.UTF-8",
        }),
      ),
      envAt = new Map(), // where the text of each one is
      setEnv = (n, v, over) => {
        if (!n || n.includes("=")) return fail(22);
        if (over || !env.has(n)) {
          env.set(n, v);
          envAt.delete(n);
        }
        return 0;
      };
    bi("getenv", cp, [ccp], (a) => {
      const n = latin(S(a[0]));
      if (!env.has(n)) return 0;
      if (!envAt.has(n)) {
        const b = bytes(env.get(n)),
          p = dataAlloc(b.length + 1, 1);
        wstr(p, b);
        envAt.set(n, p);
      }
      return envAt.get(n);
    });
    bi("setenv", I, [ccp, ccp, I], (a) => setEnv(latin(S(a[0])), latin(S(a[1])), a[2].v));
    bi("unsetenv", I, [ccp], (a) => (env.delete(latin(S(a[0]))), 0));
    bi("putenv", I, [cp], (a) => {
      const s = latin(S(a[0])),
        k = s.indexOf("=");
      return k < 0 ? (env.delete(s), 0) : setEnv(s.slice(0, k), s.slice(k + 1), 1);
    });

    /* random numbers that are the same as glibc's */
    bi("rand_r", I, [ptr(T.uint)], (a) => {
      let x = LD.u4(a[0].v),
        r = 0;
      for (const m of [2048, 1024, 1024]) {
        x = (Math.imul(x, 1103515245) + 12345) >>> 0;
        r = (r << 10) ^ (Math.floor(x / 65536) % m);
      }
      SV.u4(a[0].v, x);
      return r;
    });
    let x48 = 0n;
    const next48 = () => (x48 = (x48 * 0x5deece66dn + 11n) & 0xffffffffffffn);
    bi("srand48", V, [T.long], (a) => ((x48 = (big.asUintN(32, a[0].v) << 16n) + 0x330en), 0));
    bi("drand48", D, [], () => N(next48()) / 2 ** 48);
    bi("lrand48", T.long, [], () => next48() >> 17n);
    bi("mrand48", T.long, [], () => big.asIntN(32, next48() >> 16n));

    /* directories and what is known about a file */
    const now0 = () => big(clockNow()),
      fill = (p, n) => {
        const dir = dirs.has(n) || n?.dir,
          f = typeof n === "string" ? disk.get(n) : n.f;
        if (!dir && !f && !n.std && !n.keys) return fail(2);
        zero(p, 144);
        const size = dir ? 4096 : f && !n.keys ? f.n : 0;
        SV.u8(p + 8, dir ? 2n : 1000n + big([...disk.values()].indexOf(f) + 1));
        SV.u8(p + 16, dir ? 2n : 1n);
        SV.u4(p + 24, dir ? 0o40755 : n.std || n.keys ? 0o20620 : n.pipe ? 0o10600 : f.mode || 0o100644);
        SV.u4(p + 28, 1000);
        SV.u4(p + 32, 1000);
        SV.i8(p + 48, big(size));
        SV.i8(p + 56, 4096n);
        SV.i8(p + 64, big(Math.ceil(size / 4096) * 8));
        for (const o of [72, 88, 104]) SV.i8(p + o, now0());
        return 0;
      };
    for (const n of ["stat", "lstat"]) bi(n, I, [ccp, vp], (a) => fill(a[1].v, where(S(a[0]))));
    bi("fstat", I, [I, vp], (a) => (fhs[a[0].v] ? fill(a[1].v, fhs[a[0].v]) : fail(9)));
    bi("mkdir", I, [ccp, T.uint], (a) => {
      const n = where(S(a[0]));
      if (dirs.has(n) || disk.has(n)) return fail(17);
      if (!dirs.has(up(n))) return fail(2);
      dirs.add(n);
      return 0;
    });
    bi("chmod", I, [ccp, T.uint], (a) => {
      const f = disk.get(where(S(a[0])));
      if (f) f.mode = 0o100000 | a[1].v;
      return f || dirs.has(where(S(a[0]))) ? 0 : fail(2);
    });
    bi("umask", T.uint, [T.uint], () => 0o22);
    bi("chdir", I, [ccp], (a) => {
      const n = where(S(a[0]));
      if (!dirs.has(n)) return fail(disk.has(n) ? 20 : 2);
      cwd = n;
      return 0;
    });
    bi("getcwd", cp, [cp, Z], (a) => {
      const b = bytes(cwd);
      if (a[0].v && a[1].v <= b.length) return (fail(34), 0);
      const p = a[0].v || malloc(Math.max(N(a[1].v), b.length + 1));
      wstr(p, b);
      return p;
    });
    bi("ftruncate", I, [I, T.long], (a) => {
      const h = fhs[a[0].v],
        n = N(a[1].v);
      if (!h?.w || !h.f) return fail(h ? 22 : 9);
      const d = new Uint8Array(Math.max(64, n));
      d.set(h.f.d.subarray(0, Math.min(h.f.n, n)));
      h.f.d = d;
      h.f.n = n;
      return 0;
    });
    bi("fsync", I, [I], (a) => (fhs[a[0].v] ? 0 : fail(9)));
    bi("sysconf", T.long, [I], (a) => ({ 30: 4096n, 84: 1n, 83: 1n, 4: 1024n, 2: 100n })[a[0].v] ?? -1n);
    bi("gethostname", I, [cp, Z], (a) => (snp(a[0].v, N(a[1].v), bytes("stepframe")), 0));
    bi("ttyname", cp, [I], (a) => (a[0].v >= 0 && a[0].v < 3 ? strAlloc([...bytes("/dev/pts/0")]) : (fail(25), 0)));
    bi("pipe", I, [ptr(I)], (a) => {
      const f = { d: new Uint8Array(64), n: 0 },
        r = slotFor({ f, p: 0, r: true, pipe: 1 }),
        w = slotFor({ f, p: 0, w: true, a: true, pipe: 1 });
      SV.i4(a[0].v, r);
      SV.i4(a[0].v + 4, w);
      return 0;
    });
    const DB = 0x7ffff7e20000,
      open_ = []; // the directories being read
    let entry = 0; // where readdir puts what it found
    const listing = (p) => {
      const l = open_[(p - DB) / 256];
      if (!l)
        throw new Fault(
          "SIGSEGV",
          p
            ? "This DIR pointer is not valid. It was closed or never opened."
            : "This DIR pointer is NULL. opendir failed or was never checked.",
        );
      return l;
    };
    bi("opendir", vp, [ccp], (a) => {
      const n = where(S(a[0]));
      if (!dirs.has(n)) return (fail(disk.has(n) ? 20 : 2), 0);
      const names = [...dirs, ...disk.keys()].filter((x) => x !== n && up(x) === n);
      open_.push({
        i: 0,
        l: [".", "..", ...names.map((x) => x.slice(x.lastIndexOf("/") + 1))],
        dirs: new Set(names.filter((x) => dirs.has(x)).map((x) => x.slice(x.lastIndexOf("/") + 1))),
      });
      return DB + 256 * (open_.length - 1);
    });
    bi("readdir", vp, [vp], (a) => {
      const l = listing(a[0].v);
      if (l.i >= l.l.length) return 0;
      entry ||= dataAlloc(280, 8);
      const n = l.l[l.i++];
      zero(entry, 280);
      SV.u8(entry, big(1000 + l.i));
      SV.i8(entry + 8, big(l.i));
      SV.u2(entry + 16, 24 + ((n.length + 3) & ~7));
      SV.u1(entry + 18, n[0] === "." || l.dirs.has(n) ? 4 : 8);
      wstr(entry + 19, bytes(n));
      return entry;
    });
    bi("rewinddir", V, [vp], (a) => ((listing(a[0].v).i = 0), 0));
    bi("closedir", I, [vp], (a) => (listing(a[0].v), (open_[(a[0].v - DB) / 256] = null), 0));

    bi("posix_memalign", I, [ptr(vp), Z, Z], (a) => {
      const al = N(a[1].v);
      if (al < 8 || al & (al - 1)) return 22;
      const p = aligned8(al, N(a[2].v));
      if (!p) return 12;
      SV.p(a[0].v, p);
      return 0;
    });
    bi("reallocarray", vp, [vp, Z, Z], (a) => realloc(a[0].v, N(a[1].v * a[2].v)));
    bi("setlocale", cp, [I, ccp], (a) => (!a[1].v || /^(C|POSIX|)$/.test(latin(S(a[1]))) ? strAlloc([67]) : 0));
    let lconv = 0;
    bi("localeconv", vp, [], () => {
      if (!lconv) {
        lconv = dataAlloc(96, 8);
        const none = strAlloc([]);
        for (let k = 0; k < 10; k++) SV.p(lconv + 8 * k, k ? none : strAlloc([46]));
        for (let k = 80; k < 94; k++) SV.u1(lconv + k, 127);
      }
      return lconv;
    });
    bi("timespec_get", I, [vp, I], (a) => {
      SV.i8(a[0].v, now0());
      SV.i8(a[0].v + 8, 0n);
      return a[1].v;
    });
    bi("tzset", V, [], () => 0);
    bi("strptime", cp, [ccp, ccp, vp], (a) => {
      const s = latin(S(a[0])),
        MON = "jan feb mar apr may jun jul aug sep oct nov dec".split(" "),
        DAY = "sun mon tue wed thu fri sat".split(" ");
      let k = 0,
        pm = -1;
      const num = (n, off, add = 0) => {
          const m = new RegExp(`^\\s*(\\d{1,${n}})`).exec(s.slice(k));
          if (!m) return false;
          k += m[0].length;
          SV.i4(a[2].v + off, +m[1] + add);
          return true;
        },
        word = (list, off) => {
          const m = /^[a-z]+/i.exec(s.slice(k)),
            i = m ? list.indexOf(m[0].slice(0, 3).toLowerCase()) : -1;
          if (i < 0) return false;
          k += m[0].length;
          SV.i4(a[2].v + off, i);
          return true;
        };
      const f = latin(S(a[1]))
        .replace(/%T/g, "%H:%M:%S")
        .replace(/%D/g, "%m/%d/%y")
        .replace(/%F/g, "%Y-%m-%d")
        .replace(/%R/g, "%H:%M");
      for (let i = 0; i < f.length; i++) {
        if (ws(f.charCodeAt(i))) {
          while (ws(s.charCodeAt(k))) k++;
          continue;
        }
        if (f[i] !== "%") {
          if (s[k++] !== f[i]) return 0;
          continue;
        }
        const c = f[++i],
          ok = {
            Y: () => num(4, 20, -1900),
            m: () => num(2, 16, -1),
            d: () => num(2, 12),
            e: () => num(2, 12),
            H: () => num(2, 8),
            I: () => num(2, 8),
            M: () => num(2, 4),
            S: () => num(2, 0),
            j: () => num(3, 28, -1),
            y: () => num(2, 20) && (LD.i4(a[2].v + 20) < 69 && SV.i4(a[2].v + 20, LD.i4(a[2].v + 20) + 100), true),
            b: () => word(MON, 16),
            B: () => word(MON, 16),
            h: () => word(MON, 16),
            a: () => word(DAY, 24),
            A: () => word(DAY, 24),
            p: () => {
              const m = /^[ap]m/i.exec(s.slice(k));
              if (!m) return false;
              k += 2;
              pm = /p/i.test(m[0]) ? 1 : 0;
              return true;
            },
            "%": () => s[k++] === "%",
          }[c];
        if (!ok || !ok()) return 0;
      }
      if (pm >= 0) SV.i4(a[2].v + 8, (LD.i4(a[2].v + 8) % 12) + 12 * pm);
      return a[0].v + k;
    });
    bi("memchr", vp, [cvp, I, Z], (a) => {
      for (let k = 0, n = N(a[2].v); k < n; k++) if (LD.u1(a[0].v + k) === (a[1].v & 255)) return a[0].v + k;
      return 0;
    });
    const CT = {
      isalpha: /[a-z]/i,
      isdigit: /\d/,
      isalnum: /[a-z\d]/i,
      isspace: /[ \t-\r]/,
      isupper: /[A-Z]/,
      islower: /[a-z]/,
      ispunct: /[!-\/:-@[-`{-~]/,
      isprint: /[ -~]/,
      isgraph: /[!-~]/,
      iscntrl: /[\0-\x1f\x7f]/,
      isxdigit: /[\da-f]/i,
      isblank: /[ \t]/,
    };
    for (const n in CT)
      bi(n, I, [I], (a) => (a[0].v >= 0 && a[0].v < 128 && CT[n].test(String.fromCharCode(a[0].v)) ? 1 : 0));
    bi("toupper", I, [I], (a) => (a[0].v > 96 && a[0].v < 123 ? a[0].v - 32 : a[0].v));
    bi("tolower", I, [I], (a) => (a[0].v > 64 && a[0].v < 91 ? a[0].v + 32 : a[0].v));
    const even = (x) => {
        const r = Math.round(x);
        return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r;
      },
      M = {
        copysign: (x, y) => (y < 0 || Object.is(y, -0) ? -Math.abs(x) : Math.abs(x)),
        round: (x) => Math.sign(x) * Math.round(Math.abs(x)),
        rint: even,
        nearbyint: even,
        fabs: Math.abs,
        exp2: (x) => 2 ** x,
        pow: (x, y) => (x === 1 || (x === -1 && Math.abs(y) === Infinity) ? 1 : x ** y),
        fmod: (x, y) => x % y,
        fmin: (x, y) => (x !== x ? y : y !== y || x < y ? x : y),
        fmax: (x, y) => (x !== x ? y : y !== y || x > y ? x : y),
      };
    /* erf and gamma, which JavaScript does not have */
    const SQPI = Math.sqrt(Math.PI),
      erfc = (x) => {
        if (x < 2) return 1 - erf(x);
        if (x > 27.3) return 0;
        let t = x; // a continued fraction, from the far end
        for (let k = 160; k > 0; k--) t = x + k / 2 / t;
        return Math.exp(-x * x) / SQPI / t;
      },
      erf = (x) => {
        if (x < 0) return -erf(-x);
        if (x > 6) return 1;
        if (x >= 2) return 1 - erfc(x);
        let t = x,
          r = x;
        for (let k = 1; k < 90 && Math.abs(t) > 1e-18 * r; k++) {
          t *= (2 * x * x) / (2 * k + 1);
          r += t;
        }
        return (2 / SQPI) * Math.exp(-x * x) * r;
      },
      LG = [
        0.99999999999999709182, 57.156235665862923517, -59.597960355475491248, 14.136097974741747174,
        -0.49191381609762019978, 0.33994649984811888699e-4, 0.46523628927048575665e-4, -0.98374475304879564677e-4,
        0.15808870322491248884e-3, -0.21026444172410488319e-3, 0.2174396181152126432e-3, -0.16431810653676389022e-3,
        0.84418223983852743293e-4, -0.2619083840158140867e-4, 0.36899182659531624704e-5,
      ],
      lgamma = (x) => {
        if (x === Infinity || x === -Infinity) return Infinity;
        if (x <= 0 && x % 1 === 0) return Infinity;
        if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
        if (x === 1 || x === 2) return 0;
        x -= 1;
        let a = LG[0];
        for (let k = 1; k < 15; k++) a += LG[k] / (x + k);
        const t = x + 607 / 128 + 0.5;
        return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
      },
      tgamma = (x) => {
        if (x === Infinity) return x;
        if (x === 0) return 1 / x;
        if (x < 0 && x % 1 === 0) return NaN;
        if (x > 171.7) return Infinity;
        if (x % 1 === 0) {
          let r = 1;
          for (let k = 2; k < x; k++) r *= k;
          return r;
        }
        if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * tgamma(1 - x));
        x -= 1;
        let a = LG[0];
        for (let k = 1; k < 15; k++) a += LG[k] / (x + k);
        const t = x + 607 / 128 + 0.5;
        return Math.sqrt(2 * Math.PI) * t ** (x / 2 + 0.25) * Math.exp(-t) * t ** (x / 2 + 0.25) * a;
      },
      /* a double as [whole number, power of two] */
      parts = (x) => {
        const d = new DataView(new ArrayBuffer(8));
        d.setFloat64(0, x);
        const b = d.getBigUint64(0),
          e = Number((b >> 52n) & 2047n),
          m = (b & 0xfffffffffffffn) | (e ? 1n << 52n : 0n);
        return [b >> 63n ? -m : m, (e || 1) - 1075];
      },
      scale = (x, n) => {
        for (; n > 1000; n -= 1000) x *= 2 ** 1000;
        for (; n < -1000; n += 1000) x *= 2 ** -1000;
        return x * 2 ** n;
      },
      frexp = (x) => {
        if (!x || !isFinite(x)) return [x, 0];
        let e = Math.max(-1023, Math.floor(Math.log2(Math.abs(x))) + 1),
          m = scale(x, -e);
        while (Math.abs(m) < 0.5) ((m *= 2), e--);
        while (Math.abs(m) >= 1) ((m /= 2), e++);
        return [m, e];
      },
      remainder = (x, y) => {
        if (!y || !isFinite(x) || x !== x || y !== y) return NaN;
        if (!isFinite(y)) return x;
        const b = Math.abs(y);
        let r = Math.abs(x) % (2 * b);
        if (r > b || (r === b && 2 * b !== Infinity)) r -= 2 * b;
        if (r > b / 2) r -= b;
        else if (r < -b / 2) r += b;
        return x < 0 || Object.is(x, -0) ? -r : r;
      },
      fma = (x, y, z) => {
        if (!isFinite(x) || !isFinite(y) || !isFinite(z) || !x || !y) return x * y + z;
        const [a, i] = parts(x),
          [b, j] = parts(y),
          [c, k] = parts(z),
          e = Math.min(i + j, k),
          sum = ((a * b) << BigInt(i + j - e)) + (c << BigInt(k - e));
        return sum ? scale(Number(sum), e) : x * y + z;
      },
      nextafter = (x, y, wide) => {
        if (x !== x || y !== y) return NaN;
        if (x === y) return y;
        const d = new DataView(new ArrayBuffer(8)),
          up = y > x;
        if (!wide) {
          if (!x) return up ? 2 ** -149 : -(2 ** -149);
          d.setFloat32(0, x);
          d.setInt32(0, d.getInt32(0) + (up === x > 0 ? 1 : -1));
          return d.getFloat32(0);
        }
        if (!x) return up ? Number.MIN_VALUE : -Number.MIN_VALUE;
        d.setFloat64(0, x);
        d.setBigInt64(0, d.getBigInt64(0) + (up === x > 0 ? 1n : -1n));
        return d.getFloat64(0);
      };
    Object.assign(M, {
      erf,
      erfc,
      lgamma,
      tgamma,
      remainder,
      fdim: (x, y) => (x !== x || y !== y ? NaN : x > y ? x - y : 0),
      logb: (x) => (x !== x ? x : x ? (isFinite(x) ? frexp(x)[1] - 1 : Math.abs(x)) : -Infinity),
    });
    /* Every function of <math.h> comes three times: for double, float and long double. A long double is worked out as a double. */
    const three = (n, r, ps, f) => {
      for (const [x, t] of [
        ["", D],
        ["f", T.float],
        ["l", T.ldouble],
      ]) {
        const as = (p) => (p === D ? t : p?.k === "ptr" && p.t === D ? ptr(t) : p);
        bi(n + x, as(r), ps.map(as), (a) => {
          const v = f(a, t);
          return r === D && t === T.float ? Math.fround(v) : v;
        });
      }
    };
    const put8 = (p, t, v) => (t === T.float ? SV.f4(p, Math.fround(v)) : t === D ? SV.f8(p, v) : SV.f16(p, v)),
      range = (r, x) => {
        if ((!isFinite(r) && isFinite(x)) || (!r && x)) SV.i4(errnoP, 34);
        return r;
      };
    three("frexp", D, [D, ptr(I)], (a) => {
      const [m, e] = frexp(a[0].v);
      SV.i4(a[1].v, e);
      return m;
    });
    three("modf", D, [D, ptr(D)], (a, t) => {
      const x = a[0].v,
        w = Math.trunc(x);
      put8(a[1].v, t, w);
      if (x !== x) return x;
      return isFinite(x) ? (x - w === 0 ? M.copysign(0, x) : x - w) : M.copysign(0, x);
    });
    for (const n of ["ldexp", "scalbn"]) three(n, D, [D, I], (a) => range(scale(a[0].v, a[1].v), a[0].v));
    three("scalbln", D, [D, T.long], (a) => range(scale(a[0].v, N(a[1].v)), a[0].v));
    three("ilogb", I, [D], (a) =>
      !a[0].v || a[0].v !== a[0].v ? -2147483648 : isFinite(a[0].v) ? frexp(a[0].v)[1] - 1 : 2147483647,
    );
    three("fma", D, [D, D, D], (a) => fma(a[0].v, a[1].v, a[2].v));
    three("remquo", D, [D, D, ptr(I)], (a) => {
      const r = remainder(a[0].v, a[1].v),
        q = Math.round((a[0].v - r) / a[1].v);
      SV.i4(a[2].v, isFinite(q) ? q % 8 : 0);
      return r;
    });
    three("nextafter", D, [D, D], (a, t) => nextafter(a[0].v, a[1].v, t !== T.float));
    three("nexttoward", D, [D, T.ldouble], (a, t) => nextafter(a[0].v, a[1].v, t !== T.float));
    three("nan", D, [ccp], () => NaN);
    for (const [n, f] of [
      ["round", (x) => M.round(x)],
      ["rint", even],
    ])
      for (const l of ["l", "ll"])
        three(l + n, T.long, [D], (a) => (isFinite(a[0].v) ? big.asIntN(64, big(f(a[0].v))) : -(1n << 63n)));
    for (const n of "sin cos tan asin acos atan atan2 sinh cosh tanh exp exp2 log log2 log10 pow sqrt cbrt hypot floor ceil copysign round trunc fabs fmod fmin fmax rint nearbyint acosh asinh atanh expm1 log1p erf erfc lgamma tgamma remainder fdim logb".split(
      " ",
    )) {
      const calc = M[n] || Math[n],
        two = /^(atan2|pow|hypot|fmod|fmin|fmax|copysign|remainder|fdim)$/.test(n),
        /* errno: a value the function has no result for (EDOM), or a result too large or too small for the type (ERANGE) */
        fails =
          /^(sin|cos|tan|asin|acos|sinh|cosh|exp2?|log|log2|log10|pow|sqrt|hypot|fmod|acosh|atanh|expm1|log1p|erfc|[lt]gamma|remainder|fdim)$/.test(
            n,
          ),
        f = !fails
          ? calc
          : (x, y = 1, r32) => {
              let r = calc(x, y);
              if (r32) r = Math.fround(r);
              if (r !== r) {
                if (x === x && y === y) SV.i4(errnoP, 33);
              } else if (
                !isFinite(r)
                  ? isFinite(x) && isFinite(y)
                  : !r && x && isFinite(x) && isFinite(y) && /^(exp2?|pow|erfc)$/.test(n)
              )
                SV.i4(errnoP, 34);
              return r;
            };
      bi(n, D, two ? [D, D] : [D], two ? (a) => f(a[0].v, a[1].v) : (a) => f(a[0].v));
      bi(
        n + "f",
        T.float,
        two ? [T.float, T.float] : [T.float],
        two ? (a) => Math.fround(f(a[0].v, a[1].v, true)) : (a) => Math.fround(f(a[0].v, 1, true)),
      );
      bi(
        n + "l",
        T.ldouble,
        two ? [T.ldouble, T.ldouble] : [T.ldouble],
        two ? (a) => f(a[0].v, a[1].v) : (a) => f(a[0].v),
      );
    }
    bi("isnan", I, [D], (a) => (a[0].v !== a[0].v ? 1 : 0));
    bi("isinf", I, [D], (a) => (a[0].v === Infinity ? 1 : a[0].v === -Infinity ? -1 : 0));
    bi("isfinite", I, [D], (a) => (isFinite(a[0].v) ? 1 : 0));
    bi("signbit", I, [D], (a) => (a[0].v < 0 || Object.is(a[0].v, -0) ? 1 : 0));
    bi("__nan", T.float, [], () => NaN);
    for (const [x, t] of [
      ["", T.uint],
      ["l", T.ulong],
      ["ll", T.ullong],
    ]) {
      const w = t.s * 8,
        B = (v) => BigInt(v),
        str = (v) => B(v).toString(2).padStart(w, "0");
      bi("__builtin_popcount" + x, I, [t], (a) => str(a[0].v).replace(/0/g, "").length);
      bi("__builtin_parity" + x, I, [t], (a) => str(a[0].v).replace(/0/g, "").length & 1);
      bi("__builtin_clz" + x, I, [t], (a) => (str(a[0].v).indexOf("1") < 0 ? w : str(a[0].v).indexOf("1")));
      bi("__builtin_ctz" + x, I, [t], (a) => {
        const k = str(a[0].v).lastIndexOf("1");
        return k < 0 ? w : w - 1 - k;
      });
      bi("__builtin_ffs" + x, I, [t], (a) => {
        const k = str(a[0].v).lastIndexOf("1");
        return k < 0 ? 0 : w - k;
      });
    }
    for (const w of [16, 32, 64])
      bi(
        "__builtin_bswap" + w,
        w === 64 ? Z : w === 32 ? T.uint : T.ushort,
        [w === 64 ? Z : w === 32 ? T.uint : T.ushort],
        (a) => {
          const v = BigInt(
            "0x" +
              BigInt(a[0].v)
                .toString(16)
                .padStart(w / 4, "0")
                .match(/../g)
                .reverse()
                .join(""),
          );
          return w === 64 ? v : N(v);
        },
      );
    bi("__builtin_unreachable", V, [], () => {
      throw new Fault("SIGILL", "The program reached code marked unreachable.");
    });
    bi("__builtin_trap", V, [], () => {
      throw new Fault("SIGILL", "The program called __builtin_trap().");
    });
    const t0 = Date.now();
    bi("time", T.long, [ptr(T.long)], (a) => {
      const v = big(clockNow());
      if (a[0].v) SV.i8(a[0].v, v);
      return v;
    });
    bi("clock", T.long, [], () => big((Date.now() - t0) * 1000));
    /* Dates. The program's clock starts at the time of the run and moves on when the program sleeps, without anyone having to wait. */
    let slept = 0;
    const clockNow = () => Math.floor((now + Date.now() - t0) / 1000) + slept,
      tagged = (tag) => ({
        get r() {
          return ptr(tags[1].get(tag) || T.void);
        },
      }),
      lazy = (n, r, ps, f) => (BI[n] = Object.defineProperties({ ps, f }, Object.getOwnPropertyDescriptors(tagged(r)))),
      DAYS = "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" "),
      MONTHS = "January February March April May June July August September October November December".split(" "),
      zoneOf = (t) => -new Date(t * 1000).getTimezoneOffset() * 60, // seconds east of UTC
      zones = new Map(),
      putTm = (p, t, local) => {
        const off = local ? zoneOf(t) : 0,
          d = new Date((t + off) * 1000),
          y = d.getUTCFullYear(),
          year = Math.floor((Date.UTC(y, d.getUTCMonth(), d.getUTCDate()) - Date.UTC(y, 0, 1)) / 864e5),
          dst = local && off !== Math.min(zoneOf(Date.UTC(y, 0, 1) / 1000), zoneOf(Date.UTC(y, 6, 1) / 1000)),
          z = !off
            ? local
              ? "UTC"
              : "GMT"
            : new Date(t * 1000).toLocaleTimeString("en-US", { timeZoneName: "short" }).split(" ").pop();
        [
          d.getUTCSeconds(),
          d.getUTCMinutes(),
          d.getUTCHours(),
          d.getUTCDate(),
          d.getUTCMonth(),
          y - 1900,
          d.getUTCDay(),
          year,
          dst ? 1 : 0,
        ].forEach((v, i) => SV.i4(p + 4 * i, v));
        SV.i8(p + 40, big(off));
        if (!zones.has(z)) {
          const q = dataAlloc(z.length + 1, 1);
          wstr(q, bytes(z));
          zones.set(z, q);
        }
        SV.p(p + 48, zones.get(z));
        return p;
      },
      getTm = (p) => Array.from({ length: 9 }, (_, i) => LD.i4(p + 4 * i)),
      once = {},
      keepAt = (k, n) => (once[k] ??= dataAlloc(n, 8)),
      two = (n, c = "0") => String(n).padStart(2, c),
      TP = ptr(T.long);
    bi("difftime", D, [T.long, T.long], (a) => N(a[0].v - a[1].v));
    lazy("localtime", "tm", [TP], (a) => putTm(keepAt("tm", 56), N(LD.i8(a[0].v)), true));
    lazy("gmtime", "tm", [TP], (a) => putTm(keepAt("tm", 56), N(LD.i8(a[0].v)), false));
    lazy("localtime_r", "tm", [TP, vp], (a) => putTm(a[1].v, N(LD.i8(a[0].v)), true));
    lazy("gmtime_r", "tm", [TP, vp], (a) => putTm(a[1].v, N(LD.i8(a[0].v)), false));
    bi("mktime", T.long, [vp], (a) => {
      const [sec, min, hour, day, mon, year] = getTm(a[0].v),
        u =
          Date.UTC(2000, mon, day, hour, min, sec) / 1000 +
          (Date.UTC(year + 1900, mon, 1) - Date.UTC(2000, mon, 1)) / 1000,
        at0 = new Date(0);
      at0.setUTCFullYear(year + 1900, mon, day);
      at0.setUTCHours(hour, min, sec);
      const w = at0.getTime() / 1000,
        t = w - zoneOf(w - zoneOf(w));
      putTm(a[0].v, t, true);
      return big(t);
    });
    const strf = (f, m, p) => {
        const [S1, M1, h, d, mo, y0, wd, yd] = m,
          y = y0 + 1900,
          h12 = h % 12 || 12,
          week = (first) => Math.floor((yd + 7 - ((wd + 7 - first) % 7)) / 7),
          iso = () => {
            const th = new Date(Date.UTC(y, 0, 1 + yd + 3 - ((wd + 6) % 7))),
              Y = th.getUTCFullYear();
            return [Y, 1 + Math.floor((th - Date.UTC(Y, 0, 1)) / 6048e5)];
          },
          off = N(LD.i8(p + 40)),
          one = {
            a: () => DAYS[wd].slice(0, 3),
            A: () => DAYS[wd],
            b: () => MONTHS[mo].slice(0, 3),
            h: () => MONTHS[mo].slice(0, 3),
            B: () => MONTHS[mo],
            c: () => strf("%a %b %e %H:%M:%S %Y", m, p),
            C: () => two(Math.floor(y / 100)),
            d: () => two(d),
            D: () => strf("%m/%d/%y", m, p),
            e: () => two(d, " "),
            F: () => strf("%Y-%m-%d", m, p),
            g: () => two(iso()[0] % 100),
            G: () => iso()[0],
            H: () => two(h),
            I: () => two(h12),
            j: () => String(yd + 1).padStart(3, "0"),
            k: () => two(h, " "),
            l: () => two(h12, " "),
            m: () => two(mo + 1),
            M: () => two(M1),
            n: () => "\n",
            p: () => (h < 12 ? "AM" : "PM"),
            P: () => (h < 12 ? "am" : "pm"),
            r: () => strf("%I:%M:%S %p", m, p),
            R: () => strf("%H:%M", m, p),
            s: () => {
              const w = Date.UTC(y, mo, d, h, M1, S1) / 1000;
              return w - zoneOf(w - zoneOf(w));
            },
            S: () => two(S1),
            t: () => "\t",
            T: () => strf("%H:%M:%S", m, p),
            u: () => wd || 7,
            U: () => two(week(0)),
            V: () => two(iso()[1]),
            w: () => wd,
            W: () => two(week(1)),
            x: () => strf("%m/%d/%y", m, p),
            X: () => strf("%H:%M:%S", m, p),
            y: () => two(((y % 100) + 100) % 100),
            Y: () => y,
            z: () => (off < 0 ? "-" : "+") + two(Math.floor(Math.abs(off) / 3600)) + two((Math.abs(off) / 60) % 60),
            Z: () => latin(cstr(N(LD.p(p + 48)))),
            "%": () => "%",
          };
        return f.replace(/%[-_0^#EO]*(.)/g, (all, c) => (one[c] ? one[c]() : all));
      },
      ctime = (p) => strf("%a %b %e %H:%M:%S %Y\n", getTm(p), p),
      text26 = (p) => {
        const q = keepAt("asc", 26);
        wstr(q, bytes(ctime(p)));
        return q;
      };
    bi("strftime", Z, [cp, Z, ccp, vp], (a) => {
      const b = bytes(strf(latin(S(a[2])), getTm(a[3].v), a[3].v));
      if (b.length + 1 > N(a[1].v)) return 0n;
      wstr(a[0].v, b);
      return big(b.length);
    });
    bi("asctime", cp, [vp], (a) => text26(a[0].v));
    bi("ctime", cp, [TP], (a) => text26(putTm(keepAt("tm", 56), N(LD.i8(a[0].v)), true)));
    const stamp = (p, k) => {
      const ms = Date.now() - t0;
      SV.i8(p, big(clockNow()));
      SV.i8(p + 8, big(ms % 1000) * k);
      return 0;
    };
    bi("clock_gettime", I, [I, vp], (a) => stamp(a[1].v, 1000000n));
    bi("gettimeofday", I, [vp, vp], (a) => stamp(a[0].v, 1000n));

    /* Signals. Nothing outside can send one, so they come from the program itself: raise, kill, abort, alarm, or a crash. */
    const SIGN = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGBUS: 7, SIGFPE: 8, SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15 }, // prettier-ignore
      SIGNAME = Object.fromEntries(Object.entries(SIGN).map(([k, v]) => [v, k])),
      HT = ptr({ k: "func", s: 1, al: 1, r: V, ps: [{ t: I }], va: false }),
      setSig = (n, h) => {
        const old = handlers.get(n) || 0;
        if (n < 1 || n > 64 || n === 9 || n === 19) {
          SV.i4(errnoP, 22);
          return -1;
        }
        handlers.set(n, h);
        return old;
      },
      send = (n) => {
        const h = handlers.get(n);
        if (h === 1) return 0;
        if (h) {
          callCb(h, [n]);
          return 0;
        }
        if (n === 17 || n === 18 || n === 23 || n === 28 || !n) return 0;
        const f = new Fault(SIGNAME[n] || "SIG" + n, `The signal ${SIGNAME[n] || n} ended the program.`);
        f.plain = true;
        throw f;
      };
    signalled = (e) => {
      const n = SIGN[e.sig],
        h = n && !e.plain && handlers.get(n);
      if (!h || h === 1) return false;
      handlers.set(n, 0); // a crash inside the handler ends the program
      callCb(h, [n]);
      return true;
    };
    bi("signal", HT, [I, HT], (a) => setSig(a[0].v, a[1].v));
    bi("raise", I, [I], (a) => send(a[0].v));
    bi("kill", I, [I, I], (a) => {
      if (a[0].v === 4242 || a[0].v === 0) return send(a[1].v);
      SV.i4(errnoP, 3);
      return -1;
    });
    bi("sigaction", I, [I, vp, vp], (a) => {
      const old = handlers.get(a[0].v) || 0;
      if (a[1].v && setSig(a[0].v, LD.p(a[1].v)) === -1) return -1;
      if (a[2].v) {
        zero(a[2].v, 152);
        SV.p(a[2].v, old);
      }
      return 0;
    });
    for (const n of ["sigemptyset", "sigfillset"]) bi(n, I, [vp], (a) => (zero(a[0].v, 128), 0));
    for (const n of ["sigaddset", "sigdelset"]) bi(n, I, [vp, I], () => 0);
    bi("sigprocmask", I, [I, vp, vp], () => 0);
    /* Sleeping takes no time here, but the clock moves on, and an alarm that falls due goes off. */
    let alarmAt = 0;
    const doze = (secs) => {
      const due = alarmAt && alarmAt - (clockNow() + secs) <= 0;
      if (!due) {
        slept += secs;
        return 0;
      }
      const left = secs - Math.max(0, alarmAt - clockNow());
      slept += Math.max(0, alarmAt - clockNow());
      alarmAt = 0;
      send(14);
      return Math.max(0, left);
    };
    let dozed = 0; // parts of a second
    const dozeMs = (ms) => {
      dozed += ms;
      const whole = Math.floor(dozed / 1000);
      dozed -= whole * 1000;
      if (whole) doze(whole);
      return 0;
    };
    bi("sleep", T.uint, [T.uint], (a) => doze(a[0].v));
    bi("usleep", I, [T.uint], (a) => dozeMs(a[0].v / 1000));
    bi("nanosleep", I, [vp, vp], (a) => dozeMs(N(LD.i8(a[0].v)) * 1000 + N(LD.i8(a[0].v + 8)) / 1e6));
    bi("alarm", T.uint, [T.uint], (a) => {
      const left = alarmAt ? Math.max(1, alarmAt - clockNow()) : 0;
      alarmAt = a[0].v ? clockNow() + a[0].v : 0;
      return left;
    });
    bi("pause", I, [], () => {
      if (!alarmAt) throw new Limit("Stopped: pause() waits for a signal, and nothing here will send one.");
      doze(Math.max(0, alarmAt - clockNow()));
      SV.i4(errnoP, 4);
      return -1;
    });

    /* Files by number. 0, 1 and 2 are the keyboard and the output, and files that the program opens exist only in memory. */
    const slotFor = (h) => {
        let i = 3;
        while (fhs[i]) i++;
        fhs[i] = h;
        return i;
      },
      fail = (e) => (SV.i4(errnoP, e), -1),
      openFd = (path, fl) => {
        const n = where(path),
          way = fl & 3;
        let f = disk.get(n);
        if (dirs.has(n)) return way ? fail(21) : slotFor({ dir: n, f: { d: new Uint8Array(1), n: 0 }, p: 0 });
        if (!f && (!(fl & 64) || !dirs.has(up(n)))) return fail(2);
        if (f && fl & 64 && fl & 128) return fail(17);
        if (!f || (fl & 512 && way)) disk.set(n, (f = { d: new Uint8Array(64), n: 0 }));
        return slotFor({ f, p: 0, r: way !== 1, w: way !== 0, a: !!(fl & 1024) });
      };
    bi("open", I, [ccp, I], (a) => openFd(S(a[0]), a[1].v), 1);
    bi("creat", I, [ccp, I], (a) => openFd(S(a[0]), 577));
    bi("close", I, [I], (a) => {
      if (!fhs[a[0].v]) return fail(9);
      fhs[a[0].v] = null;
      return 0;
    });
    bi("lseek", T.long, [I, T.long, I], (a) => {
      const h = fhs[a[0].v];
      if (!h) return big(fail(9));
      if (h.std || h.keys || h.pipe) return big(fail(29));
      const p = N(a[1].v) + [0, h.p, h.f.n][a[2].v];
      if (!(p >= 0)) return big(fail(22));
      h.p = p;
      return big(p);
    });
    for (const n of ["dup", "dup2"])
      bi(n, I, n === "dup" ? [I] : [I, I], (a) => {
        const h = fhs[a[0].v];
        if (!h) return fail(9);
        if (n === "dup") return slotFor(h);
        fhs[a[1].v] = h;
        return a[1].v;
      });
    bi("isatty", I, [I], (a) => (a[0].v >= 0 && a[0].v < 3 ? 1 : 0));
    bi("access", I, [ccp, I], (a) => (disk.has(where(S(a[0]))) || dirs.has(where(S(a[0]))) ? 0 : fail(2)));
    bi("unlink", I, [ccp], (a) => erase(S(a[0])));
    bi("getpagesize", I, [], () => 4096);
    bi("mmap", vp, [vp, Z, I, I, I, T.long], (a) => {
      const n = N(a[1].v),
        h = a[3].v & 32 ? null : fhs[a[4].v];
      if (!n || n > 64 << 20 || (!(a[3].v & 32) && !h?.f)) {
        fail(!n || n > 64 << 20 ? 22 : 9);
        return 18446744073709551615n; // MAP_FAILED
      }
      const size = Math.ceil(n / 4096) * 4096,
        p = pages(size);
      MAP.k.fill(1, p - MAP.b, p - MAP.b + size);
      if (h) {
        const b = h.f.d.slice(N(a[5].v), Math.min(h.f.n, N(a[5].v) + n));
        if (b.length) putBytes(p, { d: b, s: new Uint8Array(b.length).fill(1) });
      }
      blocks.push({ id: blocks.length, p, n: size, st: 0, sz: size, map: 1 });
      return p;
    });
    bi("munmap", I, [vp, Z], (a) => {
      const b = blocks.find((b) => b.map && !b.st && b.p === a[0].v);
      if (!b) return fail(22);
      b.st = 1;
      MEM.munmap(b.p);
      return 0;
    });
    bi("mprotect", I, [vp, Z, I], () => 0);

    /* exit handlers run in the opposite order of atexit, and before the program ends */
    const leaving = [];
    goodbye = () => {
      while (leaving.length) callCb(leaving.pop(), []);
    };
    bi("atexit", I, [ptr({ k: "func", s: 1, al: 1, r: V, ps: [], va: false })], (a) => (leaving.push(a[0].v), 0));
    const pairOf = (tag, size) => {
      const f = (a) => {
        const [x, y] = [BigInt(a[0].v), BigInt(a[1].v)];
        if (!y) fpe();
        const d = new Uint8Array(2 * size),
          v = new DataView(d.buffer),
          put = (o, q) => (size === 4 ? v.setInt32(o, Number(q), true) : v.setBigInt64(o, q, true));
        put(0, x / y);
        put(size, x % y);
        return { d, s: new Uint8Array(2 * size).fill(1) };
      };
      return Object.defineProperties(
        { ps: size === 4 ? [I, I] : [T.long, T.long], f },
        {
          r: { get: () => scopes[1].get(tag)?.t || T.int },
        },
      );
    };
    lazy("localeconv", "lconv", [], BI.localeconv.f);
    lazy("readdir", "dirent", [vp], BI.readdir.f);
    BI.div = pairOf("div_t", 4);
    BI.ldiv = pairOf("ldiv_t", 8);
    BI.lldiv = pairOf("lldiv_t", 8);
    /* getopt keeps its place in optind, and in the letter it reached inside a group such as -abc */
    let inside = 0;
    bi("getopt", I, [I, ptr(cp), ccp], (a) => {
      const spec = latin(S(a[2])),
        iP = optVar("optind"),
        arg = (i) => (i < a[0].v ? N(LD.p(a[1].v + 8 * i)) : 0),
        say = (m) =>
          LD.i4(optVar("opterr")) && spec[0] !== ":" && fout(FB + 512, bytes(`${latin(cstr(arg(0)))}: ${m}\n`));
      let i = LD.i4(iP);
      SV.p(optVar("optarg"), 0);
      const w = arg(i) && latin(cstr(arg(i)));
      if (!inside) {
        if (!w || w[0] !== "-" || w === "-") return -1;
        if (w === "--") {
          SV.i4(iP, i + 1);
          return -1;
        }
        inside = 1;
      }
      const c = w[inside++],
        k = c === ":" ? -1 : spec.indexOf(c),
        done = inside >= w.length;
      let r = c.charCodeAt(0);
      if (k < 0) {
        SV.i4(optVar("optopt"), r);
        say(`invalid option -- '${c}'`);
        r = 63;
      } else if (spec[k + 1] === ":") {
        if (!done) SV.p(optVar("optarg"), arg(i) + inside);
        else if (spec[k + 2] !== ":") {
          i++;
          if (arg(i)) SV.p(optVar("optarg"), arg(i));
          else {
            SV.i4(optVar("optopt"), r);
            say(`option requires an argument -- '${c}'`);
            r = spec[0] === ":" ? 58 : 63;
          }
        }
        inside = 0;
        SV.i4(iP, Math.min(i + 1, a[0].v));
        return r;
      }
      if (done) {
        inside = 0;
        SV.i4(iP, i + 1);
      }
      return r;
    });
    BI.va_start = {
      va: 1,
      r: V,
      ps: [VA],
      f: (a) => {
        vas.push({ a: cur.extra, i: 0 });
        SV.u8(a[0].v, big(vas.length - 1));
        return 0;
      },
    };
    bi("va_end", V, [VA], () => 0);
    bi("va_copy", V, [VA, VA], (a) => {
      vas.push({ ...vaOf(a[1].v) });
      SV.u8(a[0].v, big(vas.length - 1));
      return 0;
    });
    for (const n of ["start", "end", "copy"]) BI["__builtin_va_" + n] = BI["va_" + n];
    const JB = { k: "struct", id: ids++, n: "struct __jmp_buf_tag", s: 200, al: 8, f: [{ n: "id", o: 0, t: T.ulong }] };
    for (const n of ["jmp_buf", "sigjmp_buf"]) scopes[0].set(n, { k: "type", t: alias(arr(JB, 1), n) });
    const setj = (a) => {
      if (cur.jv) {
        const v = cur.jv;
        cur.jv = null;
        return v.v;
      }
      jbs.push({ f: cur, nf: frames.length, sp: SP, vl: cur.v.length, ...cur.at });
      SV.u8(a[0].v, big(jbs.length - 1));
      return 0;
    };
    for (const n of ["setjmp", "_setjmp", "sigsetjmp"]) bi(n, I, n === "sigsetjmp" ? [ptr(JB), I] : [ptr(JB)], setj);
    for (const n of ["longjmp", "siglongjmp"])
      bi(n, V, [ptr(JB), I], (a) => {
        const j = jbs[N(LD.u8(a[0].v))];
        if (!j || !frames.includes(j.f))
          throw new Fault(
            "SIGSEGV",
            "longjmp was used with a jmp_buf whose function has already returned, or that setjmp never filled.",
          );
        throw new LJ(j, a[1].v || 1);
      });
    bi("__builtin_prefetch", V, [cvp], () => 0, 1);
    bi("mempcpy", vp, [vp, cvp, Z], (a) => copy(a[0].v, a[1].v, N(a[2].v)) + N(a[2].v));
    bi("__builtin_frame_address", vp, [T.uint], (a) => {
      let p = FP;
      for (let k = 0; k < a[0].v; k++) p = LD.p(p);
      return p;
    });
    bi("__builtin_return_address", vp, [T.uint], (a) => {
      let p = FP;
      for (let k = 0; k < a[0].v; k++) p = LD.p(p);
      return LD.p(p + 8);
    });
    const FMT = { printf: 0, fprintf: 1, sprintf: 1, snprintf: 2 };
    function checkFmt(n, args, tok) {
      const s = args[FMT[n]]?.str;
      if (!s) {
        const a = args[FMT[n]];
        if (args.length === FMT[n] + 1 && a && a.t.k === "ptr")
          warn(
            `${n} treats ${a.nm || "this text"} as a format, so a % in it reads or writes memory. Use ${n}(${n === "printf" ? "" : "…, "}"%s", …)`,
            tok,
          );
        return;
      }
      let k = FMT[n] + 1;
      const f = latin(s);
      if (/%\d+\$/.test(f)) return; // numbered arguments
      for (const m of f.matchAll(/%[-+ #0']*(\*|\d+)?(?:\.(\*|\d+)?)?(hh|h|ll|l|L|z|j|t)?([a-zA-Z%])/g)) {
        if (m[4] === "%") continue;
        for (const w of [m[1], m[2]]) if (w === "*") k++;
        const a = args[k++];
        if (!a) {
          warn(`format '${m[0]}' expects a matching argument`, tok);
          return;
        }
        const t = a.t,
          c = m[4],
          w8 = /^(l|ll|z|j|t)$/.test(m[3] || "");
        if (
          /[diuxXo]/.test(c)
            ? !isInt(t) || w8 !== (t.s === 8)
            : /[fFeEgG]/.test(c)
              ? !isFlt(t) || (m[3] === "L") !== (t.s === 16)
              : /[sp]/.test(c)
                ? t.k !== "ptr" || (c === "s" && t.t.s !== 1)
                : c === "c" && !isInt(t)
        )
          warn(`format '${m[0]}' does not match argument type '${tname(t)}'`, tok);
      }
      if (k < args.length) warn("too many arguments for format", tok);
    }
    /* scanf needs addresses to store into. Forgetting & is the most common mistake with it. */
    const SCN = { scanf: 0, fscanf: 1, sscanf: 1 };
    function checkScan(n, args, tok) {
      const s = args[SCN[n]]?.str;
      if (!s) return;
      let k = SCN[n] + 1;
      for (const m of latin(s).matchAll(/%(\*)?\d*(hh|h|ll|l|L|z|j|t)?(\[\^?\]?[^\]]*\]|[a-zA-Z%])/g)) {
        if (m[1] || m[3] === "%") continue;
        const a = args[k++],
          c = m[3][0];
        if (!a) return warn(`format '${m[0]}' expects a matching argument`, tok);
        if (a.t.k !== "ptr") {
          warn(`${n} needs an address to store into: write &${a.nm || "variable"}, not ${a.nm || "variable"}`, tok);
          continue;
        }
        const e = a.t.t,
          z = { hh: 1, h: 2, l: 8, ll: 8, L: 16, z: 8, j: 8, t: 8 }[m[2]] || 4;
        if (/[fFeEgGa]/.test(c) ? !isFlt(e) || e.s !== z : /[diuxXon]/.test(c) ? !isInt(e) || e.s !== z : false)
          warn(
            `format '${m[0]}' does not match a variable of type '${tname(e)}'${e === T.double || (isFlt(e) && e.s === 8) ? ". Use %lf for a double" : ""}`,
            tok,
          );
      }
      if (k < args.length) warn("too many arguments for format", tok);
    }
    function builtin(n, b) {
      let sym = null;
      const e = { t: { k: "func", s: 1, al: 1, r: b.r, ps: b.ps.map((t) => ({ t })), va: !!b.va } };
      e.v = () => {
        if (!sym) {
          sym = {
            k: "fn",
            n,
            native: (a, x) => b.f(a.map((v, k) => ({ t: b.ps[k] || T.int, v })).concat(x)),
            addr: 0x7ffff7c50000 + byAddr.size * 64,
          };
          byAddr.set(sym.addr, sym);
        }
        return sym.addr;
      };
      e.bi = (args, tok) => {
        if (args.length < b.ps.length) throw new CErr(`too few arguments to function '${n}'`, tok);
        if (args.length > b.ps.length && !b.va) throw new CErr(`too many arguments to function '${n}'`, tok);
        if (n in FMT) checkFmt(n, strs0(args), tok);
        if (n in SCN) checkScan(n, strs0(args), tok);
        if (n in SIZED) sized(n, args, tok);
        const vs = args.map((a, k) => {
          if (k < b.ps.length) return assignable(a, b.ps[k], tok, `passing argument ${k + 1} of '${n}'`);
          if (a.t.k === "void" || isAgg(a.t))
            throw new CErr(`argument ${k + 1} of '${n}' cannot be '${tname(a.t)}'`, tok);
          return a.t.k === "float" && a.t.s === 4 ? cast(a, T.double) : isInt(a.t) ? cast(a, promote(a.t)) : a;
        });
        const f = b.f;
        return {
          t: b.r,
          gone: LEAVES.test(n),
          mem: /^(m|c|re)alloc$/.test(n) ? args : null,
          v: () => {
            const q = new Array(vs.length);
            for (let k = q.length - 1; k >= 0; k--) q[k] = { t: vs[k].t, v: vs[k].v() };
            return f(q);
          },
        };
      };
      return e;
    }
    /* Which argument of these is a size. sizeof(p) there is the size of the pointer p when p is one of the other arguments. */
    const SIZED = {
      ...{ memset: 2, memcpy: 2, memmove: 2, memcmp: 2, strncpy: 2, strncat: 2, strncmp: 2, strlcpy: 2, strlcat: 2 },
      ...{ snprintf: 1, fgets: 1, bzero: 1, fread: 1, fwrite: 1 },
    };
    const sized = (n, args, tok) => {
      const z = args[SIZED[n]].szof;
      if (z && args.some((a) => a.t.k === "ptr" && a.t.t.s !== 8 && words(...a.txt) === z))
        hint(
          `sizeof(${z}) is the size of the pointer, 8 bytes, not of what it points to. Pass the real size`,
          toks[args[SIZED[n]].txt[0]] || tok,
        );
    };
    const strs0 = (args) =>
      args.map((a) => {
        if (a.c && a.t.k === "ptr" && a.t.t.s === 1) {
          const p = a.v();
          if (p >= RO.b && p < RO.e) return { ...a, str: cstr(p) };
        }
        return a;
      });

    toplevel();
    return () => {
      let end;
      const texts = []; // where the words of the command line are
      /* the words of the command line are at the very top of the stack, and the list of them just below */
      const words = ["./prog", ...argvIn].map((w) => bytes(String(w))),
        strings = words.reduce((n, w) => n + w.length + 1, 0),
        argvAt = Math.floor((STK.e - Math.max(32, strings + 8) - 8 * (words.length + 2)) / 8) * 8,
        top = argvAt - 8;
      SP = Math.floor(top / 16) * 16;
      STK.k.fill(1, SP - STK.b);
      try {
        cur = { fn: { id: 0, n: "" }, l: 0, v: [], vn: new Map(), vla: new Map() };
        frames = [];
        for (const s of startup) s();
        cur = null;
        const m = funcs.get("main"),
          args = [];
        if (m.def.args.length) {
          let q = STK.e - Math.max(32, strings + 8);
          words.forEach((w, i) => {
            wstr(q, w);
            SV.p(argvAt + 8 * i, q);
            q += w.length + 1;
          });
          SV.p(argvAt + 8 * words.length, 0);
          SV.p(argvAt + 8 * words.length + 8, 0);
          args.push(words.length, argvAt, argvAt + 8 * words.length + 8);
          if (m.def.args.length > 1) {
            blocks.push({ id: blocks.length, p: argvAt, n: 8 * (words.length + 1), st: 0, sz: 0, map: 1 }); // so that argv points at something
            texts.push([STK.e - Math.max(32, strings + 8), strings]);
          }
        }
        const v = invoke(m, args.slice(0, m.def.args.length));
        goodbye();
        const c = isInt(m.t.r) ? N(v) & 255 : 0;
        end = { k: "exit", m: `Program finished with exit code ${c}.`, c };
      } catch (e0) {
        let e = e0,
          again = false;
        if (e instanceof Fault)
          try {
            again = signalled(e);
          } catch (e1) {
            e = e1;
          }
        if (again)
          end = {
            k: "crash",
            m: `${e.message} The signal handler returned, so the same line would fail again, forever.`,
            sig: e.sig,
          };
        else if (e instanceof Exit)
          end = { k: "exit", m: `Program finished with exit code ${e.code}.`, c: e.code, hint: gone || undefined };
        else if (e instanceof Limit) end = { k: "limit", m: e.message };
        else if (e instanceof Wait) end = { k: "input", m: "" };
        else if (e instanceof Fault)
          end = {
            k: "crash",
            m:
              ((!e.plain &&
                { SIGSEGV: "Segmentation fault. ", SIGABRT: "Aborted. ", SIGFPE: "Floating point exception. " }[
                  e.sig
                ]) ||
                "") + e.message,
            sig: e.sig,
          };
        else if (e instanceof LJ)
          end = {
            k: "limit",
            m: "Stopped: this longjmp goes back into a block that has already ended, which Stepframe does not support.",
          };
        else if (e instanceof TypeError && /BigInt/.test(e.message))
          end = { k: "crash", m: "Segmentation fault. This line used an address that is not valid.", sig: "SIGSEGV" };
        else if (e instanceof CErr) end = { k: "crash", m: e.message, sig: "SIGILL" };
        else if (e instanceof RangeError)
          end = {
            k: "limit",
            m: `Stopped at ${frames.length} nested calls, the most this browser can hold. Real C can go deeper, but endless recursion is the usual cause.`,
          };
        else throw e;
      }
      if (!steps.length) return { compile: end.m, line: null };
      if (end.k === "crash") {
        record(cur?.l || steps.at(-1).l, "crash");
      } else if (end.k === "input") {
        if (steps.at(-1).o !== outN) steps.push({ ...steps.at(-1), e: "input", o: outN }); // so its question is on screen
      } else if (end.k === "exit") {
        if (frames.length) record(cur.l, "exit");
        else if (steps.at(-1).o === outN && !pending.length) steps.at(-1).e = "exit";
        else {
          const z = { ...steps.at(-1), e: "exit", o: outN };
          delete z.n;
          if (pending.length) z.n = pending;
          steps.push(z);
        }
      }
      const fns = {};
      for (const [a, f] of byAddr) fns[a] = f.n;
      return {
        lang: "c",
        steps,
        types,
        chunks,
        lists,
        funcs: fns,
        ro: [...(roTop ? [[RO.b, roTop]] : []), ...texts].map(([p, n]) => [p, n, mem(p, n, {})]),
        end: {
          ...end,
          starved,
          leak: end.k === "exit" ? blocks.reduce((a, b) => (b.st || b.map ? a : [a[0] + 1, a[1] + b.n]), [0, 0]) : null,
        },
        out: out.slice(0, Math.min(outN, 1 << 20)),
        echo,
        warn: told(),
      };
    };
  }
}
if (typeof module !== "undefined") module.exports = { runC };
else
  onmessage = (e) => {
    let r;
    try {
      r = runC(e.data.code, e.data.stdin, e.data.steps, false, e.data.secs, e.data);
    } catch (x) {
      r = {
        compile:
          "Stepframe hit a bug in its C interpreter: " +
          x.message +
          "\n" +
          (x.stack || "").split("\n").slice(1, 3).join("\n"),
        line: null,
      };
    }
    postMessage(r);
  };
