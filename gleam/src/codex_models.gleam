pub const login = "Codex discovery: ChatGPT login required"

pub const account = "Codex discovery: account ID missing"

pub type Session(a) {
  Idle
  Active(a)
}

pub type Event(a) {
  RefreshRequested(a, Bool)
  SessionShutdown
}

pub type Effect(a) {
  Abort(a)
  Refresh
  Report(String)
}

pub fn update(
  session: Session(a),
  event: Event(a),
) -> #(Session(a), List(Effect(a))) {
  let #(next, effects) = case event {
    RefreshRequested(request, True) -> #(Active(request), [Refresh])
    RefreshRequested(_, False) -> #(Idle, [Report(login)])
    SessionShutdown -> #(Idle, [])
  }
  case session {
    Idle -> #(next, effects)
    Active(previous) -> #(next, [Abort(previous), ..effects])
  }
}

pub type Action {
  Discover
  Restore
  Keep
}

pub fn refresh(live: Bool, network: Bool, force: Bool, stored: Bool) -> Action {
  case network && force, live, stored {
    True, _, _ -> Discover
    False, False, True -> Restore
    _, _, _ -> Keep
  }
}

pub const deadline = 10_000

pub fn transient(status: Int) -> Bool {
  status == 408 || status == 429 || { status >= 500 && status <= 599 }
}

pub fn retry(
  attempt: Int,
  random: Float,
  after: Float,
  remaining: Float,
) -> Float {
  let base = case attempt {
    1 -> 250.0
    2 -> 500.0
    _ -> 1000.0
  }
  let jitter = base *. { 0.5 +. random *. 0.5 }
  let delay = case after >. jitter {
    True -> after
    False -> jitter
  }
  case attempt < 4 && delay <. remaining {
    True -> delay
    False -> 0.0
  }
}
