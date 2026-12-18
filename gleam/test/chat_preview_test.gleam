import chat_preview as preview
import woodpecker_cards as cards

fn state_sample(state, label) {
  let entry = preview.State("chat-preview-state", state)
  let message = "Sample " <> state <> " preview rendered. No CI requests made."
  assert preview.select(state) == preview.Sample(entry, message)
  assert preview.state_card(state)
    == cards.Card(state, label, [
      cards.Row("owner/repo · branch main · #42 · a1b2c3d", "", True),
      cards.Row("Sample data · layout preview", "muted", False),
    ])
}

fn stopped_monitor() {
  assert preview.select("monitoring-error")
    == preview.Sample(
      preview.Monitoring("chat-preview-monitoring"),
      "Sample monitoring-error preview rendered. No CI requests made.",
    )
  let #(repo, branch, reason, pipeline) = preview.monitoring_sample()
  assert preview.monitoring_card(repo, branch, reason, [pipeline])
    == cards.Card("failure", "Monitoring stopped", [
      cards.Row("Sample data", "muted", False),
      cards.Row("owner/repo · branch main", "", True),
      cards.Row("Reason: Request timed out", "", False),
      cards.Row("Subscribe again to resume monitoring.", "muted", False),
      cards.Row(
        "Last known: #42 running · a1b2c3d (may be stale)",
        "muted",
        False,
      ),
      cards.Row("", "", False),
      cards.Row("View current status:", "muted", False),
      cards.Row(
        "  woodpecker-cli pipeline ls 'owner/repo' --branch 'main' --limit 1",
        "accent",
        False,
      ),
      cards.Row("", "", False),
      cards.Row("Resume monitoring:", "muted", False),
      cards.Row(
        "  woodpecker_watch({\"branch\":\"main\",\"repo\":\"owner/repo\"})",
        "accent",
        False,
      ),
    ])
}

pub fn main() {
  state_sample("running", "Running")
  state_sample("pending", "Pending")
  stopped_monitor()
  diagnostics()
  let card = preview.monitoring_card("a/b", "it's\"", "timeout", [])
  let assert [
    _,
    _,
    _,
    _,
    cards.Row("No last-known pipeline status available.", "muted", False),
    _,
    _,
    cards.Row(check, _, _),
    _,
    _,
    cards.Row(resume, _, _),
  ] = card.rows
  assert check
    == "  woodpecker-cli pipeline ls 'a/b' --branch 'it'\\''s\"' --limit 1"
  assert resume
    == "  woodpecker_watch({\"branch\":\"it's\\\"\",\"repo\":\"a/b\"})"
}

fn diagnostics() {
  assert preview.select("failure")
    == preview.Diagnostics(
      "jruz/jruz.io",
      10,
      "Loading pipeline details and failed-step logs…",
    )
  assert preview.result_card(False, False, True)
    == preview.ResultCard("Chat preview", "running", "Rendering", True)
  assert preview.result_card(False, True, True)
    == preview.ResultCard("Chat preview", "failure", "Failed", True)
  assert preview.result_card(False, False, False)
    == preview.ResultCard("Chat preview", "success", "Rendered", False)
  assert preview.result_card(True, False, False)
    == preview.ResultCard("Chat preview", "success", "Rendered", True)
}
