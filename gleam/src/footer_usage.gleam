fn window(
  windows: List(a),
  minutes: fn(a, Float) -> Bool,
  duration: Float,
  unavailable: a,
) {
  case windows {
    [] -> unavailable
    [first, ..rest] ->
      case minutes(first, duration) {
        True -> first
        False -> window(rest, minutes, duration, unavailable)
      }
  }
}

pub fn limits(windows: List(a), minutes: fn(a, Float) -> Bool, unavailable: a) {
  #(
    window(windows, minutes, 300.0, unavailable),
    window(windows, minutes, 10_080.0, unavailable),
  )
}
