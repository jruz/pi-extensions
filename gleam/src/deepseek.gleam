@external(javascript, "./deepseek_js.mjs", "utc")
fn utc(timestamp: Int) -> #(Int, Int)

pub fn is_peak_hour(timestamp: Int) -> Bool {
  case utc(timestamp) {
    #(0, _) | #(6, _) -> False
    #(_, hour) -> { hour >= 1 && hour < 4 } || { hour >= 6 && hour < 10 }
  }
}

pub fn spend(total: Float, timestamp: Int) -> Float {
  case is_peak_hour(timestamp) {
    True -> total *. 2.0
    False -> total
  }
}

pub type Rates {
  Rates(input: Float, output: Float, cache_read: Float, cache_write: Float)
}

pub type Definition {
  Definition(name: String, images: Bool, cost: Rates)
}

const flash = "deepseek-flash"

const pro = "deepseek-v4-pro"

const known = [flash, pro]

const flash_rates = Rates(0.15, 0.6, 0.003, 0.0)

@external(javascript, "./deepseek_js.mjs", "title")
fn title(id: String, prefix: String, brand: String) -> String

pub fn definition(id: String) -> Definition {
  case id {
    id if id == flash -> Definition("DeepSeek Flash", True, flash_rates)
    id if id == pro ->
      Definition("DeepSeek V4 Pro", False, Rates(0.66, 1.98, 0.022, 0.0))
    _ -> Definition(title(id, "deepseek-", "DeepSeek "), False, flash_rates)
  }
}

fn include(ids: List(String), id: String) -> List(String) {
  case ids {
    [] -> [id]
    [head, ..] if head == id -> ids
    [head, ..tail] -> [head, ..include(tail, id)]
  }
}

fn merge(ids: List(String), result: List(String)) -> List(String) {
  case ids {
    [] -> result
    [id, ..tail] -> {
      let next = include(result, id)
      merge(tail, next)
    }
  }
}

pub fn catalog(ids: List(String)) -> List(String) {
  let discovered = merge(ids, [])
  merge(known, discovered)
}

type Discovery(request) {
  Idle
  Active(request)
}

pub opaque type Model(request) {
  Model(started: Bool, ids: List(String), discovery: Discovery(request))
}

pub fn initial() -> Model(request) {
  Model(False, known, Idle)
}

pub fn ids(model: Model(request)) -> List(String) {
  model.ids
}

pub type Event(request) {
  SessionStarted
  RefreshRequested
  RefreshStarted(request)
  RefreshSettled(request)
  Registered(List(String))
  SessionShutdown
}

pub type Effect(request) {
  None
  Refresh
  Join(request: request)
  Abort(request: request)
}

@external(javascript, "./deepseek_js.mjs", "identical")
fn identical(a: request, b: request) -> Bool

pub fn update(
  model: Model(request),
  event: Event(request),
) -> #(Model(request), Effect(request)) {
  let idle = #(model, None)
  let cleared = #(Model(..model, discovery: Idle), None)
  case event, model.discovery {
    SessionStarted, _ if model.started -> idle
    SessionStarted, _ -> #(Model(..model, started: True), Refresh)
    Registered(ids), _ -> #(Model(..model, ids: ids), None)
    RefreshRequested, Active(request) -> #(model, Join(request))
    RefreshRequested, Idle -> #(model, Refresh)
    RefreshStarted(request), _ -> #(
      Model(..model, discovery: Active(request)),
      None,
    )
    RefreshSettled(request), Active(active) ->
      case identical(request, active) {
        True -> cleared
        False -> idle
      }
    SessionShutdown, Active(request) -> #(
      Model(..model, discovery: Idle),
      Abort(request),
    )
    SessionShutdown, Idle | RefreshSettled(_), Idle -> idle
  }
}

fn join(items: List(String), separator: String) -> String {
  case items {
    [] -> ""
    [last] -> last
    [head, ..tail] -> head <> separator <> join(tail, separator)
  }
}

pub fn models(model: Model(request)) -> String {
  "Models: " <> join(model.ids, ", ")
}

pub fn status(model: Model(request), configured: Bool, url: String) -> String {
  let auth = case configured {
    True -> "configured"
    False -> "not configured"
  }
  "Auth:   " <> auth <> "\nBase:   " <> url <> "\n" <> models(model)
}

pub type Balance {
  Balance(currency: String, total: String, granted: String, topped_up: String)
}

pub fn balance(available: Bool, entries: List(Balance)) -> String {
  let label = case available {
    True -> "yes"
    False -> "NO"
  }
  balances(entries, "DeepSeek balance — available: " <> label)
}

fn balances(entries: List(Balance), text: String) -> String {
  case entries {
    [] -> text
    [Balance(currency, total, granted, topped), ..rest] ->
      balances(
        rest,
        text
          <> "\n  "
          <> currency
          <> ": total "
          <> total
          <> " (granted "
          <> granted
          <> " + topped-up "
          <> topped
          <> ")",
      )
  }
}
