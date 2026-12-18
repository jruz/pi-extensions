import background_registry as r

pub fn main() {
  reservations()
  retention()
  shutdown()
}

fn reservations() {
  let initial = r.initial()
  assert initial == r.Registry(False, [], [], [])
  let reserved =
    initial
    |> r.update(r.Reserved(1), [])
    |> r.update(r.Reserved(2), [])
    |> r.update(r.Reserved(1), [])
  assert reserved.reservations == [1, 2]
  assert r.at_capacity(2, 6, 8)
  assert r.at_capacity(2, 7, 8)
  let released =
    reserved
    |> r.update(r.Released(1), [])
    |> r.update(r.Released(1), [])
  assert released.reservations == [2]
  assert !r.at_capacity(1, 6, 8)
}

fn recent(model, count, id) {
  case count {
    0 -> model
    _ -> {
      let next = r.update(model, r.Published(id, count), ["attached"])
      recent(next, count - 1, id <> "x")
    }
  }
}

fn retention() {
  let initial = r.initial()
  let expected = recent(initial, 32, "x")
  let history =
    initial
    |> r.update(r.Retained("pending"), [])
    |> r.update(r.Retained("pending"), [])
    |> r.update(r.Published("pending", 1), [])
    |> r.update(r.Published("old", 2), [])
    |> r.update(r.Published("attached", 3), [])
    |> r.update(r.Published("pending", 4), [])
    |> recent(32, "x")
  assert history.pending == ["pending"]
  assert history.completed
    == [#("pending", 4), #("attached", 3), ..expected.completed]
  let reported =
    r.update(history, r.Reported(["other", "pending"]), ["attached"])
  assert reported.pending == []
  assert reported.completed == [#("attached", 3), ..expected.completed]
  assert r.update(reported, r.Removed, []) == expected
  let stopped = r.update(history, r.Stopped("pending"), ["attached"])
  assert stopped == reported
}

fn shutdown() {
  let closing =
    r.initial()
    |> r.update(r.Reserved(1), [])
    |> r.update(r.Retained("a"), [])
    |> r.update(r.Published("a", 2), [])
    |> r.update(r.Closing, [])
  assert closing == r.Registry(True, [#("a", 2)], ["a"], [1])
  assert r.update(closing, r.Closed, []) == r.Registry(True, [], [], [1])
}
