import woodpecker as ci
import woodpecker_diagnostics as logs

pub type Row {
  Row(text: String, tone: String, single: Bool)
}

pub type Card {
  Card(state: String, status: String, rows: List(Row))
}

pub type Identity {
  Unknown
  Known(repo: String, target: ci.Target)
}

pub type Entry(a) {
  Entry(repo: String, target: ci.Target, pipelines: List(ci.Pipeline(a)))
}

pub type Outcome(a) {
  Legacy
  Duplicate(active: Bool)
  Waiting
  Initial(ci.Pipeline(a))
  Stopped(Bool)
  Listing(List(Entry(a)))
}

pub type Request {
  Watch
  Unwatch
  ListWatches
}

fn plain(text) {
  Row(text, "", False)
}

fn muted(text) {
  Row(text, "muted", False)
}

fn error(text) {
  Row(text, "error", False)
}

fn accent(text) {
  Row(text, "accent", False)
}

fn single(text) {
  Row(text, "", True)
}

fn identity(input, expanded) {
  case input {
    Unknown -> []
    Known(repo, target) -> {
      let name = case target, expanded {
        ci.Commit(sha), False -> "commit " <> ci.prefix(sha, 7)
        _, _ -> ci.label(target)
      }
      [single(repo <> " · " <> name)]
    }
  }
}

fn pipeline(repo, p: ci.Pipeline(a), extra) {
  let rows = [
    single(
      repo
      <> " · "
      <> ci.location(p)
      <> " · #"
      <> ci.decimal(p.number)
      <> " · "
      <> ci.prefix(p.commit, 7),
    ),
    ..extra
  ]
  case p.status {
    "success" -> Card("success", "Passed", rows)
    "failure" -> Card("failure", "Failed", rows)
    "pending" -> Card("pending", "Pending", rows)
    "running" -> Card("running", "Running", rows)
    status -> Card("idle", status, rows)
  }
}

const waiting = "Waiting for a matching pipeline"

fn starting(rows) {
  Card("pending", "Watch starting", rows)
}

pub fn watch_call(input) {
  let rows = identity(input, False)
  starting(rows)
}

pub fn monitoring(input, reason) {
  let rows = identity(input, False)
  let all =
    ci.append(rows, [
      plain("Reason: " <> reason),
      muted("Subscribe again to resume monitoring."),
    ])
  Card("failure", "Monitoring stopped", all)
}

fn count(items, total) {
  case items {
    [] -> total
    [_, ..rest] -> count(rest, total + 1)
  }
}

fn additional(repo, ps, tail) {
  case ps {
    [] -> tail
    [p, ..rest] -> [pipeline(repo, p, []), ..additional(repo, rest, tail)]
  }
}

fn listing(entries: List(Entry(a)), expanded) {
  case entries {
    [] -> []
    [Entry(repo, target, ps), ..rest] -> {
      let input = Known(repo, target)
      let rows = identity(input, expanded)
      let tail = listing(rest, expanded)
      case ps, expanded {
        [], _ -> [Card("pending", waiting, rows), ..tail]
        [first, ..others], True -> [
          pipeline(repo, first, rows),
          ..additional(repo, others, tail)
        ]
        [first], False -> [pipeline(repo, first, rows), ..tail]
        [first, ..others], False -> {
          let total = count(others, 0)
          let more = muted(ci.decimal(total) <> " more · expand to view")
          let all = ci.append(rows, [more])
          [pipeline(repo, first, all), ..tail]
        }
      }
    }
  }
}

fn watch_result(outcome, input, rows, expanded, text) {
  case outcome, input, expanded {
    Duplicate(True), _, _ -> Card("running", "Already watching", rows)
    Duplicate(False), _, _ -> starting(rows)
    Waiting, _, False -> {
      let all = ci.append(rows, [muted(waiting)])
      Card("running", "Watching", all)
    }
    Initial(p), Known(repo, _), False ->
      pipeline(repo, p, [muted("Watch active · initial status")])
    _, _, _ -> {
      let all = ci.append(rows, [plain(text)])
      Card("running", "Watching", all)
    }
  }
}

pub fn result(request, input, expanded, failed, partial, text, outcome) {
  let rows = case request {
    ListWatches -> []
    _ -> identity(input, expanded)
  }
  case failed, partial, request, outcome {
    True, _, _, _ -> {
      let message = case request {
        Watch -> "Could not start watch"
        _ -> "Watch request failed"
      }
      let all = ci.append(rows, [error(text)])
      [Card("failure", message, all)]
    }
    _, True, Watch, _ -> [Card("running", "Checking current pipelines…", rows)]
    _, True, Unwatch, _ -> [Card("pending", "Stopping watch", rows)]
    _, True, ListWatches, _ -> [Card("running", "Checking active watches", [])]
    _, _, Watch, _ -> [watch_result(outcome, input, rows, expanded, text)]
    _, _, Unwatch, Stopped(True) -> [Card("idle", "Watch stopped", rows)]
    _, _, Unwatch, Stopped(False) -> [Card("idle", "No matching watch", rows)]
    _, _, Unwatch, _ -> {
      let all = ci.append(rows, [plain(text)])
      [Card("idle", "Watch stopped", all)]
    }
    _, _, ListWatches, Listing([]) -> [Card("idle", "No active watches", [])]
    _, _, ListWatches, Listing(items) -> [
      Card("idle", "Active watches", []),
      ..listing(items, expanded)
    ]
    _, _, ListWatches, _ -> [Card("idle", "Active watches", [plain(text)])]
  }
}

fn excerpts(lines: List(logs.Evidence), tail) {
  case lines {
    [] -> tail
    [line, ..rest] -> [
      plain("  " <> logs.excerpt(line)),
      ..excerpts(rest, tail)
    ]
  }
}

fn steps(items: List(logs.Step)) {
  case items {
    [] -> []
    [s, ..rest] -> {
      let title =
        s.workflow
        <> " / "
        <> s.name
        <> " · exit "
        <> ci.decimal(s.exit)
        <> " · "
        <> ci.decimal(s.duration)
        <> "s"
      let tail = [accent("  " <> s.command), ..steps(rest)]
      let evidence = case logs.errors(s.evidence) {
        [] -> [
          muted("  No log lines containing \"error\" in selected excerpts."),
          ..tail
        ]
        lines -> excerpts(lines, tail)
      }
      let body = case s.error {
        "" -> evidence
        reason -> [error("  " <> reason), ..evidence]
      }
      [plain(""), error(title), ..body]
    }
  }
}

pub fn notification(repo, p: ci.Pipeline(a), update) {
  let rows = case update {
    logs.Status -> []
    logs.Failure([]) -> [
      muted("No failed steps reported; inspect the pipeline logs."),
    ]
    logs.Failure(items) -> steps(items)
    logs.Unavailable(reason) -> {
      let logs = logs.command(repo, p.number)
      [muted("Failed-step diagnostics unavailable: " <> reason), accent(logs)]
    }
  }
  pipeline(repo, p, rows)
}
