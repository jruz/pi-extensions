@external(javascript, "./strings.mjs", "decimal")
pub fn decimal(n: Int) -> String

@external(javascript, "./shared_ffi.mjs", "floor")
fn floor(n: Float) -> Int

@external(javascript, "./shared_ffi.mjs", "fixed")
fn fixed(n: Float, precision: Int) -> String

@external(javascript, "./shared_ffi.mjs", "ratio")
fn ratio(n: Int, d: Int) -> Float

pub fn duration(seconds: Float) {
  case seconds <. 60.0 {
    True -> fixed(seconds, 1) <> "s"
    False -> {
      let whole = floor(seconds)
      let minutes = whole / 60
      let suffix = decimal(minutes % 60) <> "m " <> decimal(whole % 60) <> "s"
      case minutes {
        m if m < 60 -> suffix
        _ -> decimal(minutes / 60) <> "h " <> suffix
      }
    }
  }
}

pub fn log_directory(state: String, absolute: Bool, home: String) {
  case absolute {
    True -> state <> "/pi/log"
    False -> home <> "/.local/state/pi/log"
  }
}

pub fn failed(reason: String) {
  reason == "error" || reason == "aborted"
}

pub type Entry {
  Entry(kind: String, role: String, reason: String)
}

pub fn last_failed(newest_first: List(Entry)) {
  case newest_first {
    [] -> False
    [Entry("message", "assistant", reason), ..] -> failed(reason)
    [_, ..rest] -> last_failed(rest)
  }
}

pub type Turn {
  Turn(
    reason: String,
    input: Int,
    read: Int,
    write: Int,
    output: Int,
    total: Int,
  )
}

pub type Level {
  Normal
  Warning
  Stop
}

pub type Budget {
  Budget(level: Level, percent: Float, tokens: Int, window: Int)
}

fn prompt(turns: List(Turn)) {
  case turns {
    [] -> 0
    [Turn(reason, i, r, w, o, t), ..rest] ->
      case !failed(reason) && { i > 0 || r > 0 || w > 0 || o > 0 || t > 0 } {
        True -> i + r + w
        False -> prompt(rest)
      }
  }
}

pub fn budget(size: Int, newest_first: List(Turn)) {
  let window = case size > 400_000 {
    True -> 400_000
    False -> size
  }
  let tokens = prompt(newest_first)
  let level = case tokens {
    n if n * 4 >= window * 3 -> Stop
    n if n * 2 >= window -> Warning
    _ -> Normal
  }
  Budget(level, ratio(tokens, window) *. 100.0, tokens, window)
}

pub const visibility_event = "tools:visibility"

pub const preview_keys = ["command", "path", "query", "url", "action"]

pub const label_keys = [
  "command",
  "path",
  "query",
  "url",
  "action",
  "name",
  "id",
]

pub fn argument(keys: List(String), lookup: fn(String) -> Result(String, Nil)) {
  case keys {
    [] -> ""
    [key, ..rest] ->
      case lookup(key) {
        Ok(value) -> value
        Error(Nil) -> argument(rest, lookup)
      }
  }
}

pub fn preview(
  value: String,
  parse: fn(String) -> Result(String, Nil),
  partial: fn(String, List(String)) -> String,
) {
  case value {
    "{" <> _ ->
      case parse(value) {
        Ok(label) -> label
        Error(Nil) -> partial(value, preview_keys)
      }
    _ -> value
  }
}

pub fn include(items: List(String), item: String, keep: Bool) {
  case items {
    [] ->
      case keep {
        True -> [item]
        False -> []
      }
    [first, ..rest] if first == item ->
      case keep {
        True -> items
        False -> rest
      }
    [first, ..rest] -> [first, ..include(rest, item, keep)]
  }
}

pub fn contains(items: List(String), item: String) {
  case items {
    [] -> False
    [first, ..] if first == item -> True
    [_, ..rest] -> contains(rest, item)
  }
}
