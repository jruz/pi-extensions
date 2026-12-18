import deepseek
import footer_process as process

pub type Phase {
  Created
  Active
  Stopped
}

pub type Provider {
  Codex
  Claude
  DeepSeek
}

pub type Lifecycle {
  Cleanup
  Install
}

pub type Context {
  ReadProvider
  ReadBranch
  Skip
}

pub fn lifecycle(installed: Bool, mode: String) -> List(Lifecycle) {
  let next = case mode {
    "tui" -> [Install]
    _ -> []
  }
  case installed {
    True -> [Cleanup, ..next]
    False -> next
  }
}

pub fn context(phase: Phase, model_selected: Bool) -> Context {
  case phase, model_selected {
    Stopped, _ -> Skip
    _, True -> ReadProvider
    _, False -> ReadBranch
  }
}

pub fn provider(name: String) -> Provider {
  case name {
    "anthropic" -> Claude
    "deepseek" -> DeepSeek
    _ -> Codex
  }
}

pub type Optional(a) {
  Present(value: a)
  Absent
}

pub type Cache {
  Cache(cached: Int, total: Int)
}

pub fn prompt_cache(
  reason: String,
  input: Int,
  read: Int,
  written: Int,
) -> Optional(Cache) {
  let total = input + read + written
  case reason, total {
    "error", _ | "aborted", _ | _, 0 -> Absent
    _, _ -> Present(Cache(read, total))
  }
}

pub fn spend(messages: List(#(Float, Int))) -> Float {
  sum(messages, 0.0)
}

fn sum(messages, total) {
  case messages {
    [] -> total
    [#(cost, timestamp), ..rest] ->
      sum(rest, total +. deepseek.spend(cost, timestamp))
  }
}

pub type Model(plan, usage, cache) {
  Model(
    phase: Phase,
    provider: Provider,
    generation: Int,
    usage: Optional(usage),
    revision: Int,
    plan: plan,
    cache: Optional(cache),
    processes: process.Processes,
    reported: List(String),
  )
}

pub type Message(plan, usage, cache, error, failure) {
  Start
  Stop
  RefreshPlan
  Tree(Optional(cache))
  Select(Provider)
  AccountChanged
  SetCache(Optional(cache))
  Assistant(Optional(cache))
  Usage(Int, usage)
  PlanRead(Int, Result(plan, error))
  PlanReported(Int, plan)
  Process(process.Event)
  Observed(List(#(String, failure)))
  RequestRedraw
}

pub type Effect(error, failure) {
  Subscribe(generation: Int, provider: Provider)
  ReadPlan(revision: Int)
  ReportPlan(revision: Int, value: error)
  ReportError(failure: failure)
  Redraw
  Dispose
}

pub fn current(
  phase: Phase,
  generation: Int,
  revision: Int,
  effect: Effect(e, f),
) -> Bool {
  case phase, effect {
    Stopped, Dispose -> True
    Active, Subscribe(id, _) -> id == generation
    Active, ReadPlan(id) | Active, ReportPlan(id, _) -> id == revision
    Active, Redraw | Active, ReportError(_) -> True
    _, _ -> False
  }
}

pub fn create(
  provider: Provider,
  cache: Optional(cache),
  loading: plan,
) -> Model(plan, usage, cache) {
  Model(Created, provider, 0, Absent, 0, loading, cache, process.empty(), [])
}

fn rebind(model: Model(p, u, c), provider, following) {
  let generation = model.generation + 1
  #(Model(..model, generation:, provider:, usage: Absent), [
    Subscribe(generation, provider),
    ..following
  ])
}

fn refresh(model: Model(p, u, c)) {
  let revision = model.revision + 1
  #(Model(..model, revision:), ReadPlan(revision))
}

pub fn update(
  model: Model(p, u, c),
  message: Message(p, u, c, e, f),
) -> #(Model(p, u, c), List(Effect(e, f))) {
  let unchanged = #(model, [])
  case model.phase, message {
    Stopped, _ -> unchanged
    _, Stop -> #(Model(..model, phase: Stopped, processes: process.empty()), [
      Dispose,
    ])
    Created, Start -> {
      let #(next, read) = refresh(Model(..model, phase: Active))
      rebind(next, model.provider, [read])
    }
    Created, _ | Active, Start -> unchanged
    Active, RefreshPlan -> {
      let #(next, read) = refresh(model)
      #(next, [read])
    }
    Active, Tree(cache) -> {
      let #(next, read) = refresh(Model(..model, cache:))
      #(next, [Redraw, read])
    }
    Active, RequestRedraw -> #(model, [Redraw])
    Active, Select(provider) if provider == model.provider -> #(model, [Redraw])
    Active, Select(provider) -> rebind(model, provider, [])
    Active, AccountChanged if model.provider == Codex -> rebind(model, Codex, [])
    Active, AccountChanged | Active, Assistant(Absent) -> unchanged
    Active, Assistant(cache) | Active, SetCache(cache) -> #(
      Model(..model, cache:),
      [Redraw],
    )
    Active, Usage(id, _) if id != model.generation -> unchanged
    Active, Usage(_, usage) -> #(Model(..model, usage: Present(usage)), [Redraw])
    Active, PlanRead(id, _)
    | Active, PlanReported(id, _)
      if id != model.revision
    -> unchanged
    Active, PlanRead(id, Error(error)) -> #(model, [ReportPlan(id, error)])
    Active, PlanRead(_, Ok(plan)) | Active, PlanReported(_, plan) -> #(
      Model(..model, plan:),
      [Redraw],
    )
    Active, Process(event) -> {
      let processes = process.update(model.processes, event)
      let effects = case
        process.nested(processes) != process.nested(model.processes)
      {
        True -> [Redraw]
        False -> []
      }
      #(Model(..model, processes:), effects)
    }
    Active, Observed(failures) -> {
      case diagnostics(model.reported, failures) {
        #(_, []) -> unchanged
        #(reported, effects) -> #(Model(..model, reported:), effects)
      }
    }
  }
}

fn contains(keys, key) {
  case keys {
    [] -> False
    [first, ..rest] -> first == key || contains(rest, key)
  }
}

fn diagnostics(previous, failures) {
  case failures {
    [] -> #(previous, [])
    [#(key, failure), ..rest] -> {
      let #(keys, effects) = diagnostics(previous, rest)
      case contains(previous, key) {
        True -> #(keys, effects)
        False -> #([key, ..keys], [ReportError(failure), ..effects])
      }
    }
  }
}
