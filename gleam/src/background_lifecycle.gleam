pub type Status {
  Running
  Exited
  Interrupted
}

pub type Model(snapshot) {
  Model(busy: Int, stopping: Bool, status: Status, snapshot: snapshot)
}

pub type Event(snapshot) {
  Queued
  Settled
  StopRequested
  StopSettled
  Sampled(Status, snapshot)
  Failed(String)
  Cleaned
}

pub type Action {
  Cached
  Probe
  RetryCleanup
}

pub type Effect {
  NoEffect
  Cleanup
  Remove
}

pub type ErrorChange {
  SetError(message: String)
  ClearError
}

pub fn initial(snapshot: a) {
  Model(0, False, Running, snapshot)
}

pub fn occupies_slot(model: Model(a)) {
  model.status == Running
}

pub fn sample_action(model: Model(a), capture: Bool) {
  case model.stopping || { !capture && model.busy > 0 }, model.status {
    True, _ -> Cached
    False, Running -> Probe
    False, _ -> RetryCleanup
  }
}

pub fn sample_reads(status: Status, capture: Bool) {
  #(capture || status != Running, status == Exited)
}

fn changed(model: Model(a), effect: Effect) {
  #(model, effect, !occupies_slot(model))
}

pub fn update(
  model: Model(a),
  event: Event(a),
  patch: fn(a, ErrorChange) -> a,
) {
  case event {
    Queued -> #(Model(..model, busy: model.busy + 1), NoEffect, False)
    Settled -> #(Model(..model, busy: model.busy - 1), NoEffect, False)
    StopRequested -> #(Model(..model, stopping: True), NoEffect, False)
    StopSettled -> #(Model(..model, stopping: False), NoEffect, False)
    Sampled(status, snapshot) -> {
      let next = Model(..model, status:, snapshot:)
      case status {
        Running -> changed(next, NoEffect)
        Exited | Interrupted -> changed(next, Cleanup)
      }
    }
    Failed(message) -> {
      let snapshot = patch(model.snapshot, SetError(message))
      changed(Model(..model, snapshot:), NoEffect)
    }
    Cleaned -> {
      let snapshot = patch(model.snapshot, ClearError)
      changed(Model(..model, snapshot:), Remove)
    }
  }
}
