import woodpecker as ci
import woodpecker_cards as cards
import woodpecker_diagnostics as logs

@external(javascript, "./woodpecker_js.mjs", "quote")
fn quote(text: String) -> String

@external(javascript, "./chat_preview_js.mjs", "jsonString")
fn json_string(text: String) -> String

pub type Entry {
  State(name: String, state: String)
  Monitoring(name: String)
}

pub type Action {
  Sample(entry: Entry, text: String)
  Diagnostics(repository: String, pipeline: Int, progress: String)
}

pub fn sample(state) {
  case state {
    "monitoring-error" -> Monitoring("chat-preview-monitoring")
    _ -> State("chat-preview-state", state)
  }
}

pub fn select(state) {
  case state {
    "failure" ->
      Diagnostics(
        "jruz/jruz.io",
        10,
        "Loading pipeline details and failed-step logs…",
      )
    _ ->
      Sample(
        sample(state),
        "Sample " <> state <> " preview rendered. No CI requests made.",
      )
  }
}

const repo = "owner/repo"

fn pipeline(state) {
  ci.Pipeline(Nil, 42, 42, state, "main", "a1b2c3d", [], [])
}

pub fn monitoring_sample() {
  let p = pipeline("running")
  #(repo, p.branch, "Request timed out", p)
}

fn muted(text) {
  cards.Row(text, "muted", False)
}

pub fn state_card(state) {
  let p = pipeline(state)
  let card = cards.notification(repo, p, logs.Status)
  let rows = ci.append(card.rows, [muted("Sample data · layout preview")])
  cards.Card(..card, rows:)
}

fn last_known(snapshot: List(ci.Pipeline(a))) {
  case snapshot {
    [] -> "No last-known pipeline status available."
    [p, ..] ->
      "Last known: #"
      <> ci.decimal(p.number)
      <> " "
      <> p.status
      <> " · "
      <> ci.prefix(p.commit, 7)
      <> " (may be stale)"
  }
}

fn recovery(repository, branch) {
  let check =
    "  woodpecker-cli pipeline ls '"
    <> quote(repository)
    <> "' --branch '"
    <> quote(branch)
    <> "' --limit 1"
  let resume =
    "  woodpecker_watch({\"branch\":"
    <> json_string(branch)
    <> ",\"repo\":"
    <> json_string(repository)
    <> "})"
  [
    cards.Row("", "", False),
    muted("View current status:"),
    cards.Row(check, "accent", False),
    cards.Row("", "", False),
    muted("Resume monitoring:"),
    cards.Row(resume, "accent", False),
  ]
}

pub fn monitoring_card(repository, branch, reason, snapshot) {
  let identity = case repository, branch {
    "", _ | _, "" -> cards.Unknown
    _, _ -> cards.Known(repository, ci.Branch(branch))
  }
  let card = cards.monitoring(identity, reason)
  let status = last_known(snapshot)
  let details = [muted(status), ..recovery(repository, branch)]
  let rows = ci.append([muted("Sample data"), ..card.rows], details)
  cards.Card(..card, rows:)
}

pub type ResultCard {
  ResultCard(title: String, state: String, status: String, show_rows: Bool)
}

pub fn result_card(expanded, failed, partial) {
  let title = "Chat preview"
  case failed, partial {
    True, _ -> ResultCard(title, "failure", "Failed", True)
    False, True -> ResultCard(title, "running", "Rendering", True)
    False, False -> ResultCard(title, "success", "Rendered", expanded)
  }
}
