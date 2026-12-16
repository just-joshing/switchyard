// The LaunchAgent's program. macOS asks the process responsible for a connection, not the one
// making it, before letting it reach the local network, and a launchd job is responsible for
// everything it starts. Homebrew's node has no bundle, so macOS can't ask about it and silently
// refuses every LAN connection from sessions. This launcher lives in an app bundle that can be
// allowed once, in System Settings > Privacy & Security > Local Network.
//
// The grant only holds while this process is alive, and the runtime host outlives broker restarts,
// so the launcher restarts the broker itself instead of exiting and leaving that to launchd.
#include <errno.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char **environ;
static volatile sig_atomic_t stopping;
static volatile pid_t child;

static void forward(int sig) {
  stopping = 1;
  if (child > 0) kill(child, sig);
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "usage: %s program [args...]\n", argv[0]);
    return 64;
  }
  struct sigaction sa = {0};
  sa.sa_handler = forward;
  sigemptyset(&sa.sa_mask);
  int sigs[] = {SIGTERM, SIGINT, SIGHUP, SIGQUIT};
  for (size_t i = 0; i < sizeof sigs / sizeof *sigs; i++) sigaction(sigs[i], &sa, NULL);

  for (;;) {
    time_t started = time(NULL);
    pid_t pid;
    int err = posix_spawn(&pid, argv[1], NULL, NULL, argv + 1, environ);
    if (err) {
      fprintf(stderr, "switchyard-broker: %s: %s\n", argv[1], strerror(err));
      return 127;
    }
    child = pid;
    if (stopping) kill(pid, SIGTERM);
    int status;
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
    child = 0;
    int code = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
    // 0 is a deliberate stop; a signal to this launcher is launchd stopping the job.
    if (stopping || code == 0) return code;
    // Same throttle launchd applies to a job that keeps dying.
    if (time(NULL) - started < 10) sleep(10);
    if (stopping) return code;
    fprintf(stderr, "switchyard-broker: broker exited with %d; starting it again\n", code);
  }
}
