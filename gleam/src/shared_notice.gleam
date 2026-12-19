import shared

pub type Key {
  Key(channel: String, source: String)
}

pub type Notice(a) {
  Notice(key: Key, revision: String, value: a)
}

pub type Pending(a) {
  Empty
  Report(notice: Notice(a))
}

pub type Source(a) {
  Source(key: Key, consumed: List(String), pending: Pending(a))
}

pub type Outcome {
  Completed
  Aborted
  Failed
}

pub type Model(a) {
  Model(sources: List(Source(a)), outcome: Outcome, scheduled: Bool)
}

pub type Event(a) {
  Publish(Notice(a), Bool)
  Acknowledge(Key, String)
  Invalidate(Key)
  Delivered(Key, String)
  Reset(String)
  Boundary(Outcome)
  Schedule(Bool)
  Wake(Bool)
  Cancel
}

pub type Effect(a) {
  Archive(Notice(a))
  Send(List(Notice(a)))
  Continue(List(Notice(a)))
  ScheduleWake
  CancelWake
}

pub type Transition(a) {
  Transition(model: Model(a), effects: List(Effect(a)))
}

pub const queued_turn = "queued-turn"

pub fn initial() {
  Model([], Completed, False)
}

pub fn pending(sources: List(Source(a))) {
  case sources {
    [] -> []
    [Source(_, _, Empty), ..rest] -> pending(rest)
    [Source(_, _, Report(n)), ..rest] -> [n, ..pending(rest)]
  }
}

pub fn working(outcome: Outcome, notices: List(Notice(a))) {
  case outcome {
    Completed -> ids(notices)
    _ -> []
  }
}

fn ids(notices: List(Notice(a))) {
  case notices {
    [] -> []
    [n, ..rest] -> [
      n.key.channel <> ":" <> n.key.source <> ":" <> n.revision,
      ..ids(rest)
    ]
  }
}

fn lookup(sources: List(Source(a)), key: Key) {
  case sources {
    [] -> Source(key, [], Empty)
    [s, ..] if s.key == key -> s
    [_, ..rest] -> lookup(rest, key)
  }
}

fn put(sources: List(Source(a)), source: Source(a)) {
  case sources {
    [] -> [source]
    [s, ..rest] if s.key == source.key -> [source, ..rest]
    [s, ..rest] -> [s, ..put(rest, source)]
  }
}

fn consume(source: Source(a), revision: String) {
  let consumed = shared.include(source.consumed, revision, True)
  let pending = case source.pending {
    Report(n) if n.revision == revision -> Empty
    other -> other
  }
  Source(source.key, consumed, pending)
}

fn archive(pending, tail) {
  case pending {
    Empty -> tail
    Report(n) -> [Archive(n), ..tail]
  }
}

fn acknowledge(model: Model(a), key, revision, save) {
  let s = lookup(model.sources, key)
  let next = consume(s, revision)
  let effects = case save, next.pending {
    True, Empty -> archive(s.pending, [])
    _, _ -> []
  }
  Transition(Model(..model, sources: put(model.sources, next)), effects)
}

fn schedule(model: Model(a), idle) {
  case idle, model.outcome, model.scheduled, pending(model.sources) {
    True, Completed, False, [_, ..] ->
      Transition(Model(..model, scheduled: True), [ScheduleWake])
    _, _, _, _ -> Transition(model, [])
  }
}

fn publish(model: Model(a), n: Notice(a), idle) {
  let s = lookup(model.sources, n.key)
  let duplicate = case s.pending {
    Report(old) if old.revision == n.revision -> True
    _ -> shared.contains(s.consumed, n.revision)
  }
  case duplicate {
    True -> schedule(model, idle)
    False -> {
      let next = Source(..retire(s), pending: Report(n))
      let scheduled =
        schedule(Model(..model, sources: put(model.sources, next)), idle)
      Transition(..scheduled, effects: archive(s.pending, scheduled.effects))
    }
  }
}

fn retire(s: Source(a)) {
  case s.pending {
    Empty -> s
    Report(n) -> consume(s, n.revision)
  }
}

fn drain(sources) {
  case sources {
    [] -> []
    [s, ..rest] -> [retire(s), ..drain(rest)]
  }
}

fn reset(sources: List(Source(a)), channel: String) {
  case sources {
    [] -> #([], [])
    [s, ..rest] -> {
      let #(kept, effects) = reset(rest, channel)
      case s.key.channel == channel {
        True -> #(kept, archive(s.pending, effects))
        False -> #([s, ..kept], effects)
      }
    }
  }
}

pub fn update(model: Model(a), event: Event(a)) {
  case event {
    Publish(n, idle) -> publish(model, n, idle)
    Acknowledge(key, revision) -> acknowledge(model, key, revision, True)
    Delivered(key, revision) -> acknowledge(model, key, revision, False)
    Invalidate(key) ->
      case lookup(model.sources, key).pending {
        Empty -> Transition(model, [])
        Report(n) -> acknowledge(model, key, n.revision, True)
      }
    Reset(channel) -> {
      let #(sources, effects) = reset(model.sources, channel)
      Transition(Model(..model, sources:), effects)
    }
    Boundary(outcome) ->
      case outcome, pending(model.sources) {
        Completed, [_, ..] as batch ->
          Transition(Model(drain(model.sources), outcome, model.scheduled), [
            Continue(batch),
          ])
        _, _ -> Transition(Model(..model, outcome:), [])
      }
    Schedule(idle) -> schedule(model, idle)
    Wake(idle) -> {
      let effects = case idle, model.outcome, pending(model.sources) {
        True, Completed, [_, ..] as batch -> [Send(batch)]
        _, _, _ -> []
      }
      Transition(Model(..model, scheduled: False), effects)
    }
    Cancel -> Transition(Model(..model, scheduled: False), [CancelWake])
  }
}
