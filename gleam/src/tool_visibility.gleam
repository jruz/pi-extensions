pub type Mode {
  Calls
  Full
}

pub type Visibility {
  Visible(mode: Mode)
  Hidden(mode: Mode)
}

pub type Event {
  Show(Mode)
  Hide
  Toggle
}

pub fn init() -> Visibility {
  Visible(Calls)
}

pub fn update(current: Visibility, event: Event) -> Visibility {
  case event, current {
    Show(mode), _ -> Visible(mode)
    Hide, Hidden(_) -> current
    Toggle, Hidden(mode) -> Visible(mode)
    _, Visible(mode) -> Hidden(mode)
  }
}
