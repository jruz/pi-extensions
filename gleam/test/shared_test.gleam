import shared
import shared_activity as activity
import shared_hooks as hooks
import shared_notice as notice
import shared_usage as usage

pub fn main() {
  notices()
  lifecycle()
  turns()
  polling()
}

fn notices() {
  let key = notice.Key("worker", "a")
  let old = notice.Notice(key, "1", "old")
  let next = notice.Notice(key, "2", "new")
  let sibling = notice.Notice(notice.Key("background", "a"), "1", "done")
  let initial = notice.initial()
  let published = notice.update(initial, notice.Publish(old, True))
  assert published.effects == [notice.ScheduleWake]
  let replaced = notice.update(published.model, notice.Publish(next, True))
  assert replaced.effects == [notice.Archive(old)]
  let late = notice.update(replaced.model, notice.Delivered(key, "1"))
  assert late.model == replaced.model
  let batch = notice.update(late.model, notice.Publish(sibling, True))
  assert batch.effects == []
  let reports = notice.pending(batch.model.sources)
  assert notice.working(batch.model.outcome, reports)
    == ["worker:a:2", "background:a:1"]
  let busy = notice.update(batch.model, notice.Wake(False))
  assert busy.effects == []
  let scheduled = notice.update(busy.model, notice.Schedule(True))
  assert scheduled.effects == [notice.ScheduleWake]
  let cancelled = notice.update(scheduled.model, notice.Cancel)
  assert cancelled.effects == [notice.CancelWake]
  let send = notice.update(cancelled.model, notice.Wake(True))
  assert send.effects == [notice.Send([next, sibling])]
  assert notice.pending(send.model.sources) == [next, sibling]
  let delivered = notice.update(send.model, notice.Delivered(key, "2"))
  let replay = notice.update(delivered.model, notice.Publish(next, False))
  assert notice.pending(replay.model.sources) == [sibling]
  let aborted = notice.update(batch.model, notice.Boundary(notice.Aborted))
  assert aborted.effects == []
  assert notice.working(aborted.model.outcome, reports) == []
  assert notice.update(aborted.model, notice.Wake(True)).effects == []
  let completed =
    notice.update(aborted.model, notice.Boundary(notice.Completed))
  assert completed.effects == [notice.Continue([next, sibling])]
  assert notice.pending(completed.model.sources) == []
  let reset = notice.update(batch.model, notice.Reset("worker"))
  assert reset.effects == [notice.Archive(next)]
  assert notice.update(reset.model, notice.Reset("worker")).effects == []
  let invalid = notice.update(reset.model, notice.Invalidate(key))
  let again = notice.update(invalid.model, notice.Publish(old, False))
  assert notice.pending(again.model.sources) == [sibling, old]
  let known = notice.update(again.model, notice.Acknowledge(key, "2"))
  assert known.effects == []
  let suppressed = notice.update(known.model, notice.Publish(next, False))
  assert notice.pending(suppressed.model.sources) == [sibling, old]
  let removed = notice.update(suppressed.model, notice.Invalidate(key))
  assert removed.effects == [notice.Archive(old)]
  assert notice.update(removed.model, notice.Invalidate(key)).effects == []
  assert notice.update(removed.model, notice.Acknowledge(sibling.key, "1")).effects
    == [notice.Archive(sibling)]
}

fn lifecycle() {
  let assert #(a, activity.Forward) =
    activity.update(activity.Open([]), activity.Replace("a"))
  let assert #(b, activity.Forward) = activity.update(a, activity.Replace("b"))
  let assert #(c, activity.Forward) = activity.update(b, activity.Replace("a"))
  let assert #(d, activity.Forward) = activity.update(c, activity.Remove("a"))
  let assert #(closed, activity.Cleanup(["b"])) =
    activity.update(d, activity.Close)
  assert activity.update(closed, activity.Replace("a"))
    == #(closed, activity.Ignore)
  assert activity.update(closed, activity.Close) == #(closed, activity.Ignore)
  let assert #(session, hooks.Clear) =
    hooks.update(hooks.Session(0, False), hooks.Start)
  assert hooks.update(session, hooks.Show(1, "check", hooks.Pending))
    == #(session, hooks.Display("check ", hooks.Pending, "●"))
  assert hooks.update(session, hooks.Show(1, "check", hooks.Success))
    == #(session, hooks.Display("check ", hooks.Success, "✓"))
  let assert #(stopped, hooks.Cancel) = hooks.update(session, hooks.Shutdown)
  assert hooks.update(stopped, hooks.Expire(1)) == #(stopped, hooks.Ignore)
  let assert #(new, hooks.Clear) = hooks.update(stopped, hooks.Start)
  assert hooks.update(new, hooks.Show(1, "check", hooks.Failure))
    == #(new, hooks.Ignore)
  assert hooks.update(new, hooks.Expire(new.generation)) == #(new, hooks.Clear)
}

fn turns() {
  let measured = shared.Turn("stop", 20, 10, 20, 99, 149)
  let failed = shared.Turn("error", 99, 0, 0, 0, 99)
  let zero = shared.Turn("stop", 0, 0, 0, 0, 0)
  assert shared.budget(100, [zero, failed, measured])
    == shared.Budget(shared.Warning, 50.0, 50, 100)
  assert shared.budget(500_000, [zero, failed])
    == shared.Budget(shared.Normal, 0.0, 0, 400_000)
  assert shared.budget(40, [measured]).level == shared.Stop
  assert shared.last_failed([
    shared.Entry("message", "tool", ""),
    shared.Entry("message", "assistant", "aborted"),
  ])
  assert !shared.last_failed([])
  assert shared.duration(0.0) == "0.0s"
  assert shared.duration(1.25) == "1.3s"
  assert shared.duration(59.9) == "59.9s"
  assert shared.duration(60.0) == "1m 0s"
  assert shared.duration(125.9) == "2m 5s"
  assert shared.duration(3599.9) == "59m 59s"
  assert shared.duration(3600.0) == "1h 0m 0s"
  assert shared.duration(3665.9) == "1h 1m 5s"
  assert shared.log_directory("/state", True, "/home") == "/state/pi/log"
  assert shared.log_directory("relative", False, "/home")
    == "/home/.local/state/pi/log"
  let label =
    shared.argument(shared.label_keys, fn(key) {
      case key {
        "path" -> Ok("file")
        "query" -> Ok("text")
        _ -> Error(Nil)
      }
    })
  assert shared.preview("{}", fn(_) { Ok(label) }, fn(_, _) { "" }) == "file"
}

fn polling() {
  let resolved = usage.update(usage.Initial, usage.Resolved("account"))
  assert resolved.snapshot == usage.Quiet
  assert usage.settle(usage.Ready, 99.0, Ok(0.0), 100.0) == usage.Fresh(100.0)
  assert usage.settle(usage.Ready, 100.0, Ok(0.0), 100.0) == usage.Fetch
  let limited = usage.http(429, fn() { usage.after_seconds(100.0, 2.0) })
  let first = usage.failure(usage.Ready, limited, 100.0, 0.0)
  assert first == usage.Rate(1, 180_100.0)
  assert usage.settle(first, 101.0, Ok(0.0), 100.0) == usage.Stale(180_100.0)
  let failed = usage.update(resolved.session, usage.ReadFailed)
  let report = usage.Report("refresh", "unable to resolve or read usage")
  assert failed.effect == report
  let retry = usage.update(failed.session, usage.Resolved("account"))
  let repeated = usage.update(retry.session, usage.ReadFailed)
  assert repeated.effect == usage.Silent
  assert repeated.snapshot == usage.ErrorState
  let resumed = usage.update(repeated.session, usage.Resolved("account"))
  let recovered =
    usage.update(resumed.session, usage.Received(True, False, False))
  assert recovered.snapshot == usage.Success(False)
  let poll = usage.update(recovered.session, usage.Resolved("account"))
  assert usage.update(poll.session, usage.ReadFailed).effect == report
  let stale = usage.update(resolved.session, usage.Received(True, True, False))
  assert stale.snapshot == usage.Success(True)
  let second = usage.failure(first, limited, 180_100.0, 0.0)
  assert second == usage.Rate(2, 540_100.0)
  assert usage.failure(second, limited, 540_100.0, 0.0)
    == usage.Rate(3, 1_260_100.0)
  assert usage.failure(usage.Rate(3, 0.0), limited, 0.0, 0.0)
    == usage.Rate(4, 900_000.0)
  assert usage.failure(first, usage.Limited(1_000_000.0), 0.0, 0.0)
    == usage.Rate(2, 1_000_000.0)
  let unavailable = usage.failure(first, usage.Timeout, 0.0, 0.5)
  assert unavailable == usage.Backoff(1, 31_500.0)
  assert usage.settle(unavailable, 1.0, Ok(0.0), 100.0)
    == usage.Unavailable(31_500.0)
  assert usage.failure(unavailable, usage.Unauthorized, 1.0, 0.0)
    == usage.Denied
  let missing = usage.update(stale.session, usage.NoCredentials)
  assert missing.snapshot == usage.ErrorState
  assert usage.update(missing.session, usage.NoCredentials).effect
    == usage.Silent
  assert usage.update(missing.session, usage.Resolved("account")).snapshot
    == usage.Loading
  assert usage.delay(1_000_000.0, 100.0) == 30_000
  assert usage.delay(101.2, 100.0) == 2
  assert usage.redirect(307)
  assert usage.allowed(usage.redirects(False), "https:", "a", "https:", "a")
  assert !usage.allowed(usage.redirects(True), "https:", "a", "https:", "a")
  assert !usage.allowed(5, "https:", "a", "https:", "b")
}
