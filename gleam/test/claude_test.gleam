import claude

pub fn main() {
  let api = "anthropic-messages"
  let oauth = "sk-ant-oat-synthetic"
  assert claude.cache_retention("") == "long"
  assert claude.cache_retention("short") == "long"
  assert claude.cache_retention("none") == "none"
  assert claude.update(claude.RequestStarted(api, oauth)) == claude.Stream(True)
  assert claude.update(claude.RequestStarted(api, "sk-ant-api-synthetic"))
    == claude.Stream(False)
  assert claude.update(claude.RequestStarted("other", ""))
    == claude.UnsupportedApi

  let user = claude.Message("user", ["abc", "ignored"])
  let messages = [claude.Message("assistant", ["ignored"]), user]
  let header =
    "x-anthropic-billing-header: cc_version=2.1.280.d7b; cc_entrypoint=sdk-cli; cch=ba781;"
  assert claude.update(claude.PayloadReceived(messages, ["context"]))
    == claude.Prepend(header)
  assert claude.update(claude.PayloadReceived(messages, ["context", header]))
    == claude.Preserve
  assert claude.update(
      claude.PayloadReceived([claude.Message("user", []), user], []),
    )
    == claude.Preserve
  assert claude.update(
      claude.PayloadReceived([claude.Message("user", [""]), user], []),
    )
    == claude.Preserve
  assert claude.update(claude.PayloadReceived([], [])) == claude.Preserve
  let long = claude.Message("user", ["abcdefghijklmnopqrstu"])
  assert claude.update(claude.PayloadReceived([long], []))
    == claude.Prepend(
      "x-anthropic-billing-header: cc_version=2.1.280.c6d; cc_entrypoint=sdk-cli; cch=25f62;",
    )

  assert claude.update(claude.UsageReceived(20.5)) == claude.Remaining(79.5)
  assert claude.update(claude.UsageReceived(101.0)) == claude.Remaining(0.0)
}
