import woodpecker as ci

@external(javascript, "./woodpecker_js.mjs", "ceil")
fn ceil(ms: Float) -> Int

@external(javascript, "./woodpecker_js.mjs", "exact")
fn matches(text: String, pattern: String) -> Bool

pub fn diagnostic(message) {
  case
    matches(
      message,
      "^woodpecker: (HTTP [1-5]\\d{2}|network failure|request timeout|invalid JSON|invalid Retry-After)$",
    )
  {
    True -> message
    False ->
      "woodpecker: request failed; check connectivity, configuration and API permissions"
  }
}

pub type Failure {
  Http(Int)
  Timeout
  Network
  InvalidJson
  Other
}

pub type Decision {
  Reject(reason: String)
  Retry(message: String)
}

pub fn decide(error, attempt) {
  let #(message, retryable) = case error {
    Http(code) -> #("HTTP " <> ci.decimal(code), code == 429 || code >= 500)
    Timeout -> #("request timeout", True)
    Network -> #("network failure", True)
    InvalidJson -> #("invalid JSON", False)
    Other -> #("network failure", False)
  }
  let reason = "woodpecker: " <> message
  case retryable && attempt < 4 {
    True -> Retry(reason)
    False -> Reject(reason)
  }
}

fn backoff(attempt) {
  case attempt {
    0 -> 1000.0
    _ -> 2.0 *. backoff(attempt - 1)
  }
}

pub fn delay(attempt, jitter, minimum) {
  let wait = backoff(attempt) *. { 1.0 +. jitter *. 0.25 }
  case wait <. minimum {
    True -> minimum
    False -> wait
  }
}

pub fn report(message, attempt, delay) {
  let ms = ceil(delay)
  message
  <> "; retry "
  <> ci.decimal(attempt + 1)
  <> "/4 in "
  <> ci.decimal(ms)
  <> "ms"
}
