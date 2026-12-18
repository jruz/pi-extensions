@external(javascript, "./strings.mjs", "startsWith")
fn starts_with(value: String, prefix: String) -> Bool

pub type Selection(a) {
  Selected(entry: #(String, a))
  Unknown(selection: String)
}

pub fn select(
  entries: List(#(String, a)),
  active: String,
  selection: String,
) -> Selection(a) {
  case entries {
    [] -> Unknown(selection)
    [#(name, _) as entry, ..rest] -> {
      let matches = case selection {
        "" -> name != active
        _ -> name == selection
      }
      case matches {
        True -> Selected(entry)
        False -> select(rest, active, selection)
      }
    }
  }
}

pub fn completions(names: List(String), prefix: String) -> List(String) {
  case names {
    [] -> []
    [name, ..rest] -> {
      let tail = completions(rest, prefix)
      case starts_with(name, prefix) {
        True -> [name, ..tail]
        False -> tail
      }
    }
  }
}

pub type Login(a) {
  Login(id: String, credential: a)
}

pub type Event(a) {
  Command(idle: Bool, args: String)
  StatusRequested(Login(a), List(#(String, Login(a))))
  SwapRequested(Login(a), List(#(String, Login(a))))
}

pub type Effect(a) {
  Busy
  ReadForSwap(selection: String)
  Invalid(message: String)
  Status(active: String, names: List(String))
  SelectAccount(active: String, saved: List(#(String, a)))
}

pub fn update(event: Event(a)) -> Effect(a) {
  case event {
    Command(False, _) -> Busy
    Command(True, args) -> ReadForSwap(args)
    StatusRequested(current, accounts) | SwapRequested(current, accounts) ->
      case accounts {
        [#(_, left), #(_, right)] if left.id == right.id ->
          Invalid(
            "account credentials: saved logins must identify different accounts",
          )
        [#(first, left), #(second, right)] if current.id == left.id ->
          resolve(event, first, #(first, current.credential), #(
            second,
            right.credential,
          ))
        [#(first, left), #(second, right)] if current.id == right.id ->
          resolve(event, second, #(first, left.credential), #(
            second,
            current.credential,
          ))
        [_, _] ->
          Invalid(
            "account credentials: active login matches neither saved account",
          )
        _ ->
          Invalid(
            "account credentials: codex-account-swap must contain two named OAuth entries",
          )
      }
  }
}

fn resolve(
  event: Event(a),
  active: String,
  first: #(String, a),
  second: #(String, a),
) -> Effect(a) {
  case event {
    SwapRequested(_, _) -> SelectAccount(active, [first, second])
    _ -> Status(active, [first.0, second.0])
  }
}
