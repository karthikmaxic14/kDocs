package com.karthikdocs.common.ratelimit;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.stereotype.Component;

/**
 * Fixed-window attempt counter, in memory. Enough for one API instance; with
 * several instances behind a load balancer this moves to a shared store
 * (PostgreSQL or Redis) — keep callers on this class so that swap stays local.
 */
@Component
public class RateLimiter {

  private record Window(Instant start, int count) {}

  private final ConcurrentHashMap<String, Window> windows = new ConcurrentHashMap<>();
  private final Clock clock;

  public RateLimiter(Clock clock) {
    this.clock = clock;
  }

  /**
   * Count one attempt for key. Returns 0 when allowed, otherwise the seconds
   * until the window resets (for Retry-After).
   */
  public long tryAcquire(String key, int limit, Duration window) {
    Instant now = clock.instant();
    Window w = windows.compute(key, (k, cur) ->
        cur == null || !now.isBefore(cur.start().plus(window)) ? new Window(now, 1) : new Window(cur.start(), cur.count() + 1));
    if (windows.size() > 50_000) {
      windows.entrySet().removeIf(e -> !now.isBefore(e.getValue().start().plus(window)));
    }
    if (w.count() <= limit) return 0;
    return Math.max(1, Duration.between(now, w.start().plus(window)).toSeconds());
  }

  /** Forget a key (e.g. clear the per-email failure count after a good sign-in). */
  public void reset(String key) {
    windows.remove(key);
  }
}
