@external(javascript, "./strings.mjs", "startsWith")
fn starts_with(value: String, prefix: String) -> Bool

pub type Session(a) {
  Offline
  Online(registration: a)
}

pub type Event(a) {
  Started(cwd: String, root: String, separator: String)
  Registered(a)
  Tool
  Context
  Shutdown
}

pub type Effect(a) {
  None
  Start(path: String)
  Execute(registration: a)
  Record(registration: a)
  Stop(registration: a)
}

pub fn update(model: Session(a), event: Event(a)) -> #(Session(a), Effect(a)) {
  case model, event {
    _, Started(cwd, root, separator) ->
      case cwd == root || starts_with(cwd, root <> separator) {
        True -> #(model, Start(cwd))
        False -> #(model, None)
      }
    _, Registered(registration) -> #(Online(registration), None)
    Online(registration), Tool -> #(model, Execute(registration))
    Online(registration), Context -> #(model, Record(registration))
    Online(registration), Shutdown -> #(Offline, Stop(registration))
    Offline, _ -> #(Offline, None)
  }
}

pub type Action {
  Identify
  ListPeers
  ReadHistory(limit: Int, offset: Int)
  Send(to: String, body: String, urgent: Bool, reply: List(String))
  Invalid(reason: String)
}

pub fn action(
  name: String,
  to: List(String),
  body: List(String),
  priority: List(String),
  reply: List(String),
  limit: List(Int),
  offset: List(Int),
) {
  case name, to, body, reply {
    "me", _, _, _ -> Identify
    "peers", _, _, _ -> ListPeers
    "history", _, _, _ -> ReadHistory(first(limit, 20), first(offset, 0))
    _, [], _, _ -> Invalid("messenger: to is required")
    _, _, [], _ -> Invalid("messenger: message is required")
    "reply", _, _, [] -> Invalid("messenger: replyTo is required for replies")
    _, [id, ..], [text, ..], _ -> Send(id, text, priority == ["urgent"], reply)
  }
}

fn first(values: List(a), default: a) {
  case values {
    [] -> default
    [value, ..] -> value
  }
}
