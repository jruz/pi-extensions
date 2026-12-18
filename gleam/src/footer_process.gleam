pub type Event {
  Start(String, String, List(String))
  End(String)
}

type Root {
  Outside
  Script(String)
}

type Call {
  Call(id: String, root: Root)
}

pub opaque type Processes {
  Processes(calls: List(Call), count: Int, nested: Int)
}

pub fn empty() {
  Processes([], 0, 0)
}

pub fn count(state: Processes) {
  state.count
}

pub fn nested(state: Processes) {
  state.nested
}

fn contribution(call: Call) {
  case call.root {
    Script(root) if root != call.id -> 1
    _ -> 0
  }
}

fn lookup(calls: List(Call), id: String) {
  case calls {
    [] -> Outside
    [call, ..] if call.id == id -> call.root
    [_, ..rest] -> lookup(rest, id)
  }
}

fn remove(calls: List(Call), id: String) {
  case calls {
    [] -> #([], 0, 0)
    [call, ..rest] if call.id == id -> #(rest, 1, contribution(call))
    [call, ..rest] -> {
      let #(others, total, children) = remove(rest, id)
      #([call, ..others], total, children)
    }
  }
}

fn finish(state: Processes, id: String) {
  let #(calls, total, children) = remove(state.calls, id)
  Processes(calls, state.count - total, state.nested - children)
}

pub fn update(state: Processes, event: Event) {
  case event {
    End(id) -> finish(state, id)
    Start(id, name, parent) -> {
      let root = case name, parent {
        "codemode", [] -> Script(id)
        _, [key, ..] -> lookup(state.calls, key)
        _, [] -> Outside
      }
      let call = Call(id, root)
      let others = finish(state, id)
      Processes(
        [call, ..others.calls],
        others.count + 1,
        others.nested + contribution(call),
      )
    }
  }
}
