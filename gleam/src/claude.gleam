pub type Message {
  Message(role: String, texts: List(String))
}

pub type Event {
  RequestStarted(api: String, key: String)
  PayloadReceived(messages: List(Message), system: List(String))
  UsageReceived(utilization: Float)
}

pub type Effect {
  UnsupportedApi
  Stream(billing: Bool)
  Preserve
  Prepend(header: String)
  Remaining(percent: Float)
}

pub fn cache_retention(requested: String) -> String {
  case requested {
    "none" -> "none"
    _ -> "long"
  }
}

pub fn update(event: Event) -> Effect {
  case event {
    RequestStarted("anthropic-messages", key) ->
      Stream(starts_with(key, "sk-ant-oat"))
    RequestStarted(..) -> UnsupportedApi
    PayloadReceived(messages, system) -> billing(messages, system)
    UsageReceived(used) if used >=. 100.0 -> Remaining(0.0)
    UsageReceived(used) -> Remaining(100.0 -. used)
  }
}

const prefix = "x-anthropic-billing-header:"

const version = "2.1.280"

fn billing(messages: List(Message), system: List(String)) -> Effect {
  case messages {
    [] | [Message("user", []), ..] | [Message("user", ["", ..]), ..] -> Preserve
    [Message("user", [text, ..]), ..] ->
      case has_header(system) {
        True -> Preserve
        False -> Prepend(header(text))
      }
    [_, ..rest] -> billing(rest, system)
  }
}

fn has_header(system: List(String)) -> Bool {
  case system {
    [] -> False
    [text, ..rest] -> starts_with(text, prefix) || has_header(rest)
  }
}

fn digit(text: String, index: Int) -> String {
  case char_at(text, index) {
    "" -> "0"
    char -> char
  }
}

fn header(text: String) -> String {
  let sample = digit(text, 4) <> digit(text, 7) <> digit(text, 20)
  let suffix = hash_prefix("59cf53e54c78" <> sample <> version, 3)
  prefix
  <> " cc_version="
  <> version
  <> "."
  <> suffix
  <> "; cc_entrypoint=sdk-cli; cch="
  <> hash_prefix(text, 5)
  <> ";"
}

@external(javascript, "./strings.mjs", "startsWith")
fn starts_with(text: String, prefix: String) -> Bool

@external(javascript, "./claude_js.mjs", "charAt")
fn char_at(text: String, index: Int) -> String

fn hash_prefix(text: String, length: Int) -> String {
  let digest = hash("sha256", text)
  take(digest, length)
}

@external(javascript, "node:crypto", "hash")
fn hash(algorithm: String, text: String) -> String

@external(javascript, "./claude_js.mjs", "take")
fn take(text: String, length: Int) -> String
