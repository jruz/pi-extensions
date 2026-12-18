import activity
import registry

type Status {
  Idle
  Done
  Failed(String)
  IdleWithMessage(String)
  DoneWithMessage(String)
  FailedWithoutMessage
  Busy
  Question(String)
  Permission(String)
}

type Source {
  Main
  Child
}

type Model =
  activity.Model(Status, String, Status)

type Session {
  Session(main: Model, child: Model, registry: registry.Registry(Status))
}

fn boundary() {
  activity.Boundary(
    Idle,
    Done,
    Failed,
    fn(_) { Busy },
    fn(_, permission, title) {
      case permission {
        True -> Permission(title)
        False -> Question(title)
      }
    },
  )
}

fn session() {
  let config = boundary()
  let model = activity.init(config)
  Session(model, model, registry.init(Idle))
}

fn statuses(items) {
  case items {
    [] -> []
    [activity.Working(_, value), ..rest] -> [
      registry.Working(value),
      ..statuses(rest)
    ]
    [activity.Blocked(_, value, _), ..rest] -> [
      registry.Blocked(value),
      ..statuses(rest)
    ]
  }
}

fn deliver(registry, source, items, publications) {
  case publications {
    [] -> registry
    [publication, ..rest] -> {
      let settled = case publication {
        activity.Snapshot -> registry
        activity.Publish(outcome) -> registry.settle(registry, outcome)
      }
      registry.replace(settled, source, items)
      |> deliver(source, items, rest)
    }
  }
}

fn send(state: Session, source, event, expected) {
  let #(name, model) = case source {
    Main -> #("main", state.main)
    Child -> #("child", state.child)
  }
  let config = boundary()
  let next = activity.update(model, event, config)
  assert next.publications == expected
  let updated =
    deliver(
      state.registry,
      name,
      statuses(next.model.activities),
      next.publications,
    )
  case source {
    Main -> Session(next.model, state.child, updated)
    Child -> Session(state.main, next.model, updated)
  }
}

fn expect(state: Session, status) {
  assert registry.status(state.registry) == status
  state
}

fn remove(state: Session, source) {
  Session(..state, registry: registry.remove(state.registry, source))
}

const starting = [activity.Snapshot, activity.Publish(Done)]

fn nested_tools() {
  let running =
    session()
    |> expect(Idle)
    |> send(Main, activity.RunRequested, starting)
    |> expect(Busy)
    |> send(Main, activity.RunStarted, [])
    |> send(Main, activity.ToolStarted("parent"), [activity.Snapshot])
    |> send(Main, activity.ToolStarted("nested"), [activity.Snapshot])
    |> send(Main, activity.ToolStarted("nested"), [activity.Snapshot])
  assert running.main.activities
    == [
      activity.Working("run", Busy),
      activity.Working("tool:parent", Busy),
      activity.Working("tool:nested", Busy),
    ]
  let parent =
    running
    |> send(Main, activity.ToolFinished("nested"), [activity.Snapshot])
    |> expect(Busy)
  assert parent.main.activities
    == [activity.Working("run", Busy), activity.Working("tool:parent", Busy)]
  parent
  |> send(Main, activity.ToolFinished("parent"), [activity.Snapshot])
  |> send(Main, activity.AssistantFinished(False, ""), [])
  |> expect(Busy)
  |> send(Main, activity.RunSettled(False), [activity.Publish(Done)])
  |> expect(Done)
}

fn failures_and_retries() {
  session()
  |> send(Main, activity.RunStarted, starting)
  |> send(Main, activity.AssistantFinished(True, "offline"), [])
  |> expect(Busy)
  |> send(Main, activity.RunSettled(False), [
    activity.Publish(Failed("offline")),
  ])
  |> expect(Failed("offline"))
  |> send(Main, activity.RunRequested, starting)
  |> expect(Busy)
  |> send(Main, activity.RunSettled(False), [activity.Publish(Done)])
  |> expect(Done)
  |> send(Main, activity.RunStarted, starting)
  |> send(Main, activity.AssistantFinished(True, "retry"), [])
  |> send(Main, activity.RunStarted, [])
  |> expect(Busy)
  |> send(Main, activity.AssistantFinished(False, ""), [])
  |> expect(Busy)
  |> send(Main, activity.RunSettled(False), [activity.Publish(Done)])
  |> expect(Done)
}

fn compaction() {
  session()
  |> send(Main, activity.CompactionStarted, [activity.Snapshot])
  |> expect(Busy)
  |> send(Main, activity.CompactionFinished(True), [activity.Publish(Done)])
  |> expect(Done)
  |> send(Main, activity.RunStarted, starting)
  |> send(Main, activity.CompactionStarted, [activity.Snapshot])
  |> send(Main, activity.CompactionFailed(False, "full"), [
    activity.Publish(Failed("full")),
  ])
  |> expect(Busy)
  |> send(Main, activity.RunSettled(False), [activity.Publish(Failed("full"))])
  |> expect(Failed("full"))
  |> send(Main, activity.CompactionStarted, [activity.Snapshot])
  |> send(Main, activity.CompactionFinished(False), [activity.Snapshot])
  |> expect(Failed("full"))
  |> send(Main, activity.CompactionStarted, [activity.Snapshot])
  |> send(Main, activity.CompactionFailed(True, "ignored"), [
    activity.Publish(Idle),
  ])
  |> expect(Idle)
  |> send(Main, activity.CompactionStarted, [activity.Snapshot])
  |> send(Main, activity.CompactionFinished(True), [activity.Publish(Done)])
  |> expect(Done)
}

fn overlapping_prompts() {
  let open = activity.PromptOpened("input", "name")
  let close = activity.PromptClosed("input", "name")
  let permission = activity.PromptClosed("confirm", "name")
  let remaining =
    session()
    |> send(Main, activity.ToolStarted("ask"), [activity.Snapshot])
    |> send(Main, open, [activity.Snapshot])
    |> send(Main, open, [activity.Snapshot])
    |> send(Main, activity.PromptOpened("confirm", "name"), [activity.Snapshot])
    |> expect(Permission("name"))
    |> send(Main, close, [activity.Snapshot])
    |> expect(Permission("name"))
    |> send(Main, permission, [activity.Snapshot])
    |> expect(Question("name"))
    |> send(Main, permission, [])
    |> send(Main, activity.PromptClosed("input", "other"), [])
  assert remaining.main.activities
    == [
      activity.Working("tool:ask", Busy),
      activity.Blocked("prompt:input:1", Question("name"), "name"),
    ]
  remaining
  |> send(Main, close, [activity.Snapshot])
  |> expect(Busy)
  |> send(Main, activity.ToolFinished("ask"), [activity.Snapshot])
  |> expect(Idle)
}

fn repeated_snapshot() {
  let snapshot = [registry.Working(Busy)]
  let active =
    registry.init(Idle)
    |> deliver("background", snapshot, [activity.Snapshot, activity.Snapshot])
  assert registry.status(active) == Busy
  let cleared = deliver(active, "background", [], [activity.Snapshot])
  assert registry.status(cleared) == Idle
}

fn latest_blocked_source() {
  session()
  |> send(Main, activity.PromptOpened("input", "first"), [activity.Snapshot])
  |> send(Main, activity.PromptOpened("confirm", "second"), [activity.Snapshot])
  |> expect(Permission("second"))
  |> send(Child, activity.PromptOpened("input", "third"), [activity.Snapshot])
  |> expect(Question("third"))
  |> send(Main, activity.ToolStarted("later"), [activity.Snapshot])
  |> expect(Permission("second"))
  |> remove("main")
  |> remove("main")
  |> remove("unknown")
  |> expect(Question("third"))
  |> remove("child")
  |> expect(Idle)
}

fn background_survives_settlement(aborted, failed, outcome) {
  session()
  |> send(Child, activity.ToolStarted("one"), [activity.Snapshot])
  |> send(Child, activity.ToolStarted("two"), [activity.Snapshot])
  |> send(Child, activity.PromptOpened("input", "wait"), [activity.Snapshot])
  |> send(Main, activity.RunStarted, starting)
  |> expect(Question("wait"))
  |> send(Main, activity.AssistantFinished(failed, "error"), [])
  |> send(Main, activity.RunSettled(aborted), [activity.Publish(outcome)])
  |> expect(Question("wait"))
  |> send(Child, activity.PromptClosed("input", "wait"), [activity.Snapshot])
  |> expect(Busy)
  |> send(Child, activity.ToolFinished("one"), [activity.Snapshot])
  |> expect(Busy)
  |> send(Child, activity.ToolFinished("two"), [activity.Snapshot])
  |> expect(outcome)
}

fn explicit_outcome(message_constructor, without_message) {
  let with_message = message_constructor("latest outcome")
  let working =
    registry.init(Idle)
    |> deliver("background", [registry.Working(Busy)], [activity.Snapshot])
    |> deliver("agent", [], [activity.Publish(Done)])
    |> deliver("tools", [], [activity.Publish(with_message)])
  assert registry.status(working) == Busy
  let resting =
    working
    |> deliver("agent", [], [activity.Snapshot])
    |> registry.remove("tools")
    |> registry.remove("background")
  assert registry.status(resting) == with_message
  let cleared =
    deliver(resting, "agent", [], [activity.Publish(without_message)])
  assert registry.status(cleared) == without_message
}

fn fresh_session() {
  let _ =
    session()
    |> send(Main, activity.RunStarted, starting)
    |> send(Main, activity.RunSettled(False), [activity.Publish(Done)])
    |> send(Child, activity.PromptOpened("confirm", "old"), [activity.Snapshot])
    |> expect(Permission("old"))
    |> remove("child")
    |> expect(Done)
  session()
  |> expect(Idle)
  |> send(Child, activity.PromptClosed("confirm", "old"), [])
  |> send(Main, activity.PromptOpened("input", "new"), [activity.Snapshot])
  |> expect(Question("new"))
}

pub fn main() {
  let _ = nested_tools()
  let _ = failures_and_retries()
  let _ = compaction()
  let _ = overlapping_prompts()
  let _ = repeated_snapshot()
  let _ = latest_blocked_source()
  let _ = background_survives_settlement(True, True, Idle)
  let _ = background_survives_settlement(False, False, Done)
  let _ = background_survives_settlement(False, True, Failed("error"))
  let _ = explicit_outcome(IdleWithMessage, Idle)
  let _ = explicit_outcome(DoneWithMessage, Done)
  let _ = explicit_outcome(Failed, FailedWithoutMessage)
  let _ = fresh_session()
  Nil
}
