pub const key = "agent-hooks"

pub const duration = 3000

pub type Session {
  Session(generation: Int, active: Bool)
}

pub type Status {
  Pending
  Success
  Failure
}

pub type Event {
  Start
  Shutdown
  Show(Int, String, Status)
  Expire(Int)
}

pub type Effect {
  Ignore
  Cancel
  Clear
  Display(String, Status, String)
}

pub fn active(session: Session, generation) {
  session.active && session.generation == generation
}

pub fn update(session: Session, event) {
  let next = session.generation + 1
  case event {
    Start -> #(Session(next, True), Clear)
    Shutdown -> #(Session(next, False), Cancel)
    Expire(id) ->
      case active(session, id) {
        True -> #(session, Clear)
        False -> #(session, Ignore)
      }
    Show(id, name, status) ->
      case active(session, id) {
        False -> #(session, Ignore)
        True -> {
          let symbol = case status {
            Pending -> "●"
            Success -> "✓"
            Failure -> "✗"
          }
          #(session, Display(name <> " ", status, symbol))
        }
      }
  }
}
