import background_lifecycle as job
import background_lifecycle_pending as pending

pub fn main() {
  sampling()
  completion()
  notifications()
  history()
}

fn patch(snapshot: #(String, job.ErrorChange), change) {
  #(snapshot.0, change)
}

fn sampling() {
  let initial = job.initial(#("", job.ClearError))
  assert job.occupies_slot(initial)
  assert job.sample_action(initial, False) == job.Probe
  assert job.sample_reads(initial.status, False) == #(False, False)
  assert job.sample_reads(initial.status, True) == #(True, False)
  let assert #(busy, job.NoEffect, False) =
    job.update(initial, job.Queued, patch)
  assert job.sample_action(busy, False) == job.Cached
  assert job.sample_action(busy, True) == job.Probe
  let assert #(failed, job.NoEffect, False) =
    job.update(busy, job.Failed("probe"), patch)
  assert failed.snapshot == #("", job.SetError("probe"))
  let sample = job.Sampled(job.Running, #("progress", job.ClearError))
  let assert #(running, job.NoEffect, False) = job.update(failed, sample, patch)
  assert running.snapshot == #("progress", job.ClearError)
  let assert #(stopping, job.NoEffect, False) =
    job.update(running, job.StopRequested, patch)
  assert job.sample_action(stopping, True) == job.Cached
  let assert #(removed, job.Remove, False) =
    job.update(stopping, job.Cleaned, patch)
  let assert #(idle, job.NoEffect, False) =
    job.update(removed, job.Settled, patch)
  assert job.sample_action(idle, False) == job.Cached
  let assert #(done, job.NoEffect, False) =
    job.update(idle, job.StopSettled, patch)
  assert job.sample_action(done, False) == job.Probe
}

fn completion() {
  let initial = job.initial(#("", job.ClearError))
  assert job.sample_reads(job.Exited, False) == #(True, True)
  assert job.sample_reads(job.Interrupted, False) == #(True, False)
  let output = #("done", job.ClearError)
  let interrupted = job.Sampled(job.Interrupted, output)
  let assert #(stopped, job.Cleanup, True) =
    job.update(initial, interrupted, patch)
  assert !job.occupies_slot(stopped)
  let assert #(done, job.Cleanup, True) =
    job.update(initial, job.Sampled(job.Exited, output), patch)
  assert !job.occupies_slot(done)
  let assert #(failed, job.NoEffect, True) =
    job.update(done, job.Failed("cleanup"), patch)
  assert failed.snapshot == #("done", job.SetError("cleanup"))
  assert job.sample_action(failed, False) == job.RetryCleanup
  let assert #(clean, job.Remove, True) = job.update(failed, job.Cleaned, patch)
  assert clean == done
}

fn send(model, event) {
  pending.update(model, event, fn(entries) { entries })
}

fn notifications() {
  let initial = pending.Model(False, [], [], [])
  let assert #(hidden, 0, []) = send(initial, pending.JobStarted("a"))
  let assert #(active, 1, ["a"]) = send(hidden, pending.Activated)
  assert send(active, pending.JobStarted("a")) == #(active, 1, ["a"])
  let entries = [
    pending.Started("x"),
    pending.LaunchFailed,
    pending.Started("y"),
  ]
  let assert #(batch, 2, ["a", "x", "y"]) =
    send(active, pending.BatchStarted("b", entries))
  let assert #(more, 3, ["a", "c", "x", "y"]) =
    send(batch, pending.JobStarted("c"))
  let assert #(paused, 0, []) = send(more, pending.Deactivated)
  let assert #(accepted, 0, []) = send(paused, pending.JobAccepted("a"))
  let assert #(again, 2, ["c", "x", "y"]) = send(accepted, pending.Activated)
  let assert #(remaining, 1, ["x", "y"]) = send(again, pending.JobStopped("c"))
  let assert #(done, 0, []) =
    send(remaining, pending.BatchAccepted("b", "report"))
  assert done.completed == [#("b", "report")]
  assert done.batches == []
}

fn history() {
  let full = reports("a", 32, [])
  let model = pending.Model(True, [], [], full)
  let assert #(done, 0, []) = send(model, pending.BatchAccepted("new", 0))
  assert done.completed == reports("aa", 31, [#("new", 0)])
}

fn reports(id, count, tail) {
  case count {
    0 -> tail
    _ -> [#(id, count), ..reports(id <> "a", count - 1, tail)]
  }
}
