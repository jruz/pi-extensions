@external(javascript, "./strings.mjs", "decimal")
pub fn decimal(n: Int) -> String

@external(javascript, "./woodpecker_js.mjs", "prefix")
pub fn prefix(s: String, n: Int) -> String

@external(javascript, "./woodpecker_js.mjs", "parameter")
fn parameter(value: String) -> String

@external(javascript, "./woodpecker_js.mjs", "key")
fn key(repo: String, kind: String, value: String) -> String

@external(javascript, "./woodpecker_js.mjs", "same")
fn same(a: s, b: s) -> Bool

pub fn append(xs, ys) {
  case xs {
    [] -> ys
    [x, ..rest] -> [x, ..append(rest, ys)]
  }
}

pub type Target {
  Branch(String)
  Commit(String)
}

pub fn kind(target) {
  case target {
    Branch(_) -> "branch"
    Commit(_) -> "commit"
  }
}

pub fn value(target) {
  case target {
    Branch(s) | Commit(s) -> s
  }
}

pub fn label(target) {
  kind(target) <> " " <> value(target)
}

pub fn subscription_key(repo, target) {
  let name = kind(target)
  let filter = value(target)
  key(repo, name, filter)
}

pub fn query(target) {
  case target {
    Branch(s) -> "perPage=20&" <> parameter(s)
    Commit(_) -> "perPage=20"
  }
}

pub type Pipeline(a) {
  Pipeline(
    source: a,
    id: Int,
    number: Int,
    status: String,
    branch: String,
    commit: String,
    event: List(String),
    ref: List(String),
  )
}

pub fn matches(p: Pipeline(a), target) {
  case target {
    Branch(s) -> p.branch == s
    Commit(s) -> p.commit == s
  }
}

pub fn location(p: Pipeline(a)) {
  case p.event, p.ref {
    ["tag"], ["refs/tags/" <> name] | ["tag"], [name] -> name <> " · tag"
    [event], [_] -> p.branch <> " · " <> event
    _, _ -> "branch " <> p.branch
  }
}

pub fn format(repo, p: Pipeline(a)) {
  repo
  <> " "
  <> location(p)
  <> ": pipeline #"
  <> decimal(p.number)
  <> " "
  <> p.status
  <> " (commit "
  <> p.commit
  <> ")"
}

fn statuses(repo, ps) {
  case ps {
    [] -> ""
    [p, ..rest] -> "\n" <> format(repo, p) <> statuses(repo, rest)
  }
}

pub fn baseline(repo, target, ps) {
  let scope = case target {
    Commit(_) ->
      "Push and tag pipelines for this commit are monitored. Push success does not imply release success."
    Branch(_) -> "Tags are not matched as branches."
  }
  let body = case ps {
    [] ->
      "No pipelines match this exact "
      <> kind(target)
      <> " filter in the latest 20 pipelines. Awaiting a matching pipeline, not success."
    _ ->
      "Current pipelines (baseline only; existing failures are not replayed):"
      <> statuses(repo, ps)
  }
  "Watching Woodpecker CI for "
  <> repo
  <> " · "
  <> label(target)
  <> ".\n"
  <> scope
  <> "\n"
  <> body
}

pub fn duplicate(repo, target, active) {
  let intro = case active {
    True -> "Already watching"
    False -> "CI watch starting for"
  }
  intro <> " " <> repo <> " " <> label(target)
}

pub fn stopped(repo, target, found) {
  let intro = case found {
    True -> "Stopped watching"
    False -> "No matching watch for"
  }
  intro <> " " <> repo <> " " <> label(target)
}

pub fn interrupted(repo, target, reason) {
  "Woodpecker CI monitoring stopped for "
  <> repo
  <> " "
  <> label(target)
  <> ": "
  <> reason
  <> ". Subscribe again to resume."
}

fn seen(previous: List(Pipeline(a)), p: Pipeline(a)) {
  case previous {
    [] -> False
    [old, ..rest] ->
      case old.id == p.id && old.status == p.status {
        True -> True
        False -> seen(rest, p)
      }
  }
}

pub fn changes(previous, current) {
  case current {
    [] -> []
    [p, ..rest] ->
      case seen(previous, p) {
        True -> changes(previous, rest)
        False -> [p.source, ..changes(previous, rest)]
      }
  }
}

pub type Watch(s, a) {
  Watch(key: String, subscription: s, phase: Phase(a))
}

pub type Phase(a) {
  Starting
  Active(pipelines: List(Pipeline(a)))
}

pub type Event(s, a) {
  Start(s)
  Baseline(s, List(Pipeline(a)))
  Poll(s, List(Pipeline(a)))
  Schedule(s)
  Failed(s)
  Stop
  Close
}

pub type Action(s, a) {
  Begin
  Duplicate(active: Bool)
  Activate
  Publish(changes: List(a))
  Rearm
  Release(subscriptions: List(s))
  Ignore
}

pub type Transition(s, a) {
  Transition(state: List(Watch(s, a)), action: Action(s, a))
}

pub fn entries(state: List(Watch(s, a))) {
  case state {
    [] -> []
    [Watch(_, _, Starting), ..rest] -> entries(rest)
    [watch, ..rest] -> [watch, ..entries(rest)]
  }
}

fn subscriptions(state: List(Watch(s, a)), active) {
  case state {
    [] -> []
    [w, ..rest] ->
      case w.phase, active {
        Starting, False | Active(_), True -> [
          w.subscription,
          ..subscriptions(rest, active)
        ]
        _, _ -> subscriptions(rest, active)
      }
  }
}

pub fn update(state: List(Watch(s, a)), key: String, event: Event(s, a)) {
  case event {
    Close -> {
      let pending = subscriptions(state, False)
      let active = subscriptions(state, True)
      let all = append(pending, active)
      Transition([], Release(all))
    }
    _ -> apply(state, key, event)
  }
}

fn apply(state: List(Watch(s, a)), key, event) {
  case state, event {
    [], Start(s) -> Transition([Watch(key, s, Starting)], Begin)
    [], _ -> Transition([], Ignore)
    [w, ..rest], _ if w.key != key -> {
      let Transition(next, action) = apply(rest, key, event)
      Transition([w, ..next], action)
    }
    [w, ..], Start(_) -> Transition(state, Duplicate(w.phase != Starting))
    [w, ..rest], Stop -> Transition(rest, Release([w.subscription]))
    [w, ..rest], Baseline(s, _)
    | [w, ..rest], Poll(s, _)
    | [w, ..rest], Schedule(s)
    | [w, ..rest], Failed(s)
    ->
      case same(w.subscription, s) {
        False -> Transition(state, Ignore)
        True -> current(w, rest, event)
      }
    _, Close -> Transition(state, Ignore)
  }
}

fn current(w: Watch(s, a), rest, event) {
  case w.phase, event {
    _, Failed(_) -> Transition(rest, Release([w.subscription]))
    Starting, Baseline(_, ps) ->
      Transition(append(rest, [Watch(..w, phase: Active(ps))]), Activate)
    Active(_), Schedule(_) -> Transition([w, ..rest], Rearm)
    Active(previous), Poll(_, ps) -> {
      let action = case changes(previous, ps) {
        [] -> Rearm
        diff -> Publish(diff)
      }
      Transition([Watch(..w, phase: Active(ps)), ..rest], action)
    }
    _, _ -> Transition([w, ..rest], Ignore)
  }
}
