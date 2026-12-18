import agent_hooks as hooks

pub fn main() {
  assert hooks.plan(hooks.Input("interactive")) == hooks.Run([hooks.OnInput])
  assert hooks.plan(hooks.Input("extension")) == hooks.Run([])
  assert hooks.plan(hooks.Settled(False, False)) == hooks.Run([hooks.OnStop])
  assert hooks.plan(hooks.Settled(True, False)) == hooks.Run([])
  assert hooks.plan(hooks.Settled(False, True)) == hooks.Run([])
  shell_policy()
  completion()
  errors()
}

fn shell_policy() {
  let invalid = fn() { hooks.Invalid("empty batch") }
  assert hooks.plan(hooks.Tool("background", "start_batch", "", invalid))
    == hooks.Block("empty batch")
  assert hooks.plan(hooks.Tool("background", "start", "one", invalid))
    == hooks.Run([hooks.OnTool("bash", "one")])
  assert hooks.plan(hooks.Tool("background", "list", "all", invalid))
    == hooks.Run([hooks.OnTool("background", "all")])
  assert hooks.plan(hooks.Tool("other", "start_batch", "all", invalid))
    == hooks.Run([hooks.OnTool("other", "all")])
  let batch =
    hooks.Tool("background", "start_batch", "", fn() {
      hooks.Commands(["one", "two"])
    })
  let assert hooks.Run(runs) = hooks.plan(batch)
  assert runs == [hooks.OnTool("bash", "one"), hooks.OnTool("bash", "two")]
  assert hooks.remaining(runs, False, True) == [hooks.OnTool("bash", "two")]
  assert hooks.remaining(runs, False, False) == []
  let result =
    hooks.update(
      "tool_call",
      True,
      "log",
      False,
      hooks.Success("blocked"),
      fn(output) { hooks.Decision(output == "blocked") },
    )
  assert result == hooks.Update(True, [], [])
  assert hooks.remaining(runs, result.decision, True) == []
}

fn completion() {
  let silent = hooks.Update(False, [], [])
  let output = hooks.Success("failed")
  assert hooks.update("input", True, "log", False, output, hooks.ChecksFailed)
    == silent
  assert hooks.update(
      "agent_settled",
      False,
      "log",
      False,
      output,
      hooks.ChecksFailed,
    )
    == silent
  assert hooks.update(
      "agent_settled",
      True,
      "log",
      False,
      hooks.Success(""),
      hooks.ChecksFailed,
    )
    == silent
  assert hooks.update(
      "agent_settled",
      True,
      "log",
      False,
      output,
      hooks.ChecksFailed,
    )
    == hooks.Update(False, [], [
      hooks.Warning("The stop checks failed:\nfailed"),
    ])
  let warning =
    hooks.update(
      "agent_settled",
      True,
      "log",
      False,
      output,
      hooks.NotificationFailed("offline", _),
    )
  assert warning
    == hooks.Update(False, ["hook=on_stop warning=failed"], [
      hooks.Warning("Desktop notification couldn’t be sent.\noffline\nLog: log"),
    ])
}

fn errors() {
  let stop = hooks.update(
    "agent_settled",
    True,
    "log",
    False,
    _,
    hooks.Malformed,
  )
  let tool = hooks.update("tool_call", True, "log", False, _, hooks.Malformed)
  assert stop(hooks.Success("bad"))
    == hooks.Update(
      False,
      ["hook=agent_settled lifecycle=agent_settled operation=parse failure=bad"],
      [hooks.FailureNotice("Agent hook protocol failure; see log.")],
    )
  assert tool(hooks.Success("bad"))
    == hooks.Update(
      False,
      ["hook=tool_call lifecycle=tool_call operation=parse failure=bad"],
      [],
    )
  let failure = hooks.Failure(False, "exit", "1", "stderr")
  assert stop(failure)
    == hooks.Update(
      False,
      [
        "hook=agent_settled lifecycle=agent_settled operation=run failure=exit exit_status=1 diagnostics=stderr",
      ],
      [hooks.FailureNotice("Stop hook couldn’t finish.\nLog: log")],
    )
  assert tool(failure).notices == []
  assert hooks.update(
      "agent_settled",
      False,
      "log",
      False,
      failure,
      hooks.Malformed,
    )
    == hooks.Update(False, [], [])
  let timeout = hooks.Failure(True, "timeout", "", "")
  assert stop(timeout).notices
    == [
      hooks.FailureNotice(
        "The agent_settled hook timed out after five minutes; see log.",
      ),
    ]
  assert tool(timeout).notices
    == [
      hooks.FailureNotice(
        "The tool_call hook timed out after five minutes; see log.",
      ),
    ]
}
