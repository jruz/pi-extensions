pub type Model(batch, report) {
  Model(
    active: Bool,
    notifications: List(String),
    batches: List(#(String, batch)),
    completed: List(#(String, report)),
  )
}

pub type Event(batch, report) {
  Activated
  Deactivated
  JobStarted(String)
  JobAccepted(String)
  JobStopped(String)
  BatchStarted(String, batch)
  BatchAccepted(String, report)
}

pub type Entry {
  Started(id: String)
  LaunchFailed
}

pub fn update(
  model: Model(b, r),
  event: Event(b, r),
  entries: fn(b) -> List(Entry),
) {
  let next = transition(model, event)
  case next.active {
    False -> #(next, 0, [])
    True -> {
      let count = size(next.notifications, 0) + size(next.batches, 0)
      let ids = batch_ids(next.batches, entries)
      #(next, count, append(next.notifications, ids))
    }
  }
}

fn transition(model: Model(b, r), event: Event(b, r)) {
  case event {
    Activated -> Model(..model, active: True)
    Deactivated -> Model(..model, active: False)
    JobStarted(id) ->
      Model(..model, notifications: insert(model.notifications, id))
    JobAccepted(id) | JobStopped(id) ->
      Model(..model, notifications: remove_job(model.notifications, id))
    BatchStarted(id, batch) ->
      Model(..model, batches: put(model.batches, id, batch))
    BatchAccepted(id, report) -> {
      let retained = drop(model.completed, size(model.completed, 0) - 31)
      Model(
        ..model,
        batches: remove_batch(model.batches, id),
        completed: put(retained, id, report),
      )
    }
  }
}

fn batch_ids(batches, entries) {
  case batches {
    [] -> []
    [#(_, batch), ..rest] -> {
      let launches = entries(batch)
      let tail = batch_ids(rest, entries)
      started(launches, tail)
    }
  }
}

fn started(entries, ids) {
  case entries {
    [] -> ids
    [Started(id), ..rest] -> [id, ..started(rest, ids)]
    [LaunchFailed, ..rest] -> started(rest, ids)
  }
}

fn append(items, tail) {
  case items {
    [] -> tail
    [item, ..rest] -> [item, ..append(rest, tail)]
  }
}

fn insert(items, id) {
  case items {
    [] -> [id]
    [key, ..] if key == id -> items
    [key, ..rest] -> [key, ..insert(rest, id)]
  }
}

fn remove_job(items, id) {
  case items {
    [] -> []
    [key, ..rest] if key == id -> rest
    [key, ..rest] -> [key, ..remove_job(rest, id)]
  }
}

fn put(items, id, value) {
  case items {
    [] -> [#(id, value)]
    [#(key, _), ..rest] if key == id -> [#(id, value), ..rest]
    [item, ..rest] -> [item, ..put(rest, id, value)]
  }
}

fn remove_batch(items, id) {
  case items {
    [] -> []
    [#(key, _), ..rest] if key == id -> rest
    [item, ..rest] -> [item, ..remove_batch(rest, id)]
  }
}

fn size(items, count) {
  case items {
    [] -> count
    [_, ..rest] -> size(rest, count + 1)
  }
}

fn drop(items, count) {
  case items {
    [_, ..rest] if count > 0 -> drop(rest, count - 1)
    _ -> items
  }
}
