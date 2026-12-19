import shared

@external(javascript, "./shared_ffi.mjs", "ceil")
fn ceil(value: Float) -> Int

pub const ttl = 30_000

pub const lock_retry = 1000

pub fn expired(now: Float, modified: Float) {
  now -. modified >. 30_000.0
}

pub type Failure {
  Unauthorized
  Limited(until: Float)
  Http(Int)
  Timeout
  Transport
  Invalid
}

pub type Decision {
  Ready
  Denied
  Rate(count: Int, retry: Float)
  Backoff(count: Int, retry: Float)
}

pub type Read {
  Fetch
  Fresh(at: Float)
  Stale(at: Float)
  Unavailable(at: Float)
  Blocked
}

pub fn settle(
  decision: Decision,
  now: Float,
  fetched: Result(Float, Nil),
  lifetime: Float,
) {
  case decision {
    Denied -> Blocked
    Rate(_, at) if at >. now -> Stale(at)
    Backoff(_, at) if at >. now -> Unavailable(at)
    Ready ->
      case fetched {
        Ok(at) if now -. at <. lifetime -> Fresh(at +. lifetime)
        _ -> Fetch
      }
    _ -> Fetch
  }
}

pub fn failure(previous: Decision, error: Failure, now: Float, jitter: Float) {
  case error {
    Unauthorized -> Denied
    Limited(until) -> {
      let count = case previous {
        Rate(n, _) -> n + 1
        _ -> 1
      }
      let delay = case count {
        1 -> 180_000.0
        2 -> 360_000.0
        3 -> 720_000.0
        _ -> 900_000.0
      }
      Rate(count, retry_at(now +. delay, until))
    }
    _ -> {
      let count = case previous {
        Backoff(n, _) if n < 5 -> n + 1
        Backoff(_, _) -> 5
        _ -> 1
      }
      let base = case count {
        1 -> 30_000.0
        2 -> 60_000.0
        3 -> 120_000.0
        4 -> 240_000.0
        _ -> 480_000.0
      }
      let delay = base *. { 1.0 +. jitter /. 10.0 }
      Backoff(
        count,
        now
          +. case delay >. 300_000.0 {
          True -> 300_000.0
          False -> delay
        },
      )
    }
  }
}

pub fn retry_at(now: Float, date: Float) {
  case date >. now && date <=. 8_640_000_000_000_000.0 {
    True -> date
    False -> now
  }
}

pub fn after_seconds(now: Float, seconds: Float) {
  retry_at(now, now +. seconds *. 1000.0)
}

pub fn short_year(
  future_year: Int,
  short: Int,
  cutoff: Float,
  parse: fn(Int) -> Float,
) {
  let year = future_year / 100 * 100 + short
  let date = parse(year)
  case date >. cutoff {
    True -> parse(year - 100)
    False -> date
  }
}

pub fn message(error: Failure, iso: fn(Float) -> String) {
  case error {
    Unauthorized -> "request failed: HTTP 401"
    Http(code) -> "request failed: HTTP " <> shared.decimal(code)
    Limited(at) -> "request rate limited until " <> iso(at)
    Timeout -> "request timed out"
    Transport -> "request transport failed"
    Invalid -> "response is invalid"
  }
}

pub fn http(status: Int, retry: fn() -> Float) {
  case status {
    429 -> Limited(retry())
    _ -> http_error(status)
  }
}

pub fn http_error(status: Int) {
  case status {
    401 -> Unauthorized
    _ -> Http(status)
  }
}

pub fn exception(timeout: Bool, syntax: Bool) {
  case timeout, syntax {
    True, _ -> Timeout
    _, True -> Invalid
    _, _ -> Transport
  }
}

pub fn redirects(disabled: Bool) {
  case disabled {
    True -> 0
    False -> 5
  }
}

pub fn redirect(status: Int) {
  case status {
    301 | 302 | 303 | 307 | 308 -> True
    _ -> False
  }
}

pub fn allowed(
  left: Int,
  protocol: String,
  origin: String,
  next_protocol: String,
  next_origin: String,
) {
  left > 0 && protocol == next_protocol && origin == next_origin
}

pub type Session {
  Initial
  Tracking(String)
  Retrying(String)
  Missing
  Broken
}

pub type Snapshot {
  Loading
  Success(stale: Bool)
  ErrorState
  Quiet
}

pub type Event {
  Resolved(String)
  NoCredentials
  ReadFailed
  Received(has_value: Bool, limited: Bool, failed: Bool)
}

pub type Effect {
  Report(operation: String, reason: String)
  Silent
}

pub type Transition {
  Transition(session: Session, snapshot: Snapshot, effect: Effect)
}

pub fn update(session, event) {
  case event {
    NoCredentials ->
      local(session, Missing, "resolve", "usage credentials unavailable")
    ReadFailed ->
      case session {
        Retrying(_) -> Transition(Broken, ErrorState, Silent)
        _ ->
          local(session, Broken, "refresh", "unable to resolve or read usage")
      }
    Resolved(identity) if session == Broken ->
      Transition(Retrying(identity), Loading, Silent)
    Resolved(identity) -> {
      let next = Tracking(identity)
      let snapshot = case session == Initial || session == next {
        True -> Quiet
        False -> Loading
      }
      Transition(next, snapshot, Silent)
    }
    Received(value, limited, failed) -> {
      let snapshot = case value, limited || failed {
        True, _ -> Success(limited)
        False, True -> ErrorState
        False, False -> Quiet
      }
      let next = case session {
        Retrying(identity) -> Tracking(identity)
        _ -> session
      }
      Transition(next, snapshot, Silent)
    }
  }
}

fn local(session, next, operation, reason) {
  let effect = case session == next {
    True -> Silent
    False -> Report(operation, reason)
  }
  Transition(next, ErrorState, effect)
}

pub fn delay(at: Float, now: Float) {
  case at -. now {
    remaining if remaining >=. 30_000.0 -> 30_000
    remaining if remaining <=. 0.0 -> 0
    remaining -> ceil(remaining)
  }
}
