@external(javascript, "./strings.mjs", "decimal")
fn decimal(value: Int) -> String

@external(javascript, "./footer_values_js.mjs", "ceil")
fn ceil(value: Float) -> Int

@external(javascript, "./footer_values_js.mjs", "round")
fn round(value: Float) -> Int

@external(javascript, "./footer_values_js.mjs", "number")
fn number(value: Int) -> Float

@external(javascript, "./footer_values_js.mjs", "repeat")
fn repeat(text: String, count: Int) -> String

@external(javascript, "./footer_values_js.mjs", "fixed")
fn fixed(value: Float, digits: Int) -> String

@external(javascript, "./footer_values_js.mjs", "trimZeros")
fn trim_zeros(text: String) -> String

@external(javascript, "./footer_values_js.mjs", "count")
fn count(text: String, pattern: String) -> Int

@external(javascript, "./footer_values_js.mjs", "partition")
fn partition(text: String, separator: String) -> #(String, Bool, String)

@external(javascript, "./footer_values_js.mjs", "tail")
fn tail(text: String, separator: String) -> String

@external(javascript, "./footer_values_js.mjs", "includes")
fn includes(text: String, part: String) -> Bool

pub type Percent {
  Unknown
  Percent(Float)
}

pub const progress_width = 10

fn clamp(value: Float) -> Float {
  case value {
    v if v <. 0.0 -> 0.0
    v if v >. 100.0 -> 100.0
    v -> v
  }
}

fn segments(percent: Percent, width: Int) -> #(String, String) {
  let filled = case percent {
    Unknown -> 0
    Percent(value) -> ceil(clamp(value) /. 100.0 *. number(width))
  }
  #(repeat("━", filled), repeat("─", width - filled))
}

pub fn progress_bar(percent: Percent, width: Int) -> String {
  let #(filled, empty) = segments(percent, width)
  filled <> empty
}

pub fn colored_bar(
  fg: fn(String, String) -> String,
  percent: Percent,
  color: String,
) -> String {
  let #(filled, empty) = segments(percent, progress_width)
  fg(color, filled) <> fg("dim", empty)
}

pub fn context_bar_color(level: String) -> String {
  case level {
    "stop" -> "error"
    "warning" -> "warning"
    "normal" -> "success"
    _ -> "dim"
  }
}

pub fn usage_bar_color(percent: Percent) -> String {
  case percent {
    Unknown -> "dim"
    Percent(v) if v <. 20.0 -> "error"
    Percent(v) if v <=. 40.0 -> "warning"
    Percent(_) -> "success"
  }
}

pub fn format_percent(percent: Percent) -> String {
  case percent {
    Unknown -> "--"
    Percent(v) -> { v |> clamp |> round |> decimal } <> "%"
  }
}

pub fn format_tokens(tokens: Int) -> String {
  case tokens {
    n if n < 1000 -> decimal(n)
    n if n < 999_500 -> { number(n) /. 1000.0 |> round |> decimal } <> "k"
    n -> fixed(number(n) /. 1_000_000.0, 1) <> "m"
  }
}

pub fn format_money(amount: Float) -> String {
  case amount >=. 0.01 {
    True -> "$" <> fixed(amount, 2)
    False -> "$" <> { fixed(amount, 6) |> trim_zeros }
  }
}

pub fn currency_prefix(currency: String) -> String {
  case currency {
    "CNY" -> "¥"
    "EUR" -> "€"
    "USD" -> "$"
    other -> other <> " "
  }
}

pub fn parse_plan_progress(content: String) -> #(Int, Int) {
  let done = count(content, "^\\s*- \\[[xX]\\]")
  let pending = count(content, "^\\s*- \\[ \\]")
  #(done, done + pending)
}

pub fn format_duration(resets_at: Float, now: Float) -> String {
  case ceil({ resets_at *. 1000.0 -. now } /. 60_000.0) {
    m if m <= 0 -> "0m"
    m if m < 60 -> decimal(m) <> "m"
    m if m < 1440 -> decimal(m / 60) <> "h" <> remainder(m % 60, "m")
    m -> decimal(m / 1440) <> "d" <> remainder(m % 1440 / 60, "h")
  }
}

fn remainder(value: Int, unit: String) -> String {
  case value {
    0 -> ""
    n -> " " <> decimal(n) <> unit
  }
}

pub fn model_name_parts(
  model: String,
  claude: Bool,
) -> #(String, String, String, String) {
  case claude, partition(model, "opus") {
    True, #(before, True, after) -> #(before, "opus", after, "warning")
    _, _ -> {
      let #(prefix, suffix) = model_parts(model)
      #(prefix, suffix, "", model_color(model))
    }
  }
}

fn model_parts(model: String) -> #(String, String) {
  case model {
    "deepseek-" <> rest -> #("", rest)
    "gpt-" <> rest ->
      case partition(rest, "-") {
        #(version, True, suffix) if version != "" -> #(
          "gpt-" <> version <> "-",
          suffix,
        )
        _ -> #(model, "")
      }
    _ -> #(model, "")
  }
}

fn model_color(model: String) -> String {
  case tail(model, "-"), includes(model, "vision") {
    "-terra", _ | "-luna", _ -> "accent"
    "-sol", _ -> "warning"
    "-astra", _ -> "error"
    _, True -> "purple"
    "-flash", _ -> "accent"
    "-pro", _ -> "warning"
    _, _ -> "purple"
  }
}

pub fn display_path(parent: String, directory: String) -> String {
  ".../" <> parent <> "/" <> directory
}
