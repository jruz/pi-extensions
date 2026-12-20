import cache_alert as cache

pub fn main() {
  lifecycle("openai-codex", 3_600_000)
  lifecycle("openai", 3_600_000)
  lifecycle("anthropic", 3_600_000)
  lifecycle("deepseek", 7_200_000)
  branch_selection()
  assert cache.update(cache.Shutdown, 0) == [cache.Clear]
}

fn lifecycle(provider: String, window: Int) {
  let first = cache.Reply(provider, "test", "stop", True, 1000)
  let deadline = 1000 + window
  let start = cache.Refresh(provider, "test", [first])
  assert cache.update(start, 1000)
    == [cache.Clear, cache.Schedule(deadline, window - 300_000)]
  assert cache.update(start, deadline - 300_001)
    == [cache.Clear, cache.Schedule(deadline, 1)]
  let tick = cache.Tick(deadline)
  assert cache.update(tick, deadline - 300_000)
    == [
      cache.Warning("Prompt cache may expire in 5 min"),
      cache.Schedule(deadline, 60_000),
    ]
  assert cache.update(tick, deadline - 239_999)
    == [
      cache.Warning("Prompt cache may expire in 4 min"),
      cache.Schedule(deadline, 59_999),
    ]
  assert cache.update(tick, deadline - 1)
    == [
      cache.Warning("Prompt cache may expire in 1 min"),
      cache.Schedule(deadline, 1),
    ]
  let expired =
    cache.Expired("Prompt cache expired!", "run /reference to continue")
  assert cache.update(tick, deadline) == [expired]
  assert cache.update(start, deadline + 1) == [cache.Clear, expired]
  let next = cache.Reply(..first, timestamp: deadline)
  assert cache.update(cache.Refresh(provider, "test", [next, first]), deadline)
    == [cache.Clear, cache.Schedule(deadline + window, window - 300_000)]
}

fn branch_selection() {
  let reply = cache.Reply("openai", "a", "toolUse", False, 10)
  let branch = [
    cache.Reply(..reply, reason: "error", timestamp: 14),
    cache.Reply(..reply, reason: "aborted", timestamp: 13),
    cache.Reply(..reply, provider: "deepseek", timestamp: 12),
    cache.Reply(..reply, model: "b", timestamp: 11),
    reply,
  ]
  assert cache.update(cache.Refresh("openai", "a", branch), 10)
    == [cache.Clear, cache.Schedule(3_600_010, 3_300_000)]
  assert cache.update(cache.Refresh("openai", "missing", branch), 10)
    == [cache.Clear]
  let cached = cache.Reply("anthropic", "a", "length", True, 10)
  assert cache.update(cache.Refresh("anthropic", "a", [cached]), 10)
    == [cache.Clear, cache.Schedule(3_600_010, 3_300_000)]
  let uncached = cache.Reply(..cached, cached: False, timestamp: 11)
  assert cache.update(cache.Refresh("anthropic", "a", [uncached, cached]), 11)
    == [cache.Clear]
  assert cache.update(
      cache.Refresh("other", "a", [cache.Reply(..cached, provider: "other")]),
      10,
    )
    == [cache.Clear]
}
