pub type Event(a) {
  Input(String)
  Settled(aborted: Bool, failed: Bool)
  Tool(name: String, action: String, input: a, batch: fn() -> Batch(a))
}

pub type Batch(a) {
  Commands(List(a))
  Invalid(String)
}

pub type Run(a) {
  OnInput
  OnStop
  OnTool(String, a)
}

pub type Plan(a) {
  Run(List(Run(a)))
  Block(String)
}

pub fn plan(event: Event(a)) -> Plan(a) {
  case event {
    Input("interactive") -> Run([OnInput])
    Settled(False, False) -> Run([OnStop])
    Input(_) | Settled(..) -> Run([])
    Tool("background", "start_batch", _, batch) ->
      case batch() {
        Invalid(reason) -> Block(reason)
        Commands(inputs) -> Run(shell_runs(inputs))
      }
    Tool("background", "start", input, _) -> Run([OnTool("bash", input)])
    Tool(name, _, input, _) -> Run([OnTool(name, input)])
  }
}

fn shell_runs(inputs: List(a)) -> List(Run(a)) {
  case inputs {
    [] -> []
    [input, ..rest] -> [OnTool("bash", input), ..shell_runs(rest)]
  }
}

pub fn remaining(runs: List(a), blocked: Bool, active: Bool) -> List(a) {
  case runs, blocked, active {
    [_, ..rest], False, True -> rest
    _, _, _ -> []
  }
}

pub type Outcome {
  Success(String)
  Failure(timeout: Bool, message: String, exit: String, diagnostics: String)
}

pub type Response(a) {
  Decision(a)
  ChecksFailed(String)
  NotificationFailed(reason: String, warning: String)
  Malformed(String)
}

pub type Notice {
  Warning(String)
  FailureNotice(String)
}

pub type Update(a) {
  Update(decision: a, logs: List(String), notices: List(Notice))
}

pub fn update(
  lifecycle: String,
  active: Bool,
  path: String,
  allow: a,
  outcome: Outcome,
  decode: fn(String) -> Response(a),
) -> Update(a) {
  let silent = Update(allow, [], [])
  case active, outcome {
    False, _ -> silent
    True, Success("") -> silent
    True, Success(output) ->
      case lifecycle {
        "input" -> silent
        _ -> {
          let response = decode(output)
          report(lifecycle, path, silent, response)
        }
      }
    True, Failure(timeout, message, exit, diagnostics) -> {
      let log =
        prefix(lifecycle)
        <> "run failure="
        <> message
        <> field("exit_status", exit)
        <> field("diagnostics", diagnostics)
      let notices = failure_notices(timeout, lifecycle, path)
      Update(..silent, logs: [log], notices:)
    }
  }
}

fn failure_notices(
  timeout: Bool,
  lifecycle: String,
  path: String,
) -> List(Notice) {
  case timeout, lifecycle {
    True, _ -> [
      FailureNotice(
        "The "
        <> lifecycle
        <> " hook timed out after five minutes; see "
        <> path
        <> ".",
      ),
    ]
    False, "agent_settled" -> [
      FailureNotice("Stop hook couldn’t finish.\nLog: " <> path),
    ]
    _, _ -> []
  }
}

fn report(
  lifecycle: String,
  path: String,
  silent: Update(a),
  response: Response(a),
) -> Update(a) {
  case response {
    Decision(value) -> Update(..silent, decision: value)
    ChecksFailed(reason) ->
      Update(..silent, notices: [Warning("The stop checks failed:\n" <> reason)])
    NotificationFailed(reason, warning) ->
      Update(..silent, logs: ["hook=on_stop warning=" <> warning], notices: [
        Warning(
          "Desktop notification couldn’t be sent.\n"
          <> reason
          <> "\nLog: "
          <> path,
        ),
      ])
    Malformed(message) -> {
      let notices = case lifecycle {
        "agent_settled" -> [
          FailureNotice("Agent hook protocol failure; see " <> path <> "."),
        ]
        _ -> []
      }
      Update(
        ..silent,
        logs: [prefix(lifecycle) <> "parse failure=" <> message],
        notices:,
      )
    }
  }
}

fn prefix(lifecycle: String) -> String {
  "hook=" <> lifecycle <> " lifecycle=" <> lifecycle <> " operation="
}

fn field(name: String, value: String) -> String {
  case value {
    "" -> ""
    _ -> " " <> name <> "=" <> value
  }
}
