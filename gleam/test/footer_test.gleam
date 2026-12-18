import footer_process as process
import footer_usage as usage

pub fn main() {
  let active =
    process.empty()
    |> process.update(process.Start("root", "codemode", []))
    |> process.update(process.Start("child", "bash", ["root"]))
    |> process.update(process.Start("grandchild", "read", ["child"]))
    |> process.update(process.Start("other", "bash", []))
    |> process.update(process.Start("outside", "read", ["other"]))
  let assert 2 = process.nested(active)
  let assert 5 = process.count(active)
  let remaining =
    active
    |> process.update(process.End("root"))
    |> process.update(process.End("child"))
  let assert 1 = process.nested(remaining)
  let ended = process.update(remaining, process.End("grandchild"))
  let assert 0 = process.nested(ended)
  let minutes = fn(pair: #(Float, Int), duration) { pair.0 == duration }
  let weekly = #(10_080.0, 60)
  let short = #(300.0, 20)
  let missing = #(0.0, 0)
  let assert True =
    usage.limits([weekly, short], minutes, missing) == #(short, weekly)
  let assert True =
    usage.limits([short, #(300.0, 99)], minutes, missing) == #(short, missing)
}
