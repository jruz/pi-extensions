import codex_models as c
import codex_models_catalog as catalog

pub fn main() {
  assert c.update(c.Idle, c.RefreshRequested(1, False))
    == #(c.Idle, [c.Report("Codex discovery: ChatGPT login required")])
  let assert #(first, [c.Refresh]) =
    c.update(c.Idle, c.RefreshRequested(2, True))
  let assert #(second, [c.Abort(2), c.Refresh]) =
    c.update(first, c.RefreshRequested(3, True))
  assert c.update(second, c.SessionShutdown) == #(c.Idle, [c.Abort(3)])
  assert c.refresh(False, True, False, False) == c.Keep
  assert c.refresh(False, False, True, True) == c.Restore
  assert c.refresh(True, True, False, True) == c.Keep
  assert c.refresh(True, True, True, True) == c.Discover
  let metadata = [#("gpt-6-astra", "transport", 64_000)]
  let entry =
    catalog.Entry(
      "gpt-6.3-astra",
      "Example",
      100_000,
      True,
      True,
      ["audio", "image", "text"],
      ["minimal", "high"],
    )
  let hidden = catalog.Entry(..entry, listed: False)
  let disabled = catalog.Entry(..entry, api: False)
  let duplicate = catalog.Entry(..entry, id: "duplicate")
  let unknown = catalog.Entry(..entry, id: "unknown")
  let assert #(catalog.Publish([model]), errors) =
    catalog.discover(metadata, [
      duplicate,
      unknown,
      entry,
      hidden,
      duplicate,
      disabled,
    ])
  assert errors
    == [
      "Codex discovery duplicate model: duplicate",
      "Codex discovery metadata missing: unknown",
    ]
  assert model.template.base == "transport"
  assert model.template.limit == 128_000
  assert model.levels == ["high"]
  assert model.inputs == [catalog.Image, catalog.Text]
  assert catalog.discover(metadata, [hidden, disabled])
    == #(catalog.Unchanged, ["Codex discovery: no visible models"])
  let unsupported = catalog.Entry(..entry, efforts: ["off"])
  let audio = catalog.Entry(..entry, id: "gpt-6-astra", inputs: ["audio"])
  assert catalog.discover(metadata, [unsupported, audio])
    == #(catalog.Unchanged, [
      "Codex discovery reasoning unsupported: gpt-6.3-astra",
      "Codex discovery input unsupported: gpt-6-astra",
    ])
  let builtin = [#(entry.id, "builtin", 42_000), ..metadata]
  let assert #(catalog.Publish([plain]), []) =
    catalog.discover(builtin, [catalog.Entry(..entry, efforts: [])])
  assert plain.levels == []
  assert plain.template == catalog.Template("builtin", catalog.Builtin, 42_000)
}
