const history_limit = 32

pub type Registry(token, job) {
  Registry(
    closed: Bool,
    completed: List(#(String, job)),
    pending: List(String),
    reservations: List(token),
  )
}

pub type Event(token, job) {
  Closing
  Closed
  Reserved(token)
  Released(token)
  Published(String, job)
  Removed
  Retained(String)
  Reported(List(String))
  Stopped(String)
}

pub fn initial() -> Registry(token, job) {
  Registry(False, [], [], [])
}

pub fn at_capacity(reservations: Int, running: Int, limit: Int) {
  reservations + running >= limit
}

pub fn update(
  model: Registry(t, j),
  event: Event(t, j),
  attached: List(String),
) {
  case event {
    Closing -> Registry(..model, closed: True)
    Closed -> Registry(..model, completed: [], pending: [])
    Reserved(token) ->
      Registry(..model, reservations: insert(model.reservations, token))
    Released(token) ->
      Registry(..model, reservations: excluding(model.reservations, [token]))
    Published(id, job) -> {
      let completed = publish(model.completed, id, job)
      Registry(..model, completed:) |> trim(attached)
    }
    Removed -> trim(model, attached)
    Retained(id) -> Registry(..model, pending: insert(model.pending, id))
    Reported(ids) -> {
      let pending = excluding(model.pending, ids)
      Registry(..model, pending:) |> trim(attached)
    }
    Stopped(id) ->
      Registry(
        ..model,
        completed: remove(model.completed, id),
        pending: excluding(model.pending, [id]),
      )
  }
}

fn insert(items, value) {
  case items {
    [] -> [value]
    [item, ..] if item == value -> items
    [item, ..rest] -> [item, ..insert(rest, value)]
  }
}

fn contains(items, value) {
  case items {
    [] -> False
    [item, ..] if item == value -> True
    [_, ..rest] -> contains(rest, value)
  }
}

fn excluding(items, excluded) {
  case items {
    [] -> []
    [item, ..rest] ->
      case contains(excluded, item) {
        True -> excluding(rest, excluded)
        False -> [item, ..excluding(rest, excluded)]
      }
  }
}

fn publish(history, id, job) {
  case history {
    [] -> [#(id, job)]
    [#(key, _), ..rest] if key == id -> [#(id, job), ..rest]
    [entry, ..rest] -> [entry, ..publish(rest, id, job)]
  }
}

fn remove(history, id) {
  case history {
    [] -> []
    [#(key, _), ..rest] if key == id -> rest
    [entry, ..rest] -> [entry, ..remove(rest, id)]
  }
}

fn size(items, count) {
  case items {
    [] -> count
    [_, ..rest] -> size(rest, count + 1)
  }
}

fn trim(model: Registry(t, j), attached) {
  let excess = size(model.completed, 0) - history_limit
  let completed = retain(model.completed, excess, model.pending, attached)
  Registry(..model, completed:)
}

fn retain(history, excess, pending, attached) {
  case history {
    [#(id, _) as entry, ..rest] if excess > 0 -> {
      let tail = retain(rest, excess - 1, pending, attached)
      case contains(pending, id) || contains(attached, id) {
        True -> [entry, ..tail]
        False -> tail
      }
    }
    _ -> history
  }
}
