import deepseek as d

pub fn main() {
  discovery()
  cancellation()
  pricing()
  account()
}

fn discovery() {
  let initial = d.initial()
  assert d.ids(initial) == ["deepseek-flash", "deepseek-v4-pro"]
  let assert #(started, d.Refresh) = d.update(initial, d.SessionStarted)
  assert d.update(started, d.SessionStarted) == #(started, d.None)
  let assert #(active, d.None) = d.update(started, d.RefreshStarted(1))
  assert d.update(active, d.RefreshRequested) == #(active, d.Join(1))
  let assert #(failed, d.None) = d.update(active, d.RefreshSettled(1))
  assert d.ids(failed) == d.ids(initial)
  assert d.update(failed, d.RefreshRequested) == #(failed, d.Refresh)
  let assert #(retry, d.None) = d.update(failed, d.RefreshStarted(2))
  let ids = d.catalog(["deepseek-next", "deepseek-flash", "deepseek-next"])
  let assert #(registered, d.None) = d.update(retry, d.Registered(ids))
  let assert #(done, d.None) = d.update(registered, d.RefreshSettled(2))
  assert d.models(done)
    == "Models: deepseek-next, deepseek-flash, deepseek-v4-pro"
  assert d.update(done, d.SessionStarted) == #(done, d.None)
  let flash = d.Rates(0.15, 0.6, 0.003, 0.0)
  assert d.definition("deepseek-next")
    == d.Definition("DeepSeek Next", False, flash)
  assert d.definition("deepseek-flash")
    == d.Definition("DeepSeek Flash", True, flash)
  assert d.definition("deepseek-v4-pro")
    == d.Definition("DeepSeek V4 Pro", False, d.Rates(0.66, 1.98, 0.022, 0.0))
}

fn cancellation() {
  let assert #(active, d.None) = d.update(d.initial(), d.RefreshStarted(1))
  let assert #(idle, d.Abort(1)) = d.update(active, d.SessionShutdown)
  assert d.update(idle, d.SessionShutdown) == #(idle, d.None)
  let assert #(retry, d.None) = d.update(idle, d.RefreshStarted(2))
  let assert #(pending, d.None) = d.update(retry, d.RefreshSettled(1))
  assert d.update(pending, d.RefreshRequested) == #(pending, d.Join(2))
}

fn pricing() {
  let monday = 1_767_571_200_000
  let hour = 3_600_000
  let minute = 60_000
  assert d.is_peak_hour(monday + hour)
  assert d.is_peak_hour(monday + 4 * hour - minute)
  assert !d.is_peak_hour(monday + 4 * hour)
  assert !d.is_peak_hour(monday + 5 * hour)
  assert d.is_peak_hour(monday + 6 * hour)
  assert d.is_peak_hour(monday + 10 * hour - minute)
  assert !d.is_peak_hour(monday + 10 * hour)
  assert !d.is_peak_hour(monday - 46 * hour)
  assert !d.is_peak_hour(monday - 17 * hour)
  assert d.spend(0.753, monday + 5 * hour) == 0.753
  assert d.spend(0.753, monday + 2 * hour) == 1.506
}

fn account() {
  assert d.status(d.initial(), False, "https://deepseek.test")
    == "Auth:   not configured\nBase:   https://deepseek.test\nModels: deepseek-flash, deepseek-v4-pro"
  assert d.balance(False, []) == "DeepSeek balance — available: NO"
  assert d.balance(True, [d.Balance("USD", "12.34", "0", "12.34")])
    == "DeepSeek balance — available: yes\n  USD: total 12.34 (granted 0 + topped-up 12.34)"
}
