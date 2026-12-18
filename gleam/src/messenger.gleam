fn reverse_into(xs: List(a), tail: List(a)) {
  case xs {
    [] -> tail
    [x, ..rest] -> reverse_into(rest, [x, ..tail])
  }
}

fn concat(xs, ys) {
  let reversed = reverse_into(xs, [])
  reverse_into(reversed, ys)
}

fn collect(xs: List(a), f: fn(a) -> List(b), acc: List(b)) {
  case xs {
    [] -> reverse_into(acc, [])
    [x, ..rest] -> {
      let values = f(x)
      let next = reverse_into(values, acc)
      collect(rest, f, next)
    }
  }
}

fn map(xs, f) {
  collect(xs, fn(x) { [f(x)] }, [])
}

fn filter(xs, keep) {
  collect(
    xs,
    fn(x) {
      case keep(x) {
        True -> [x]
        False -> []
      }
    },
    [],
  )
}

fn merge(left: List(a), right: List(a), order: fn(a, a) -> Int, acc: List(a)) {
  case left, right {
    [], _ -> reverse_into(acc, right)
    _, [] -> reverse_into(acc, left)
    [x, ..xs], [y, ..ys] ->
      case order(x, y) <= 0 {
        True -> merge(xs, right, order, [x, ..acc])
        False -> merge(left, ys, order, [y, ..acc])
      }
  }
}

fn split(xs, n, acc) {
  case xs {
    [] -> #(reverse_into(acc, []), [])
    _ if n <= 0 -> #(reverse_into(acc, []), xs)
    [x, ..rest] -> split(rest, n - 1, [x, ..acc])
  }
}

fn sort(xs, order) {
  case xs {
    [] | [_] -> xs
    _ -> {
      let mid = count(xs, 0) / 2
      let #(left, right) = split(xs, mid, [])
      let a = sort(left, order)
      let b = sort(right, order)
      merge(a, b, order, [])
    }
  }
}

fn slice(xs, start, end) {
  let #(_, rest) = split(xs, start, [])
  let #(page, _) = split(rest, end - start, [])
  page
}

fn join(xs, separator) {
  case xs {
    [] -> ""
    [x, ..rest] -> join_rest(rest, separator, x)
  }
}

fn join_rest(xs, separator, acc) {
  case xs {
    [] -> acc
    [x, ..rest] -> join_rest(rest, separator, acc <> separator <> x)
  }
}

@external(javascript, "./messenger_js.mjs", "compare")
fn compare(x: String, y: String) -> Int

@external(javascript, "./messenger_js.mjs", "iso")
fn iso(time: Int) -> String

@external(javascript, "./strings.mjs", "decimal")
fn decimal(n: Int) -> String

fn any(xs: List(a), check: fn(a) -> Bool) -> Bool {
  case xs {
    [] -> False
    [x, ..rest] ->
      case check(x) {
        True -> True
        False -> any(rest, check)
      }
  }
}

fn count(xs: List(a), n: Int) -> Int {
  case xs {
    [] -> n
    [_, ..rest] -> count(rest, n + 1)
  }
}

pub type Message {
  Message(
    id: String,
    body: String,
    priority: String,
    recipient: String,
    reply: String,
    sender: String,
    path: String,
    time: Int,
  )
}

pub type Peer {
  Peer(id: String, path: String, status: String)
}

pub fn other_agents(self: String, agents: List(a), id: fn(a) -> String) {
  filter(agents, fn(agent) { id(agent) != self })
}

pub fn peers(agents: List(Peer)) {
  case agents {
    [] -> "No online peers."
    others ->
      map(others, fn(p) {
        "id: " <> p.id <> "\nproject: " <> p.path <> "\nstatus: " <> p.status
      })
      |> join("\n\n")
  }
}

fn received(m: Message) {
  let reply = case m.reply {
    "" -> ""
    id -> "\nreply-to: " <> id
  }
  "message-id: "
  <> m.id
  <> "\nfrom: "
  <> m.sender
  <> "\nproject: "
  <> m.path
  <> "\npriority: "
  <> m.priority
  <> reply
  <> "\nmessage:\n"
  <> m.body
}

pub fn delivery(messages: List(Message), introduce: Bool) {
  let prefix = case introduce {
    True ->
      "This message is from another Pi agent. Read the messenger skill before responding.\n\n"
    False -> ""
  }
  let lines = map(messages, received)
  prefix <> join(lines, "\n\n")
}

type Stage {
  Waiting
  Injected
  Checkpoint
  Read
  Sent
}

type Entry {
  Entry(message: Message, stage: Stage)
}

type Source {
  User
  Tool
}

type Batch {
  Batch(source: Source, ids: List(String), text: String)
}

pub opaque type Model {
  Model(
    id: String,
    instance: String,
    stopped: Bool,
    introduced: Bool,
    entries: List(Entry),
    batches: List(Batch),
  )
}

pub fn init(id: String, instance: String) {
  Model(id, instance, False, False, [], [])
}

pub fn stopped(model: Model) {
  model.stopped
}

pub type Event {
  Discover
  Receive(instance: String, message: Message)
  PollUrgent
  PollNormal(idle: Bool)
  Failed(text: String, introduced: Bool)
  Context(user: List(String), tool: List(String))
  Draft(message: Message)
  Resolved(message: Message)
  Accepted(message: Message, path: String)
  History(limit: Int, offset: Int)
  Shutdown
}

pub type Effect {
  None
  Reject(reason: String)
  Inject(text: String, urgent: Bool, introduced: Bool)
  Withheld(text: String)
  Resolve
  Transmit
  Output(text: String)
  Stop
}

fn store(model: Model, message: Message, stage: Stage) {
  let entries = filter(model.entries, fn(e) { e.message.id != message.id })
  Model(..model, entries: concat(entries, [Entry(message, stage)]))
}

fn history_line(model: Model, m: Message) {
  let direction = case m.sender == model.id {
    True -> " sent "
    False -> " received "
  }
  let acknowledged =
    any(model.entries, fn(e) {
      e.message.reply == m.id
      && e.message.sender == m.recipient
      && e.message.recipient == m.sender
    })
  let status = case acknowledged {
    True -> "acknowledged"
    False -> "queued"
  }
  let reply = case m.reply {
    "" -> "none"
    id -> id
  }
  iso(m.time)
  <> direction
  <> status
  <> " id="
  <> m.id
  <> " from="
  <> m.sender
  <> " to="
  <> m.recipient
  <> " replyTo="
  <> reply
  <> "\n"
  <> m.body
}

fn history(model: Model, limit: Int, offset: Int) {
  let page =
    model.entries
    |> sort(fn(a, b) {
      case b.message.time - a.message.time {
        0 -> compare(a.message.id, b.message.id)
        delta -> delta
      }
    })
    |> slice(offset, offset + limit)
  let lines = map(page, fn(e) { history_line(model, e.message) })
  join(lines, "\n")
  <> "\nShowing "
  <> { count(page, 0) |> decimal }
  <> " of "
  <> { count(model.entries, 0) |> decimal }
  <> "; offset="
  <> decimal(offset)
  <> ". History exists only until reload or shutdown."
}

fn includes(ids: List(String), id: String) {
  any(ids, fn(item) { item == id })
}

fn mark(model: Model, ids: List(String), stage: Stage) {
  let entries =
    map(model.entries, fn(e) {
      case includes(ids, e.message.id) {
        True -> Entry(..e, stage:)
        False -> e
      }
    })
  Model(..model, entries:)
}

fn context(model: Model, user: List(String), tool: List(String)) {
  let seen = fn(b: Batch) {
    case b.source {
      User -> includes(user, b.text)
      Tool -> includes(tool, b.text)
    }
  }
  let pending = filter(model.batches, fn(b) { !seen(b) })
  let matched = filter(model.batches, seen)
  let entries =
    map(model.entries, fn(e) {
      let read =
        any(matched, fn(b) {
          includes(b.ids, e.message.id)
          && {
            b.source == User
            || !any(pending, fn(part) {
              part.source == Tool && includes(part.ids, e.message.id)
            })
          }
        })
      case read {
        True -> Entry(..e, stage: Read)
        False -> e
      }
    })
  Model(..model, entries:, batches: pending)
}

fn rollback(model: Model, text: String, introduced: Bool) {
  let failed = fn(b: Batch) { b.source == User && b.text == text }
  case filter(model.batches, failed) {
    [] -> model
    [batch, ..] -> {
      let pending = filter(model.batches, fn(b) { !failed(b) })
      mark(Model(..model, batches: pending, introduced:), batch.ids, Waiting)
    }
  }
}

fn pages(parts: List(String), ids: List(String), index: Int, total: Int) {
  case parts {
    [] -> []
    [part, ..rest] -> {
      let header = case total {
        1 -> ""
        _ ->
          "Waiting batch part "
          <> decimal(index)
          <> " of "
          <> decimal(total)
          <> ". The draft remains withheld until every part is read.\n\n"
      }
      let text =
        "Message NOT sent. Read these waiting messages, reconsider your draft, then call messenger again to send your updated response.\n\n"
        <> header
        <> part
      [Batch(Tool, ids, text), ..pages(rest, ids, index + 1, total)]
    }
  }
}

fn batch(
  model: Model,
  entries: List(Entry),
  source: Source,
  paginate: fn(String) -> List(String),
) {
  let ordered = sort(entries, fn(a, b) { a.message.time - b.message.time })
  let messages = map(ordered, fn(e) { e.message })
  let ids = map(messages, fn(m) { m.id })
  let introduce = !model.introduced && any(messages, fn(m) { m.reply == "" })
  let text = delivery(messages, introduce)
  let next = Model(..model, introduced: model.introduced || introduce)
  case source {
    User -> {
      let batches = concat(model.batches, [Batch(User, ids, text)])
      let urgent = any(messages, fn(m) { m.priority == "urgent" })
      #(
        mark(Model(..next, batches:), ids, Injected),
        Inject(text, urgent, model.introduced),
      )
    }
    Tool -> {
      let parts = paginate(text)
      let total = count(parts, 0)
      let prepared = pages(parts, ids, 1, total)
      case prepared {
        [] -> #(model, Reject("messenger: empty checkpoint batch"))
        [first, ..] -> {
          let batches = concat(model.batches, prepared)
          #(
            mark(Model(..next, batches:), ids, Checkpoint),
            Withheld(first.text),
          )
        }
      }
    }
  }
}

fn poll(model: Model, priority: String, paginate: fn(String) -> List(String)) {
  case
    filter(model.entries, fn(e) {
      e.stage == Waiting && e.message.priority == priority
    })
  {
    [] -> #(model, None)
    waiting -> batch(model, waiting, User, paginate)
  }
}

fn send(
  model: Model,
  m: Message,
  resolved: Bool,
  paginate: fn(String) -> List(String),
) {
  let unread =
    filter(model.entries, fn(e) { e.stage != Sent && e.stage != Read })
  let queued =
    filter(model.batches, fn(b) {
      b.source == Tool && any(unread, fn(e) { includes(b.ids, e.message.id) })
    })
  case queued, unread {
    _, _ if m.recipient == model.id -> #(
      model,
      Reject("messenger: cannot send to yourself"),
    )
    [first, ..], _ -> #(model, Withheld(first.text))
    _, [_, ..] -> batch(model, unread, Tool, paginate)
    _, [] if resolved -> #(model, Transmit)
    _, [] -> {
      let valid =
        m.reply == ""
        || any(model.entries, fn(e) {
          e.stage == Read
          && e.message.id == m.reply
          && e.message.sender == m.recipient
        })
      case valid {
        True -> #(model, Resolve)
        False -> #(
          model,
          Reject("messenger: invalid or unread reply target: " <> m.reply),
        )
      }
    }
  }
}

pub fn update(
  model: Model,
  event: Event,
  paginate: fn(String) -> List(String),
) -> #(Model, Effect) {
  case event {
    History(limit, offset) -> #(model, Output(history(model, limit, offset)))
    Shutdown
      | PollUrgent
      | PollNormal(_)
      | Context(_, _)
      | Failed(_, _)
      if model.stopped
    -> #(model, None)
    _ if model.stopped -> #(model, Reject("messenger: session stopped"))
    Discover -> #(model, None)
    Receive(instance, _) if instance != model.instance -> #(
      model,
      Reject("messenger: recipient runtime replaced"),
    )
    Receive(_, m) if m.recipient != model.id -> #(
      model,
      Reject("messenger: wrong recipient"),
    )
    Receive(_, m) -> #(store(model, m, Waiting), None)
    PollUrgent -> poll(model, "urgent", paginate)
    PollNormal(True) -> poll(model, "normal", paginate)
    PollNormal(False) -> #(model, None)
    Failed(text, introduced) -> #(rollback(model, text, introduced), None)
    Context(user, tool) -> #(context(model, user, tool), None)
    Draft(m) -> send(model, m, False, paginate)
    Resolved(m) -> send(model, m, True, paginate)
    Accepted(m, path) -> #(
      store(model, m, Sent),
      Output(
        "to: "
        <> m.recipient
        <> "\nproject: "
        <> path
        <> "\npriority: "
        <> m.priority
        <> "\nmessage:\n"
        <> m.body,
      ),
    )
    Shutdown -> #(Model(..model, stopped: True, entries: [], batches: []), Stop)
  }
}
