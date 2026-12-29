#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <linux/futex.h>
#include <poll.h>
#include <pthread.h>
#include <semaphore.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <sys/epoll.h>
#include <sys/select.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <time.h>
#include <stdlib.h>
#include <unistd.h>

#define NS_PER_S 1000000000ULL
#define NS_PER_MS 1000000ULL
#define NS_PER_US 1000ULL
#define STEP_NS NS_PER_US
// 2000-01-01, or the second SIMULATED_BENCHMARKS_REALTIME_START_S gives,
// where an adapter sets it: workerd refuses a compatibility date later than
// today, so its adapter starts the clock on its release's date.
static uint64_t realtime_start_ns = 946684800ULL * NS_PER_S;
// A wait on a futex with at least SIMULATED_BENCHMARKS_ENDLESS_WAIT_NS left,
// where an adapter sets it, lasts until it's woken: an idle thread's, which
// would otherwise end in real time, inside the measured run or not.
static uint64_t endless_wait_ns = UINT64_MAX;
__attribute__((constructor)) static void read_settings(void) {
  const char *start = getenv("SIMULATED_BENCHMARKS_REALTIME_START_S");
  if (start) realtime_start_ns = strtoull(start, NULL, 10) * NS_PER_S;
  const char *endless = getenv("SIMULATED_BENCHMARKS_ENDLESS_WAIT_NS");
  if (endless) endless_wait_ns = strtoull(endless, NULL, 10);
}
#define REALTIME_START_NS realtime_start_ns
#define MONOTONIC_START_NS (1000ULL * NS_PER_S)

static __thread uint64_t elapsed_ns;

static uint64_t read_clock(void) { return elapsed_ns += STEP_NS; }

static void pass(uint64_t ns) { elapsed_ns += ns; }

static int is_realtime(clockid_t id) { return id == CLOCK_REALTIME || id == CLOCK_REALTIME_COARSE || id == CLOCK_TAI; }

static uint64_t start_of(clockid_t id) { return is_realtime(id) ? REALTIME_START_NS : MONOTONIC_START_NS; }

static uint64_t nanoseconds(const struct timespec *time) { return (uint64_t)time->tv_sec * NS_PER_S + (uint64_t)time->tv_nsec; }

static void set_timespec(struct timespec *time, uint64_t ns) {
  time->tv_sec = ns / NS_PER_S;
  time->tv_nsec = ns % NS_PER_S;
}

static void pass_if_timed_out(int ready, uint64_t timeout_ns) {
  if (ready == 0) pass(timeout_ns);
}

#define REAL(name) \
  static __typeof__(name) *real_##name; \
  if (!real_##name) real_##name = (__typeof__(name) *)dlsym(RTLD_NEXT, #name)

int clock_gettime(clockid_t id, struct timespec *time) {
  set_timespec(time, start_of(id) + read_clock());
  return 0;
}

int gettimeofday(struct timeval *restrict time, void *restrict zone) {
  (void)zone;
  uint64_t ns = REALTIME_START_NS + read_clock();
  time->tv_sec = ns / NS_PER_S;
  time->tv_usec = (ns % NS_PER_S) / NS_PER_US;
  return 0;
}

time_t time(time_t *out) {
  time_t now = (REALTIME_START_NS + read_clock()) / NS_PER_S;
  if (out) *out = now;
  return now;
}

int epoll_wait(int epfd, struct epoll_event *events, int max, int timeout_ms) {
  REAL(epoll_wait);
  int ready = real_epoll_wait(epfd, events, max, timeout_ms);
  if (timeout_ms > 0) pass_if_timed_out(ready, (uint64_t)timeout_ms * NS_PER_MS);
  return ready;
}

int epoll_pwait(int epfd, struct epoll_event *events, int max, int timeout_ms, const sigset_t *mask) {
  REAL(epoll_pwait);
  int ready = real_epoll_pwait(epfd, events, max, timeout_ms, mask);
  if (timeout_ms > 0) pass_if_timed_out(ready, (uint64_t)timeout_ms * NS_PER_MS);
  return ready;
}

int poll(struct pollfd *fds, nfds_t count, int timeout_ms) {
  REAL(poll);
  int ready = real_poll(fds, count, timeout_ms);
  if (timeout_ms > 0) pass_if_timed_out(ready, (uint64_t)timeout_ms * NS_PER_MS);
  return ready;
}

int select(int count, fd_set *restrict reads, fd_set *restrict writes, fd_set *restrict errors, struct timeval *restrict timeout) {
  REAL(select);
  uint64_t timeout_ns = timeout ? (uint64_t)timeout->tv_sec * NS_PER_S + (uint64_t)timeout->tv_usec * NS_PER_US : 0;
  int ready = real_select(count, reads, writes, errors, timeout);
  pass_if_timed_out(ready, timeout_ns);
  return ready;
}

static struct timespec real_deadline(clockid_t id, uint64_t deadline_ns) {
  REAL(clock_gettime);
  struct timespec now;
  real_clock_gettime(id, &now);
  uint64_t fake_now = start_of(id) + elapsed_ns;
  struct timespec deadline;
  set_timespec(&deadline, nanoseconds(&now) + (deadline_ns > fake_now ? deadline_ns - fake_now : 0));
  return deadline;
}

static void pass_until(clockid_t id, uint64_t deadline_ns) {
  uint64_t fake_now = start_of(id) + elapsed_ns;
  if (deadline_ns > fake_now) pass(deadline_ns - fake_now);
}

static clockid_t clock_of(uint64_t deadline_ns) { return deadline_ns >= REALTIME_START_NS ? CLOCK_REALTIME : CLOCK_MONOTONIC; }

int pthread_cond_timedwait(pthread_cond_t *restrict cond, pthread_mutex_t *restrict mutex, const struct timespec *restrict deadline) {
  REAL(pthread_cond_timedwait);
  uint64_t deadline_ns = nanoseconds(deadline);
  clockid_t id = clock_of(deadline_ns);
  struct timespec real = real_deadline(id, deadline_ns);
  int result = real_pthread_cond_timedwait(cond, mutex, &real);
  if (result == ETIMEDOUT) pass_until(id, deadline_ns);
  return result;
}

int sem_timedwait(sem_t *restrict semaphore, const struct timespec *restrict deadline) {
  REAL(sem_timedwait);
  uint64_t deadline_ns = nanoseconds(deadline);
  struct timespec real = real_deadline(CLOCK_REALTIME, deadline_ns);
  int result = real_sem_timedwait(semaphore, &real);
  if (result != 0 && errno == ETIMEDOUT) pass_until(CLOCK_REALTIME, deadline_ns);
  return result;
}

// Rust waits on futexes by calling the kernel itself, not through pthread.
long syscall(long number, ...) {
  REAL(syscall);
  va_list list;
  va_start(list, number);
  long a[6];
  for (int i = 0; i < 6; i++) a[i] = va_arg(list, long);
  va_end(list);
  const struct timespec *timeout = (const struct timespec *)a[3];
  long command = a[1] & FUTEX_CMD_MASK;
  if (number != SYS_futex || !timeout || (command != FUTEX_WAIT && command != FUTEX_WAIT_BITSET)) {
    return real_syscall(number, a[0], a[1], a[2], a[3], a[4], a[5]);
  }
  // FUTEX_WAIT takes how long to wait, and FUTEX_WAIT_BITSET when to stop.
  clockid_t id = a[1] & FUTEX_CLOCK_REALTIME ? CLOCK_REALTIME : CLOCK_MONOTONIC;
  uint64_t now = start_of(id) + elapsed_ns;
  uint64_t deadline_ns = nanoseconds(timeout) + (command == FUTEX_WAIT ? now : 0);
  struct timespec real = *timeout;
  if (command == FUTEX_WAIT_BITSET) real = real_deadline(id, deadline_ns);
  int endless = deadline_ns > now && deadline_ns - now >= endless_wait_ns;
  long result = real_syscall(number, a[0], a[1], a[2], endless ? NULL : &real, a[4], a[5]);
  if (result == -1 && errno == ETIMEDOUT) pass_until(id, deadline_ns);
  return result;
}

int nanosleep(const struct timespec *duration, struct timespec *remaining) {
  REAL(nanosleep);
  struct timespec left = {0, 0};
  int result = real_nanosleep(duration, &left);
  pass(nanoseconds(duration) - (result == 0 ? 0 : nanoseconds(&left)));
  if (remaining) *remaining = left;
  return result;
}

int usleep(useconds_t microseconds) {
  REAL(usleep);
  int result = real_usleep(microseconds);
  pass((uint64_t)microseconds * NS_PER_US);
  return result;
}

unsigned int sleep(unsigned int seconds) {
  REAL(sleep);
  unsigned int left = real_sleep(seconds);
  pass((uint64_t)(seconds - left) * NS_PER_S);
  return left;
}
