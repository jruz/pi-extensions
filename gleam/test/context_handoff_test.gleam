import context_handoff as handoff

const limit = handoff.Turn(True, handoff.Percent(80.0))

const ready = handoff.Continue(True, False)

const success = handoff.Settled(False)

pub fn main() {
  assert handoff.command == "context-handoff-continue"
  let assert #(idle, handoff.None) = handoff.update(handoff.init(), ready)
  let assert #(idle, handoff.None) = handoff.update(idle, success)
  let assert #(idle, handoff.None) =
    handoff.update(idle, handoff.Turn(False, handoff.Percent(100.0)))
  let assert #(idle, handoff.None) =
    handoff.update(idle, handoff.Turn(True, handoff.Unknown))
  let assert #(idle, handoff.None) =
    handoff.update(idle, handoff.Turn(True, handoff.Percent(79.99)))
  let assert #(requested, handoff.Request(message, warning)) =
    handoff.update(idle, limit)
  assert message
    == "Context usage has reached the 80% limit. Stop regular work now. Update PLAN.md with the current progress so it can be continued with a fresh start. Do not continue implementation after updating PLAN.md."
  assert warning == "Context usage reached 80%; requesting PLAN.md handoff"
  let assert #(waiting, handoff.None) = handoff.update(requested, ready)
  let assert #(waiting, handoff.None) = handoff.update(waiting, limit)
  let assert #(queued, handoff.Queue("/context-handoff-continue")) =
    handoff.update(waiting, success)
  let assert #(queued, handoff.None) = handoff.update(queued, limit)
  let assert #(queued, handoff.None) = handoff.update(queued, success)
  let assert #(fresh, handoff.Replace("Read PLAN.md and continue the plan.")) =
    handoff.update(queued, ready)
  let assert #(fresh, handoff.None) = handoff.update(fresh, ready)
  let assert #(_, handoff.Request(_, _)) =
    handoff.update(fresh, handoff.Turn(True, handoff.Percent(85.5)))
  retry(queued, handoff.Continue(False, False), requested)
  retry(queued, handoff.Continue(True, True), requested)
  cancel(requested, handoff.Reset)
  cancel(queued, handoff.Reset)
  cancel(requested, handoff.Settled(True))
  cancel(queued, handoff.Settled(True))
}

fn retry(state, event, requested) {
  let #(next, effect) = handoff.update(state, event)
  assert effect == handoff.None
  assert next == requested
}

fn cancel(state, event) {
  let #(next, effect) = handoff.update(state, event)
  assert effect == handoff.None
  assert next == handoff.init()
}
