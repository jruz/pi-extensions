@external(javascript, "./strings.mjs", "decimal")
fn decimal(number: Int) -> String

const minute = 60_000

pub type Reply {
  Reply(
    provider: String,
    model: String,
    reason: String,
    cached: Bool,
    timestamp: Int,
  )
}

pub type Event {
  Refresh(provider: String, model: String, newest_first: List(Reply))
  Tick(deadline: Int)
  Shutdown
}

pub type Effect {
  Clear
  Schedule(deadline: Int, delay: Int)
  Warning(message: String)
  Expired(message: String, hint: String)
}

pub fn update(event: Event, now: Int) -> List(Effect) {
  case event {
    Shutdown -> [Clear]
    Refresh(provider, model, replies) -> [
      Clear,
      ..latest(provider, model, replies, now)
    ]
    Tick(deadline) -> countdown(deadline, now)
  }
}

fn latest(
  provider: String,
  model: String,
  replies: List(Reply),
  now: Int,
) -> List(Effect) {
  case replies {
    [] -> []
    [reply, ..rest] ->
      case reply.reason {
        "stop"
          | "length"
          | "toolUse"
          if reply.provider == provider && reply.model == model
        -> window(reply, now)
        _ -> latest(provider, model, rest, now)
      }
  }
}

fn window(reply: Reply, now: Int) -> List(Effect) {
  case reply.provider {
    "anthropic" if !reply.cached -> []
    "anthropic" | "openai" | "openai-codex" ->
      countdown(reply.timestamp + 60 * minute, now)
    "deepseek" -> countdown(reply.timestamp + 120 * minute, now)
    _ -> []
  }
}

fn countdown(deadline: Int, now: Int) -> List(Effect) {
  let remaining = deadline - now
  case remaining {
    _ if remaining <= 0 -> [
      Expired("Prompt cache expired!", "run /reference to continue"),
    ]
    _ if remaining > 5 * minute -> [Schedule(deadline, remaining - 5 * minute)]
    _ -> {
      let minutes = { remaining - 1 } / minute + 1
      let warning = "Prompt cache may expire in " <> decimal(minutes) <> " min"
      [
        Warning(warning),
        Schedule(deadline, remaining - { minutes - 1 } * minute),
      ]
    }
  }
}
