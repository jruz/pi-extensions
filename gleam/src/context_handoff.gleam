pub const command = "context-handoff-continue"

const threshold = 80.0

const prompt =
  "Context usage has reached the 80% limit. Stop regular work now. Update PLAN.md with the current progress so it can be continued with a fresh start. Do not continue implementation after updating PLAN.md."

const warning = "Context usage reached 80%; requesting PLAN.md handoff"

pub opaque type State {
  Idle
  Requested
  Queued
}

pub type Usage {
  Unknown
  Percent(Float)
}

pub type Event {
  Reset
  Turn(completed: Bool, usage: Usage)
  Settled(failed: Bool)
  Continue(idle: Bool, pending: Bool)
}

pub type Effect {
  None
  Request(message: String, warning: String)
  Queue(command: String)
  Replace(message: String)
}

pub fn init() -> State {
  Idle
}

pub fn update(state: State, event: Event) -> #(State, Effect) {
  case state, event {
    _, Reset | _, Settled(True) -> #(Idle, None)
    Idle, Turn(True, Percent(percent)) if percent <. threshold -> #(Idle, None)
    Idle, Turn(True, Percent(_)) -> #(Requested, Request(prompt, warning))
    Requested, Settled(False) -> #(Queued, Queue("/" <> command))
    Queued, Continue(True, False) -> #(
      Idle,
      Replace("Read PLAN.md and continue the plan."),
    )
    Queued, Continue(_, _) -> #(Requested, None)
    _, _ -> #(state, None)
  }
}
