pub type Event {
  Clear
  Reference
}

pub type Command {
  Command(name: String, description: String, event: Event)
}

pub type Effect {
  StartEmpty
  StartWithMessage(prompt: String)
}

pub fn commands() -> List(Command) {
  [
    Command(
      "reference",
      "Continue the current conversation in a fresh session",
      Reference,
    ),
    Command("clear", "Start a new session", Clear),
    Command("clw", "Alias for /clear", Clear),
  ]
}

pub fn update(event: Event, session_id: fn() -> String) -> Effect {
  case event {
    Clear -> StartEmpty
    Reference ->
      StartWithMessage(
        "Continue the previous session. Read it with:\n`agent-sessions read "
        <> session_id()
        <> " --jsonl`",
      )
  }
}
