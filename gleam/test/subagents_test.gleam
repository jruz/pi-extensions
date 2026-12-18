import subagents as agents
import subagents_worker as worker

pub fn main() {
  startup()
  turns()
  peers()
  settlement()
  cleanup()
}

type Slot {
  Slot(
    id: Int,
    role: String,
    phase: agents.Phase,
    assignment: String,
    transcript: String,
    replies: List(String),
    budget: Int,
  )
}

fn slots() {
  agents.Slots(
    fn(slot: Slot) { slot.id },
    fn(slot) { slot.phase },
    fn(id, role) { Slot(id, role, agents.Opening, "", "", [], 0) },
    fn(slot, revision, assignment, transcript) {
      Slot(
        ..slot,
        phase: agents.Running(revision),
        assignment: assignment,
        transcript: transcript,
      )
    },
    fn(slot, revision) {
      Slot(..slot, phase: agents.Running(revision), replies: [], budget: 0)
    },
    fn(slot, transcript, replies, budget, outcome) {
      let revision = case slot.phase {
        agents.Running(value) -> value
        _ -> panic as "Expected running turn"
      }
      Slot(
        ..slot,
        phase: agents.Settled(revision, outcome),
        transcript: transcript,
        replies: replies,
        budget: budget,
      )
    },
  )
}

fn send(model, event) {
  let adapter = slots()
  agents.update(model, event, adapter)
}

fn startup() {
  let initial = agents.initial()
  let #(opening, effects, response) = send(initial, agents.Start("worker"))
  assert effects == []
  assert response == agents.Silent
  assert send(opening, agents.Feedback(1, "wait", True))
    == #(opening, [], agents.Rejected(agents.NotStreaming))
  let failed = agents.Model(1, [])
  assert send(opening, agents.OpenFailed(1)) == #(failed, [], agents.Silent)
  let assert #(second, [], agents.Silent) =
    send(failed, agents.Start("reviewer"))
  let assert [Slot(2, "reviewer", agents.Opening, ..)] = second.slots
  let assert #(closed, [], agents.Closed(True)) = send(second, agents.Close(2))
  let assert #(_, [], agents.Closed(False)) = send(closed, agents.Close(2))
  let assert #(
    _,
    [agents.Dispose(2)],
    agents.Rejected(agents.ClosedDuringStart),
  ) = send(closed, agents.Opened(2, "task", "path"))
  let assert #(_, [], agents.Rejected(agents.NoWorker)) =
    send(closed, agents.Feedback(2, "late", True))
}

fn start() {
  let initial = agents.initial()
  let #(opening, _, _) = send(initial, agents.Start("worker"))
  let assert #(
    running,
    [agents.Publish(1), agents.Prompt(slot, "task")],
    agents.Started(status),
  ) = send(opening, agents.Opened(1, "task", "path"))
  assert slot == status
  assert running.slots == [status]
  running
}

fn turns() {
  let running = start()
  let adapter = slots()
  assert agents.current_turn(running, 1, 1, adapter)
  let assert #(_, [], agents.Rejected(agents.NotStreaming)) =
    send(running, agents.Feedback(1, "wait", False))
  let assert #(_, [agents.Steer(1, "note")], agents.Steered(slot)) =
    send(running, agents.Feedback(1, "note", True))
  let reply = agents.Steered(slot)
  assert agents.feedback_reply(reply, True, agents.Rejected) == reply
  assert agents.feedback_reply(reply, False, agents.Rejected)
    == agents.Rejected(agents.ContextStopped)
  let done =
    agents.Completed(1, 1, "new", ["ready"], 41, agents.Absent, agents.Absent)
  let assert #(
    review,
    [agents.Publish(0), agents.Notify(report)],
    agents.Silent,
  ) = send(running, done)
  assert report.phase == agents.Settled(1, agents.Review)
  assert report.replies == ["ready"]
  let matches = fn(slot) { slot == report }
  assert agents.current_outcome(review, 1, adapter, matches)
  let assert #(
    resumed,
    [agents.Publish(1), agents.Prompt(next, "revise")],
    agents.ReplySent(_),
  ) = send(review, agents.Feedback(1, "revise", False))
  assert next == Slot(1, "worker", agents.Running(2), "task", "new", [], 0)
  assert !agents.current_outcome(resumed, 1, adapter, matches)
  assert !agents.current_turn(resumed, 1, 1, adapter)
  assert send(resumed, done) == #(resumed, [], agents.Silent)
  let stop =
    agents.Completed(
      1,
      2,
      "new",
      [],
      42,
      agents.Present(97),
      agents.Present("failed"),
    )
  let assert #(stopped, [agents.Publish(0), agents.Notify(last)], agents.Silent) =
    send(resumed, stop)
  assert last.budget == 97
  assert last.phase == agents.Settled(2, agents.ContextStop)
  let assert #(_, [], agents.Rejected(agents.ContextStopped)) =
    send(stopped, agents.Feedback(1, "retry", True))
  let assert #(_, [agents.Dispose(1)], agents.Closed(True)) =
    send(stopped, agents.Close(1))
}

fn peers() {
  let first = start()
  let #(opening, _, _) = send(first, agents.Start("reviewer"))
  let assert #(both, [agents.Publish(2), agents.Prompt(_, _)], _) =
    send(opening, agents.Opened(2, "review", "path"))
  let done =
    agents.Completed(
      2,
      1,
      "path",
      [],
      55,
      agents.Absent,
      agents.Present("provider"),
    )
  let assert #(one, [agents.Publish(1), agents.Notify(report)], _) =
    send(both, done)
  assert report.phase == agents.Settled(1, agents.Failed("provider"))
  let adapter = slots()
  let assert agents.Present(slot) = agents.running(one, 1, adapter)
  assert one.slots == [slot, report]
  let assert #(
    closed,
    [agents.Dispose(1), agents.Publish(0)],
    agents.Closed(True),
  ) = send(one, agents.Close(1))
  let late = agents.Completed(1, 1, "path", [], 0, agents.Absent, agents.Absent)
  assert send(closed, late) == #(closed, [], agents.Silent)
  let assert #(
    _,
    [agents.Publish(1), agents.Prompt(_, "retry")],
    agents.ReplySent(_),
  ) = send(closed, agents.Feedback(2, "retry", False))
}

fn settlement() {
  let initial = worker.initial()
  assert worker.checks_budget("stop")
  assert !worker.checks_budget("error")
  assert !worker.checks_budget("aborted")
  assert worker.prompt_result(initial, False, agents.Absent) == worker.Success
  assert worker.prompt_result(initial, True, agents.Absent)
    == worker.Failed("The subagent's turn did not finish normally")
  assert worker.prompt_result(initial, True, agents.Present("provider"))
    == worker.Failed("provider")
  let assert #(waiting, []) = worker.update(initial, worker.Pending(2))
  let complete = worker.Settle(True, False)
  assert worker.update(waiting, complete) == #(waiting, [])
  let assert #(_, [worker.Release]) =
    worker.update(waiting, worker.Settle(False, False))
  let assert #(_, [worker.Release]) =
    worker.update(waiting, worker.Settle(True, True))
  let assert #(_, [worker.Release]) = worker.update(waiting, worker.Cancel)
  let assert #(_, [worker.Release]) = worker.update(waiting, worker.Pending(0))
  let warning = worker.Finish("warning", agents.Present(80))
  assert worker.update(waiting, warning) == #(waiting, [])
  let stop = worker.Finish("stop", agents.Present(95))
  let assert #(stopped, [worker.Release, worker.ClearQueue]) =
    worker.update(waiting, stop)
  assert !worker.accepts_feedback(stopped)
  assert worker.needs_cleanup(stopped)
  assert worker.prompt_result(stopped, True, agents.Absent)
    == worker.Stopped(95)
  let assert #(_, [worker.Release]) = worker.update(stopped, complete)
  let assert #(failed, [worker.Release]) =
    worker.update(stopped, worker.Problem("first", "first"))
  let #(errors, _) = worker.update(failed, worker.Problem("second", "second"))
  assert worker.prompt_result(errors, False, agents.Absent)
    == worker.Failed("first\nsecond")
  assert errors.failures == []
}

fn cleanup() {
  let initial = worker.initial()
  let assert #(inactive, [worker.Release]) =
    worker.update(initial, worker.Shutdown)
  let assert #(closing, [worker.Release, worker.Cleanup]) =
    worker.update(inactive, worker.Close)
  assert worker.update(closing, worker.Close) == #(closing, [])
  let assert #(failed, [worker.Release]) =
    worker.update(closing, worker.Problem("shutdown", "shutdown"))
  let assert #(closed, []) =
    worker.update(failed, worker.Cleaned(["abort", "dispose"]))
  assert closed.failures == ["shutdown", "abort", "dispose"]
  assert worker.update(closed, worker.Close) == #(closed, [])
}
