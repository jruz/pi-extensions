import footer_process as process
import footer_state as f

pub fn run() {
  assert f.lifecycle(False, "rpc") == []
  assert f.lifecycle(False, "tui") == [f.Install]
  assert f.lifecycle(True, "tui") == [f.Cleanup, f.Install]
  assert f.lifecycle(True, "") == [f.Cleanup]
  assert f.provider("anthropic") == f.Claude
  assert f.provider("deepseek") == f.DeepSeek
  assert f.provider("unknown") == f.Codex
  assert f.spend([]) == 0.0
  assert f.spend([#(2.0, 0), #(3.0, 3_600_000)]) == 8.0

  let initial = f.create(f.provider("openai-codex"), f.Absent, "loading")
  assert initial.phase == f.Created && initial.revision == 0
  assert f.update(initial, f.RefreshPlan) == #(initial, [])
  assert !f.current(initial.phase, 0, 0, f.Redraw)
  let assert #(active, [f.Subscribe(1, f.Codex), f.ReadPlan(1)]) =
    f.update(initial, f.Start)
  assert active.phase == f.Active
  assert f.context(active.phase, True) == f.ReadProvider
  assert f.context(active.phase, False) == f.ReadBranch
  assert f.update(active, f.Start) == #(active, [])
  assert f.update(active, f.RequestRedraw) == #(active, [f.Redraw])
  assert !f.current(active.phase, 1, 1, f.Dispose)
  subscriptions(active)
  plans(active)
  cache(active)
  diagnostics(active)
  disposal(active)
}

fn subscriptions(active: f.Model(p, String, c)) {
  assert f.current(
    active.phase,
    active.generation,
    active.revision,
    f.Subscribe(1, f.Codex),
  )
  let assert #(quota, [f.Redraw]) = f.update(active, f.Usage(1, "quota"))
  assert quota.usage == f.Present("quota") && active.usage == f.Absent
  assert f.update(quota, f.Select(f.Codex)) == #(quota, [f.Redraw])
  let assert #(account, [f.Subscribe(2, f.Codex)]) =
    f.update(quota, f.AccountChanged)
  assert account.usage == f.Absent
  assert f.update(account, f.Usage(1, "late")) == #(account, [])
  let assert #(other, [f.Subscribe(2, f.Claude)]) =
    f.update(quota, f.Select(f.Claude))
  assert other.usage == f.Absent && other.provider == f.Claude
  assert !f.current(
    other.phase,
    other.generation,
    other.revision,
    f.Subscribe(1, f.Codex),
  )
  assert f.update(other, f.Usage(1, "late")) == #(other, [])
  assert f.update(other, f.AccountChanged) == #(other, [])
}

fn plans(active: f.Model(String, u, c)) {
  let assert #(waiting, [f.ReportPlan(1, "error")]) =
    f.update(active, f.PlanRead(1, Error("error")))
  assert waiting.plan == "loading"
  let assert #(reported, [f.Redraw]) =
    f.update(waiting, f.PlanReported(1, "failed"))
  assert reported.plan == "failed"
  let assert #(next, [f.ReadPlan(2)]) = f.update(waiting, f.RefreshPlan)
  assert f.current(next.phase, next.generation, next.revision, f.ReadPlan(2))
  assert !f.current(
    next.phase,
    next.generation,
    next.revision,
    f.ReportPlan(1, "error"),
  )
  assert f.update(next, f.PlanRead(1, Ok("old"))) == #(next, [])
  let assert #(latest, [f.Redraw]) =
    f.update(next, f.PlanRead(2, Ok("success")))
  assert latest.plan == "success"
  assert f.update(latest, f.PlanReported(1, "failed")) == #(latest, [])
}

fn cache(active: f.Model(p, u, f.Cache)) {
  let sample = f.prompt_cache("stop", 4, 10, 6)
  assert sample == f.Present(f.Cache(10, 20))
  let assert #(cached, [f.Redraw]) = f.update(active, f.SetCache(sample))
  assert cached.cache == sample
  assert f.update(cached, f.Assistant(f.prompt_cache("error", 1, 0, 0)))
    == #(cached, [])
  assert f.prompt_cache("aborted", 1, 2, 3) == f.Absent
  assert f.prompt_cache("stop", 0, 0, 0) == f.Absent
  let assert #(received, [f.Redraw]) =
    f.update(cached, f.Assistant(f.prompt_cache("stop", 5, 0, 0)))
  assert received.cache == f.Present(f.Cache(0, 5))
  let assert #(restored, [f.Redraw, f.ReadPlan(2)]) =
    f.update(received, f.Tree(sample))
  assert restored.cache == sample
  let assert #(cleared, [f.Redraw, f.ReadPlan(3)]) =
    f.update(restored, f.Tree(f.Absent))
  assert cleared.cache == f.Absent && cleared.revision == 3
}

fn diagnostics(active) {
  let message = f.Observed([#("a", 1), #("b", 2)])
  let assert #(observed, [f.ReportError(1), f.ReportError(2)]) =
    f.update(active, message)
  assert active.reported == []
  assert f.update(observed, message) == #(observed, [])
  assert f.current(
    observed.phase,
    observed.generation,
    observed.revision,
    f.ReportError(1),
  )
}

fn disposal(active) {
  let assert #(root, []) =
    f.update(active, f.Process(process.Start("root", "codemode", [])))
  let assert #(nested, [f.Redraw]) =
    f.update(root, f.Process(process.Start("child", "read", ["root"])))
  assert process.nested(root.processes) == 0
  assert process.nested(nested.processes) == 1
  let assert #(ended, [f.Redraw]) =
    f.update(nested, f.Process(process.End("child")))
  assert process.nested(ended.processes) == 0
  let assert #(stopped, [f.Dispose]) = f.update(nested, f.Stop)
  assert process.count(stopped.processes) == 0
    && process.nested(stopped.processes) == 0
  assert f.context(stopped.phase, False) == f.Skip
  assert f.current(stopped.phase, 1, 1, f.Dispose)
  assert !f.current(stopped.phase, 1, 1, f.Redraw)
  assert f.update(stopped, f.Stop) == #(stopped, [])
  assert f.update(stopped, f.Start) == #(stopped, [])
  assert f.update(stopped, f.AccountChanged) == #(stopped, [])
  assert f.update(stopped, f.Usage(1, "late")) == #(stopped, [])
  assert f.update(stopped, f.PlanRead(1, Ok("late"))) == #(stopped, [])
  assert f.update(stopped, f.PlanReported(1, "late")) == #(stopped, [])
}
