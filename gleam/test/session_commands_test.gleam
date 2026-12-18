import session_commands as sessions

pub fn main() {
  let assert [
    sessions.Command("reference", _, reference),
    sessions.Command("clear", _, clear),
    sessions.Command("clw", _, alias),
  ] = sessions.commands()

  let unused = fn() { panic as "Empty sessions must not read the previous ID" }
  assert sessions.update(clear, unused) == sessions.StartEmpty
  assert sessions.update(alias, unused) == sessions.StartEmpty
  assert sessions.update(reference, fn() { "old-session" })
    == sessions.StartWithMessage(
      "Continue the previous session. Read it with:\n`agent-sessions read old-session --jsonl`",
    )
}
