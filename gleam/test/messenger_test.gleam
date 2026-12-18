import messenger as m
import messenger_session as s

const incoming =
  m.Message("one", "hello", "normal", "me", "", "peer", "/project/A", 0)

const draft =
  m.Message("two", "ACK", "normal", "peer", "one", "me", "/project/B", 1)

fn step(model, event) {
  m.update(model, event, fn(text) { [text] })
}

pub fn main() {
  let assert #(s.Offline, s.None) =
    s.update(s.Offline, s.Started("/projects2", "/projects", "/"))
  let assert #(offline, s.Start("/projects/a")) =
    s.update(s.Offline, s.Started("/projects/a", "/projects", "/"))
  let assert #(_, s.None) = s.update(offline, s.Tool)
  let assert #(online, s.None) = s.update(offline, s.Registered("agent"))
  let assert #(_, s.Execute("agent")) = s.update(online, s.Tool)
  let assert #(_, s.Record("agent")) = s.update(online, s.Context)
  let assert #(s.Offline, s.Stop("agent")) = s.update(online, s.Shutdown)
  let assert s.Identify = s.action("me", [], [], [], [], [], [])
  let assert s.ListPeers = s.action("peers", [], [], [], [], [], [])
  let assert s.ReadHistory(20, 0) = s.action("history", [], [], [], [], [], [])
  let assert s.ReadHistory(3, 5) = s.action("history", [], [], [], [], [3], [5])
  let assert s.Invalid("messenger: to is required") =
    s.action("send", [], [], [], [], [], [])
  let assert s.Invalid("messenger: message is required") =
    s.action("send", ["peer"], [], [], [], [], [])
  let assert s.Invalid("messenger: replyTo is required for replies") =
    s.action("reply", ["peer"], ["ACK"], [], [], [], [])
  let assert s.Send("peer", "ACK", True, ["one"]) =
    s.action("reply", ["peer"], ["ACK"], ["urgent"], ["one"], [], [])

  let path = "/home/user/dev/projects/tools"
  let a = m.Peer("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", path, "idle")
  let b = m.Peer("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", path, "busy")
  let assert "No online peers." = m.peers([])
  let assert "id: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\nproject: /home/user/dev/projects/tools\nstatus: idle\n\nid: bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb\nproject: /home/user/dev/projects/tools\nstatus: busy" =
    m.other_agents("me", [a, m.Peer("me", path, "busy"), b], fn(p) { p.id })
    |> m.peers
  let reply =
    m.Message(
      ..incoming,
      reply: "22222222-2222-4222-8222-222222222222",
      body: "ACK",
    )
  let initial = m.init("me", "live")
  let assert #(model, m.None) = step(initial, m.Receive("live", reply))
  let assert #(
    _,
    m.Inject(
      "message-id: one\nfrom: peer\nproject: /project/A\npriority: normal\nreply-to: 22222222-2222-4222-8222-222222222222\nmessage:\nACK",
      False,
      False,
    ),
  ) = step(model, m.PollNormal(True))

  let empty = m.init("me", "live")
  let assert #(_, m.Reject("messenger: recipient runtime replaced")) =
    step(empty, m.Receive("old", incoming))
  let assert #(_, m.Reject("messenger: wrong recipient")) =
    step(empty, m.Receive("live", draft))
  let assert #(waiting, m.None) = step(empty, m.Receive("live", incoming))
  let assert #(_, m.None) = step(waiting, m.PollNormal(False))
  let urgent = m.Message(..incoming, id: "urgent", priority: "urgent")
  let assert #(both, m.None) = step(waiting, m.Receive("live", urgent))
  let assert #(injected, m.Inject(text, True, False)) = step(both, m.PollUrgent)
  let assert #(_, m.None) = step(injected, m.PollUrgent)
  let assert #(retry, m.None) = step(injected, m.Failed(text, False))
  assert step(retry, m.PollUrgent) == #(injected, m.Inject(text, True, False))
  let assert #(all, m.Inject(normal, False, True)) =
    step(injected, m.PollNormal(True))
  let assert #(unread, m.None) =
    step(all, m.Context(["message-id: one", text], [normal]))
  let assert #(_, m.Withheld(_)) = step(unread, m.Draft(draft))
  let assert #(read, m.None) = step(unread, m.Context([normal], []))
  let assert #(_, m.Resolve) = step(read, m.Draft(draft))

  let empty = m.init("me", "live")
  let assert #(_, m.Reject("messenger: cannot send to yourself")) =
    step(empty, m.Draft(incoming))
  let assert #(_, m.Reject("messenger: invalid or unread reply target: one")) =
    step(empty, m.Draft(draft))
  let plain = m.Message(..draft, reply: "")
  let assert #(_, m.Resolve) = step(empty, m.Draft(plain))
  let assert #(waiting, m.None) = step(empty, m.Receive("live", incoming))
  let assert #(held, m.Withheld(first)) =
    m.update(waiting, m.Resolved(plain), fn(_) { ["A", "B"] })
  assert step(held, m.Draft(draft)) == #(held, m.Withheld(first))
  let assert #(partial, m.None) = step(held, m.Context([], [first]))
  let assert #(_, m.Withheld(second)) = step(partial, m.Draft(draft))
  assert second != first
  let assert #(read, m.None) = step(partial, m.Context([], [second]))
  let assert #(_, m.Resolve) = step(read, m.Draft(draft))
  let assert #(_, m.Transmit) = step(read, m.Resolved(draft))
  let assert #(
    sent,
    m.Output("to: peer\nproject: /project/A\npriority: normal\nmessage:\nACK"),
  ) = step(read, m.Accepted(draft, "/project/A"))
  let assert #(
    _,
    m.Output(
      "1970-01-01T00:00:00.000Z received acknowledged id=one from=peer to=me replyTo=none\nhello\nShowing 1 of 2; offset=1. History exists only until reload or shutdown.",
    ),
  ) = step(sent, m.History(1, 1))
  let assert #(stopped, m.Stop) = step(sent, m.Shutdown)
  let assert #(_, m.None) = step(stopped, m.Shutdown)
  let assert #(_, m.Reject("messenger: session stopped")) =
    step(stopped, m.Resolved(draft))
  let assert #(
    _,
    m.Output(
      "\nShowing 0 of 0; offset=0. History exists only until reload or shutdown.",
    ),
  ) = step(stopped, m.History(20, 0))
  Nil
}
