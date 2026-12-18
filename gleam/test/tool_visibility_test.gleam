import tool_visibility as view

pub fn main() {
  let start = view.init()
  assert start == view.Visible(view.Calls)
  let hidden = view.update(start, view.Toggle)
  assert hidden == view.Hidden(view.Calls)
  assert view.update(hidden, view.Toggle) == start

  let show_full = view.Show(view.Full)
  let full = view.update(hidden, show_full)
  assert full == view.Visible(view.Full)
  let suppressed = full |> view.update(view.Hide) |> view.update(view.Hide)
  assert suppressed == view.Hidden(view.Full)
  assert view.update(suppressed, view.Toggle) == full
  assert view.update(full, view.Toggle) == suppressed

  let show_calls = view.Show(view.Calls)
  assert view.update(suppressed, show_calls) == start
  assert view.update(full, show_calls) == start
  assert view.update(start, show_full) == full
}
