import codex_account_swap as swap

pub fn main() {
  let personal = swap.Login("synthetic-a", "original")
  let work = swap.Login("synthetic-b", "other")
  let current = swap.Login(personal.id, "rotated")
  let accounts = [#("personal", personal), #("work", work)]
  assert swap.update(swap.Command(False, "work")) == swap.Busy
  let assert swap.ReadForSwap(selection) = swap.update(swap.Command(True, ""))
  let assert swap.Status("personal", names) =
    swap.update(swap.StatusRequested(current, accounts))
  assert swap.completions(names, "") == ["personal", "work"]
  assert swap.completions(names, "w") == ["work"]
  let assert swap.SelectAccount(active, saved) =
    swap.update(swap.SwapRequested(current, accounts))
  assert saved == [#("personal", "rotated"), #("work", "other")]
  assert swap.select(saved, active, selection)
    == swap.Selected(#("work", "other"))
  assert swap.select(saved, active, "personal")
    == swap.Selected(#("personal", "rotated"))
  assert swap.select(saved, active, "unknown") == swap.Unknown("unknown")
  let updated = [#("personal", current), #("work", work)]
  let rotated = swap.Login(work.id, "fresh")
  let assert swap.SelectAccount("work", refreshed) =
    swap.update(swap.SwapRequested(rotated, updated))
  assert refreshed == [#("personal", "rotated"), #("work", "fresh")]
  assert swap.select(refreshed, "work", "personal")
    == swap.Selected(#("personal", "rotated"))
  assert swap.update(swap.SwapRequested(current, []))
    == swap.Invalid(
      "account credentials: codex-account-swap must contain two named OAuth entries",
    )
  let duplicate = [#("personal", personal), #("work", current)]
  assert swap.update(swap.StatusRequested(current, duplicate))
    == swap.Invalid(
      "account credentials: saved logins must identify different accounts",
    )
  let other = swap.Login("synthetic-c", "third")
  assert swap.update(swap.StatusRequested(other, accounts))
    == swap.Invalid(
      "account credentials: active login matches neither saved account",
    )
}
