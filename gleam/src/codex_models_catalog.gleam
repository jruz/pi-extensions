pub type Entry {
  Entry(
    id: String,
    name: String,
    window: Int,
    listed: Bool,
    api: Bool,
    inputs: List(String),
    efforts: List(String),
  )
}

pub type Input {
  Text
  Image
}

pub type Pricing {
  Builtin
  Tiered(#(Float, Float, Float, Float), Int, #(Float, Float, Float, Float))
}

pub type Template(a) {
  Template(base: a, pricing: Pricing, limit: Int)
}

pub type Model(a) {
  Model(
    template: Template(a),
    id: String,
    name: String,
    window: Int,
    inputs: List(Input),
    levels: List(String),
  )
}

fn find(metadata: List(#(String, a, Int)), id: String) {
  case metadata {
    [] -> Error(Nil)
    [#(key, base, limit), ..] if key == id -> Ok(Template(base, Builtin, limit))
    [_, ..rest] -> find(rest, id)
  }
}

fn supplement(metadata, id) {
  let source = case id {
    "gpt-6.2-sol" | "gpt-6.1-terra" -> find(metadata, "gpt-6.1-sol")
    "gpt-6.2-astra" | "gpt-6.3-astra" -> find(metadata, "gpt-6-astra")
    _ -> Error(Nil)
  }
  case source {
    Error(Nil) -> Error(Nil)
    Ok(base) -> {
      let pricing = case id {
        "gpt-6.2-sol" -> Builtin
        "gpt-6.1-terra" ->
          Tiered(#(1.0, 5.0, 0.05, 1.25), 272_000, #(2.0, 7.5, 0.1, 2.5))
        _ -> Tiered(#(8.0, 40.0, 0.4, 10.0), 272_000, #(16.0, 60.0, 0.8, 20.0))
      }
      let limit = case id {
        "gpt-6.3-astra" -> 128_000
        _ -> base.limit
      }
      Ok(Template(base.base, pricing, limit))
    }
  }
}

fn template(metadata, id) {
  case find(metadata, id) {
    Ok(_) as match -> match
    Error(Nil) -> supplement(metadata, id)
  }
}

fn inputs(values) {
  case values {
    [] -> []
    ["text", ..rest] -> [Text, ..inputs(rest)]
    ["image", ..rest] -> [Image, ..inputs(rest)]
    [_, ..rest] -> inputs(rest)
  }
}

fn levels(values) {
  case values {
    [] -> []
    [level, ..rest]
      if level == "low"
      || level == "medium"
      || level == "high"
      || level == "xhigh"
      || level == "max"
    -> [level, ..levels(rest)]
    [_, ..rest] -> levels(rest)
  }
}

fn model(metadata, entry: Entry) {
  let id = entry.id
  case template(metadata, id), inputs(entry.inputs), levels(entry.efforts) {
    Error(Nil), _, _ -> Error("Codex discovery metadata missing: " <> id)
    _, [], _ -> Error("Codex discovery input unsupported: " <> id)
    _, _, [] if entry.efforts != [] ->
      Error("Codex discovery reasoning unsupported: " <> id)
    Ok(base), modes, supported ->
      Ok(Model(base, id, entry.name, entry.window, modes, supported))
  }
}

fn contains(ids, id) {
  case ids {
    [] -> False
    [first, ..] if first == id -> True
    [_, ..rest] -> contains(rest, id)
  }
}

fn visible(entries: List(Entry), seen, conflicts) {
  case entries {
    [] -> #([], conflicts)
    [entry, ..rest] if !entry.listed || !entry.api ->
      visible(rest, seen, conflicts)
    [entry, ..rest] -> {
      let repeated = contains(seen, entry.id) && !contains(conflicts, entry.id)
      let duplicates = case repeated {
        True -> [entry.id, ..conflicts]
        False -> conflicts
      }
      let #(tail, all) = visible(rest, [entry.id, ..seen], duplicates)
      #([entry, ..tail], all)
    }
  }
}

fn collect(metadata, entries: List(Entry), conflicts) {
  case entries {
    [] -> #([], [])
    [entry, ..rest] -> {
      let #(models, errors) = collect(metadata, rest, conflicts)
      case contains(conflicts, entry.id) {
        True -> #(models, errors)
        False ->
          case model(metadata, entry) {
            Ok(item) -> #([item, ..models], errors)
            Error(message) -> #(models, [message, ..errors])
          }
      }
    }
  }
}

fn report(conflicts, errors) {
  case conflicts {
    [] -> errors
    [id, ..rest] ->
      report(rest, ["Codex discovery duplicate model: " <> id, ..errors])
  }
}

pub type Publication(a) {
  Unchanged
  Publish(List(Model(a)))
}

pub fn discover(
  metadata: List(#(String, a, Int)),
  entries: List(Entry),
) -> #(Publication(a), List(String)) {
  case visible(entries, [], []) {
    #([], _) -> #(Unchanged, ["Codex discovery: no visible models"])
    #(items, conflicts) -> {
      let #(models, errors) = collect(metadata, items, conflicts)
      let publication = case models {
        [] -> Unchanged
        _ -> Publish(models)
      }
      #(publication, report(conflicts, errors))
    }
  }
}
