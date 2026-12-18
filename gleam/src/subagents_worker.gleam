import subagents as agents

pub type Phase {
  Open
  Inactive
  Closing
  Closed
}

pub type Model(budget, failure) {
  Model(
    phase: Phase,
    pending: Int,
    stopped: agents.Optional(budget),
    errors: List(String),
    failures: List(failure),
  )
}

pub type Event(budget, failure) {
  Pending(Int)
  Settle(Bool, Bool)
  Finish(String, agents.Optional(budget))
  Problem(String, failure)
  Cancel
  Shutdown
  Close
  Cleaned(List(failure))
}

pub type Effect {
  Release
  Cleanup
  ClearQueue
}

pub type ResultOfTurn(budget) {
  Success
  Stopped(budget: budget)
  Failed(message: String)
}

pub fn initial() {
  Model(Open, 0, agents.Absent, [], [])
}

pub fn checks_budget(reason) {
  case reason {
    "aborted" | "error" -> False
    _ -> True
  }
}

pub fn accepts_feedback(model: Model(b, f)) {
  case model.stopped {
    agents.Absent -> True
    agents.Present(_) -> False
  }
}

pub fn needs_cleanup(model: Model(b, f)) {
  !accepts_feedback(model) || model.errors != []
}

pub fn prompt_result(model: Model(b, f), failed, error) {
  case model.errors, model.stopped, failed, error {
    [first, ..rest], _, _, _ -> Failed(join(rest, first))
    [], agents.Present(budget), _, _ -> Stopped(budget)
    [], agents.Absent, False, _ -> Success
    [], agents.Absent, True, agents.Present(message) -> Failed(message)
    [], agents.Absent, True, agents.Absent ->
      Failed("The subagent's turn did not finish normally")
  }
}

pub fn update(model: Model(b, f), event: Event(b, f)) {
  case event {
    Pending(count) -> {
      let effects = case count {
        0 -> [Release]
        _ -> []
      }
      #(Model(..model, pending: count), effects)
    }
    Settle(completed, aborted) ->
      case
        completed
        && !aborted
        && model.phase == Open
        && !needs_cleanup(model)
        && model.pending > 0
      {
        True -> #(model, [])
        False -> #(model, [Release])
      }
    Finish("stop", agents.Present(budget)) -> #(
      Model(..model, stopped: agents.Present(budget)),
      [
        Release,
        ClearQueue,
      ],
    )
    Finish(_, _) -> #(model, [])
    Problem(message, failure) -> {
      let failures = case model.phase {
        Open -> model.failures
        _ -> append(model.failures, [failure])
      }
      #(
        Model(
          ..model,
          errors: append(model.errors, [message]),
          failures: failures,
        ),
        [Release],
      )
    }
    Cancel -> #(model, [Release])
    Shutdown ->
      case model.phase {
        Open -> #(Model(..model, phase: Inactive), [Release])
        _ -> #(model, [Release])
      }
    Close ->
      case model.phase {
        Open | Inactive -> #(Model(..model, phase: Closing), [Release, Cleanup])
        Closing | Closed -> #(model, [])
      }
    Cleaned(failures) -> #(
      Model(..model, phase: Closed, failures: append(model.failures, failures)),
      [],
    )
  }
}

fn append(items, tail) {
  case items {
    [] -> tail
    [item, ..rest] -> [item, ..append(rest, tail)]
  }
}

fn join(items, text) {
  case items {
    [] -> text
    [item, ..rest] -> join(rest, text <> "\n" <> item)
  }
}
