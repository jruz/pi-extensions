pub type Activity(a, title) {
  Working(id: String, value: a)
  Blocked(id: String, value: a, message: title)
}

pub type Model(a, title, outcome) {
  Model(activities: List(Activity(a, title)), outcome: outcome, sequence: Int)
}

pub type Transition(a, title, outcome) {
  Transition(
    model: Model(a, title, outcome),
    publications: List(Publication(outcome)),
  )
}

pub type Publication(outcome) {
  Snapshot
  Publish(outcome)
}

pub type Event(title) {
  RunRequested
  RunStarted
  AssistantFinished(failed: Bool, error: title)
  RunSettled(aborted: Bool)
  ToolStarted(id: String)
  ToolFinished(id: String)
  CompactionStarted
  CompactionFinished(manual: Bool)
  CompactionFailed(aborted: Bool, error: title)
  PromptOpened(kind: String, title: title)
  PromptClosed(kind: String, title: title)
}

pub type Boundary(a, title, outcome) {
  Boundary(
    idle: outcome,
    done: outcome,
    failure: fn(title) -> outcome,
    working: fn(String) -> a,
    blocked: fn(String, Bool, title) -> a,
  )
}

@external(javascript, "./strings.mjs", "startsWith")
fn starts_with(string: String, prefix: String) -> Bool

@external(javascript, "./strings.mjs", "decimal")
fn decimal(number: Int) -> String

pub fn init(boundary: Boundary(a, title, outcome)) -> Model(a, title, outcome) {
  Model([], boundary.idle, 0)
}

fn contains(items: List(Activity(a, title)), id: String) {
  case items {
    [] -> False
    [item, ..] if item.id == id -> True
    [_, ..rest] -> contains(rest, id)
  }
}

fn insert(items: List(Activity(a, title)), activity: Activity(a, title)) {
  case items {
    [] -> [activity]
    [item, ..rest] if item.id == activity.id -> [activity, ..rest]
    [item, ..rest] -> [item, ..insert(rest, activity)]
  }
}

fn remove(items: List(Activity(a, title)), id: String) {
  case items {
    [] -> []
    [item, ..rest] if item.id == id -> remove(rest, id)
    [item, ..rest] -> [item, ..remove(rest, id)]
  }
}

fn latest_prompt(
  items: List(Activity(a, title)),
  prefix: String,
  title: title,
  found: Result(String, Nil),
) {
  case items {
    [] -> found
    [Blocked(id, _, message), ..rest] if message == title -> {
      let next = case starts_with(id, prefix) {
        True -> Ok(id)
        False -> found
      }
      latest_prompt(rest, prefix, title, next)
    }
    [_, ..rest] -> latest_prompt(rest, prefix, title, found)
  }
}

fn start(model: Model(a, title, outcome), activity, publications) {
  Transition(Model(..model, activities: insert(model.activities, activity)), [
    Snapshot,
    ..publications
  ])
}

fn finish(model: Model(a, title, outcome), id, publication) {
  Transition(Model(..model, activities: remove(model.activities, id)), [
    publication,
  ])
}

pub fn update(
  model: Model(a, title, outcome),
  event: Event(title),
  boundary: Boundary(a, title, outcome),
) {
  case event {
    RunRequested | RunStarted ->
      case event == RunStarted && contains(model.activities, "run") {
        True -> Transition(model, [])
        False ->
          start(
            Model(..model, outcome: boundary.done),
            Working("run", boundary.working("run")),
            [Publish(boundary.done)],
          )
      }
    AssistantFinished(failed, error) -> {
      let outcome = case failed {
        True -> boundary.failure(error)
        False -> boundary.done
      }
      Transition(Model(..model, outcome:), [])
    }
    RunSettled(aborted) -> {
      let outcome = case aborted {
        True -> boundary.idle
        False -> model.outcome
      }
      finish(model, "run", Publish(outcome))
    }
    ToolStarted(id) -> {
      let key = "tool:" <> id
      start(model, Working(key, boundary.working(key)), [])
    }
    ToolFinished(id) -> finish(model, "tool:" <> id, Snapshot)
    CompactionStarted ->
      start(model, Working("compaction", boundary.working("compaction")), [])
    CompactionFinished(manual) -> {
      let publication = case manual {
        True -> Publish(boundary.done)
        False -> Snapshot
      }
      finish(model, "compaction", publication)
    }
    CompactionFailed(aborted, error) -> {
      let outcome = case aborted {
        True -> boundary.idle
        False -> boundary.failure(error)
      }
      finish(Model(..model, outcome:), "compaction", Publish(outcome))
    }
    PromptOpened(kind, title) -> {
      let sequence = model.sequence + 1
      let id = "prompt:" <> kind <> ":" <> decimal(sequence)
      let activity = boundary.blocked(id, kind == "confirm", title)
      start(Model(..model, sequence:), Blocked(id, activity, title), [])
    }
    PromptClosed(kind, title) ->
      case
        latest_prompt(
          model.activities,
          "prompt:" <> kind <> ":",
          title,
          Error(Nil),
        )
      {
        Ok(id) -> finish(model, id, Snapshot)
        Error(Nil) -> Transition(model, [])
      }
  }
}
