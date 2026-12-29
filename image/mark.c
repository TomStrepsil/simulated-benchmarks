// Marks the measured run for callgrind: the worker writes a marker line, and
// this shim, preloaded, turns it into callgrind's client requests instead of
// writing it. It wraps the public entry points a runtime may write a line
// through, so whichever its print uses, the marker is seen. The tag and the
// marker lines are src/simulation/protocol.ts's, which a test checks.
//
// It also makes standard output line-buffered, so each of the worker's result
// lines reaches the simulator as it's printed, however the runtime prints:
// the simulator ends a check that goes too long without one.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <sys/uio.h>
#include <valgrind/callgrind.h>

// glibc defines some of these as macros when optimising.
#undef fwrite_unlocked
#undef fputs_unlocked
#undef fwrite
#undef fputs
#undef puts
#undef printf
#undef fprintf
#undef vfprintf

#define START "\x1esimulated-benchmarks:start"
#define STOP "\x1esimulated-benchmarks:stop"
#define LABEL "simulated-benchmarks-measured-run"

// 1 where the buffer held a marker, which was acted on, so it's not written.
static int marked(const void *buffer, size_t length) {
  const char *at = memchr(buffer, '\x1e', length);
  if (!at) return 0;
  size_t left = length - (size_t)(at - (const char *)buffer);
  if (left >= sizeof START - 1 && memcmp(at, START, sizeof START - 1) == 0) {
    if (!RUNNING_ON_VALGRIND) {
      static const char message[] = "not running under valgrind, so nothing would be measured\n";
      ssize_t ignored = ((__typeof__(write) *)dlsym(RTLD_NEXT, "write"))(2, message, sizeof message - 1);
      (void)ignored;
      _exit(70);
    }
    CALLGRIND_ZERO_STATS;
    CALLGRIND_START_INSTRUMENTATION;
    return 1;
  }
  if (left >= sizeof STOP - 1 && memcmp(at, STOP, sizeof STOP - 1) == 0) {
    CALLGRIND_STOP_INSTRUMENTATION;
    CALLGRIND_DUMP_STATS_AT(LABEL);
    return 1;
  }
  return 0;
}

__attribute__((constructor)) static void line_buffered(void) { setvbuf(stdout, NULL, _IOLBF, 0); }

#define NEXT(name) static __typeof__(name) *next_##name; if (!next_##name) next_##name = (__typeof__(name) *)dlsym(RTLD_NEXT, #name)

ssize_t write(int fd, const void *buffer, size_t length) {
  NEXT(write);
  if (marked(buffer, length)) return (ssize_t)length;
  return next_write(fd, buffer, length);
}

ssize_t writev(int fd, const struct iovec *iov, int count) {
  NEXT(writev);
  for (int i = 0; i < count; i++) {
    if (marked(iov[i].iov_base, iov[i].iov_len)) {
      ssize_t total = 0;
      for (int j = 0; j < count; j++) total += (ssize_t)iov[j].iov_len;
      return total;
    }
  }
  return next_writev(fd, iov, count);
}

size_t fwrite(const void *buffer, size_t size, size_t count, FILE *stream) {
  NEXT(fwrite);
  if (marked(buffer, size * count)) return count;
  return next_fwrite(buffer, size, count, stream);
}

size_t fwrite_unlocked(const void *buffer, size_t size, size_t count, FILE *stream) {
  NEXT(fwrite_unlocked);
  if (marked(buffer, size * count)) return count;
  return next_fwrite_unlocked(buffer, size, count, stream);
}

int fputs(const char *text, FILE *stream) {
  NEXT(fputs);
  if (marked(text, strlen(text))) return 1;
  return next_fputs(text, stream);
}

int fputs_unlocked(const char *text, FILE *stream) {
  NEXT(fputs_unlocked);
  if (marked(text, strlen(text))) return 1;
  return next_fputs_unlocked(text, stream);
}

int puts(const char *text) {
  NEXT(puts);
  if (marked(text, strlen(text))) return 1;
  return next_puts(text);
}

// The printf family: the line is formatted to look for a marker in it, as
// SpiderMonkey's shell prints with fprintf("%s%s") and workerd its console
// with fprintf too. measuredCost leaves these out of a point by name, with
// all they reach, so the formatting here costs nothing measured.
#include <stdarg.h>
#define LINE 128

static int marked_format(const char *format, va_list args) {
  if (!strchr(format, '%')) return marked(format, strlen(format));
  char line[LINE];
  va_list copy;
  va_copy(copy, args);
  int length = vsnprintf(line, sizeof line, format, copy);
  va_end(copy);
  return length > 0 && marked(line, (size_t)length < sizeof line ? (size_t)length : sizeof line - 1);
}

int vfprintf(FILE *stream, const char *format, va_list args) {
  NEXT(vfprintf);
  if (marked_format(format, args)) return 0;
  return next_vfprintf(stream, format, args);
}

int fprintf(FILE *stream, const char *format, ...) {
  va_list args;
  va_start(args, format);
  int result = vfprintf(stream, format, args);
  va_end(args);
  return result;
}

int printf(const char *format, ...) {
  va_list args;
  va_start(args, format);
  int result = vfprintf(stdout, format, args);
  va_end(args);
  return result;
}

int __vfprintf_chk(FILE *stream, int flag, const char *format, va_list args) {
  NEXT(__vfprintf_chk);
  if (marked_format(format, args)) return 0;
  return next___vfprintf_chk(stream, flag, format, args);
}

int __fprintf_chk(FILE *stream, int flag, const char *format, ...) {
  va_list args;
  va_start(args, format);
  int result = __vfprintf_chk(stream, flag, format, args);
  va_end(args);
  return result;
}

int __printf_chk(int flag, const char *format, ...) {
  va_list args;
  va_start(args, format);
  int result = __vfprintf_chk(stdout, flag, format, args);
  va_end(args);
  return result;
}

// A sleep at least SIMULATED_BENCHMARKS_ENDLESS_SLEEP_NS long, where an
// adapter sets it, never ends: a housekeeping thread that wakes on real time,
// such as tcmalloc's background actions in workerd, which sleep a second
// between passes, makes its one pass as the runtime starts, and never wakes
// inside the measured run, where whatever it did on waking would count or
// not by when it woke. clock.so, preloaded before this, calls this for the
// real sleep.
#include <stdlib.h>
#include <time.h>
int nanosleep(const struct timespec *duration, struct timespec *remaining) {
  NEXT(nanosleep);
  static long long endless = -1;
  if (endless < 0) {
    const char *setting = getenv("SIMULATED_BENCHMARKS_ENDLESS_SLEEP_NS");
    endless = setting ? atoll(setting) : 0;
  }
  if (endless > 0 && (long long)duration->tv_sec * 1000000000LL + duration->tv_nsec >= endless)
    for (;;) pause();
  return next_nanosleep(duration, remaining);
}
