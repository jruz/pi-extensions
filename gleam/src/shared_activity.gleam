import shared

pub const channel = "activity:update"

pub type Model {
  Open(sources: List(String))
  Closed
}

pub type Event {
  Replace(String)
  Remove(String)
  Close
}

pub type Effect {
  Forward
  Cleanup(List(String))
  Ignore
}

pub fn update(model, event) {
  case model, event {
    Closed, _ -> #(Closed, Ignore)
    Open(sources), Close -> #(Closed, Cleanup(sources))
    Open(sources), Replace(source) -> #(
      Open(shared.include(sources, source, True)),
      Forward,
    )
    Open(sources), Remove(source) -> #(
      Open(shared.include(sources, source, False)),
      Forward,
    )
  }
}
