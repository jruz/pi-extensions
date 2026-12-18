pub type Optional(a) {
  Present(value: a)
  Absent
}

pub type Model(slot) {
  Model(sequence: Int, slots: List(slot))
}

pub type Phase {
  Opening
  Running(revision: Int)
  Settled(revision: Int, outcome: Outcome)
}

pub type Event(role, context, replies) {
  Start(role)
  Opened(Int, String, String)
  OpenFailed(Int)
  Feedback(Int, String, Bool)
  Completed(
    Int,
    Int,
    String,
    replies,
    context,
    Optional(context),
    Optional(String),
  )
  Close(Int)
}

pub type Outcome {
  Review
  ContextStop
  Failed(error: String)
}

pub type Slots(slot, role, context, replies) {
  Slots(
    id: fn(slot) -> Int,
    phase: fn(slot) -> Phase,
    opening: fn(Int, role) -> slot,
    started: fn(slot, Int, String, String) -> slot,
    resumed: fn(slot, Int) -> slot,
    settled: fn(slot, String, replies, context, Outcome) -> slot,
  )
}

pub type Effect(slot) {
  Publish(count: Int)
  Prompt(slot: slot, message: String)
  Steer(id: Int, message: String)
  Notify(slot: slot)
  Dispose(id: Int)
}

pub type Failure {
  ClosedDuringStart
  ContextStopped
  NoWorker
  NotStreaming
}

pub type Response(slot) {
  Silent
  Closed(removed: Bool)
  Rejected(reason: Failure)
  Started(slot: slot)
  Steered(slot: slot)
  ReplySent(slot: slot)
}

pub fn initial() {
  Model(0, [])
}

pub fn update(
  model: Model(s),
  event: Event(r, c, a),
  slots: Slots(s, r, c, a),
) {
  case event {
    Start(role) -> {
      let id = model.sequence + 1
      let slot = slots.opening(id, role)
      #(Model(id, put(model.slots, slot, id, slots.id)), [], Silent)
    }
    Opened(id, assignment, transcript) ->
      case lookup(model.slots, id, slots.id) {
        Absent -> #(model, [Dispose(id)], Rejected(ClosedDuringStart))
        Present(slot) ->
          case slots.phase(slot) {
            Opening -> {
              let next = slots.started(slot, 1, assignment, transcript)
              run(model, slots, next, assignment, Started(next))
            }
            _ -> panic as "Subagent is not opening"
          }
      }
    OpenFailed(id) -> #(remove(model, id, slots.id), [], Silent)
    Feedback(id, message, streaming) ->
      case lookup(model.slots, id, slots.id) {
        Absent -> #(model, [], Rejected(NoWorker))
        Present(slot) ->
          case slots.phase(slot), streaming {
            Opening, _ | Running(_), False -> #(
              model,
              [],
              Rejected(NotStreaming),
            )
            Running(_), True -> #(model, [Steer(id, message)], Steered(slot))
            Settled(_, ContextStop), _ -> #(model, [], Rejected(ContextStopped))
            Settled(revision, _), _ -> {
              let next = slots.resumed(slot, revision + 1)
              run(model, slots, next, message, ReplySent(next))
            }
          }
      }
    Completed(id, revision, transcript, replies, context, stop, error) ->
      case lookup(model.slots, id, slots.id) {
        Present(slot) ->
          case slots.phase(slot) == Running(revision) {
            False -> #(model, [], Silent)
            True -> {
              let #(budget, outcome) = case stop, error {
                Present(value), _ -> #(value, ContextStop)
                Absent, Present(reason) -> #(context, Failed(reason))
                Absent, Absent -> #(context, Review)
              }
              let settled =
                slots.settled(slot, transcript, replies, budget, outcome)
              let next = replace(model, slots, settled)
              #(next, [publish(next, slots.phase), Notify(settled)], Silent)
            }
          }
        Absent -> #(model, [], Silent)
      }
    Close(id) ->
      case lookup(model.slots, id, slots.id) {
        Absent -> #(model, [], Closed(False))
        Present(slot) -> {
          let next = remove(model, id, slots.id)
          let effects = case slots.phase(slot) {
            Opening -> []
            Running(_) -> [Dispose(id), publish(next, slots.phase)]
            Settled(..) -> [Dispose(id)]
          }
          #(next, effects, Closed(True))
        }
      }
  }
}

pub fn feedback_reply(reply, accepted, reject) {
  case accepted {
    True -> reply
    False -> reject(ContextStopped)
  }
}

pub fn current_turn(model: Model(s), id, revision, slots: Slots(s, r, c, a)) {
  case lookup(model.slots, id, slots.id) {
    Absent -> False
    Present(slot) -> slots.phase(slot) == Running(revision)
  }
}

pub fn current_outcome(model: Model(s), id, slots: Slots(s, r, c, a), matches) {
  case lookup(model.slots, id, slots.id) {
    Absent -> False
    Present(slot) ->
      case slots.phase(slot) {
        Settled(..) -> matches(slot)
        _ -> False
      }
  }
}

pub fn running(model: Model(s), id, slots: Slots(s, r, c, a)) {
  case lookup(model.slots, id, slots.id) {
    Present(slot) ->
      case slots.phase(slot) {
        Running(_) -> Present(slot)
        _ -> Absent
      }
    Absent -> Absent
  }
}

fn run(model, slots: Slots(s, r, c, a), slot, message, response) {
  let next = replace(model, slots, slot)
  #(next, [publish(next, slots.phase), Prompt(slot, message)], response)
}

fn replace(model: Model(s), slots: Slots(s, r, c, a), slot) {
  let id = slots.id(slot)
  Model(..model, slots: put(model.slots, slot, id, slots.id))
}

fn publish(model: Model(s), phase) {
  let total = count(model.slots, phase, 0)
  Publish(total)
}

fn count(items, phase, total) {
  case items {
    [] -> total
    [slot, ..rest] ->
      case phase(slot) {
        Running(_) -> count(rest, phase, total + 1)
        _ -> count(rest, phase, total)
      }
  }
}

fn lookup(items, id, key) {
  case items {
    [] -> Absent
    [slot, ..rest] ->
      case key(slot) == id {
        True -> Present(slot)
        False -> lookup(rest, id, key)
      }
  }
}

fn put(items, slot, id, key) {
  case items {
    [] -> [slot]
    [item, ..rest] ->
      case key(item) == id {
        True -> [slot, ..rest]
        False -> [item, ..put(rest, slot, id, key)]
      }
  }
}

fn remove(model: Model(s), id, key) {
  Model(..model, slots: without(model.slots, id, key))
}

fn without(items, id, key) {
  case items {
    [] -> []
    [item, ..rest] ->
      case key(item) == id {
        True -> rest
        False -> [item, ..without(rest, id, key)]
      }
  }
}
