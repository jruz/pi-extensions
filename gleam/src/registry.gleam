pub type Status(a) {
  Settled(value: a)
  Working(value: a)
  Blocked(value: a)
}

type Snapshot(a) {
  Snapshot(source: String, status: Status(a))
}

pub opaque type Registry(a) {
  Registry(outcome: a, snapshots: List(Snapshot(a)))
}

pub fn init(idle: a) -> Registry(a) {
  Registry(idle, [])
}

pub fn settle(registry: Registry(a), outcome: a) {
  Registry(..registry, outcome:)
}

fn without(snapshots: List(Snapshot(a)), source: String) {
  case snapshots {
    [] -> []
    [snapshot, ..rest] if snapshot.source == source -> rest
    [snapshot, ..rest] -> [snapshot, ..without(rest, source)]
  }
}

pub fn remove(registry: Registry(a), source: String) {
  Registry(..registry, snapshots: without(registry.snapshots, source))
}

fn prefer(current: Status(a), next: Status(a)) {
  case current, next {
    _, Blocked(_) -> next
    Blocked(_), _ -> current
    _, Working(_) -> next
    _, Settled(_) -> current
  }
}

fn latest(items: List(Status(a)), best: Status(a)) {
  case items {
    [] -> best
    [item, ..rest] -> {
      let next = prefer(best, item)
      latest(rest, next)
    }
  }
}

pub fn replace(
  registry: Registry(a),
  source: String,
  activities: List(Status(a)),
) {
  let snapshot = Snapshot(source, latest(activities, Settled(registry.outcome)))
  Registry(..registry, snapshots: [
    snapshot,
    ..without(registry.snapshots, source)
  ])
}

fn select(snapshots: List(Snapshot(a)), fallback: a) {
  case snapshots {
    [] -> fallback
    [Snapshot(_, Blocked(value)), ..] -> value
    [Snapshot(_, Working(value)), ..rest] -> select(rest, value)
    [Snapshot(_, Settled(_)), ..rest] -> select(rest, fallback)
  }
}

pub fn status(registry: Registry(a)) {
  select(registry.snapshots, registry.outcome)
}
