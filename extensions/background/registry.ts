import * as core from "../../gleam/build/dev/javascript/activity/background_registry.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type { CompletedJob } from "./jobs.types.ts";
import type { Registry, RegistryEvent } from "./registry.types.ts";
import { jobLimit } from "./start-request.ts";

const registry = (value: core.Registry$<symbol, CompletedJob>): Registry => ({
  closed: core.Registry$Registry$closed(value),
  completed: new Map(core.Registry$Registry$completed(value)),
  pendingReports: new Set(core.Registry$Registry$pending(value)),
  reservations: new Set(core.Registry$Registry$reservations(value)),
});

export const initialRegistry = (): Registry => {
  const initial = core.initial();
  return registry(initial);
};

export const atCapacity = (model: Registry, running: number) =>
  core.at_capacity(model.reservations.size, running, jobLimit);

const eventValue = (
  event: RegistryEvent,
): core.Event$<symbol, CompletedJob> => {
  switch (event.type) {
    case "closing":
      return core.Event$Closing();
    case "closed":
      return core.Event$Closed();
    case "reserved":
      return core.Event$Reserved(event.token);
    case "released":
      return core.Event$Released(event.token);
    case "published":
      return core.Event$Published(event.snapshot.id, event.snapshot);
    case "removed":
      return core.Event$Removed();
    case "retained":
      return core.Event$Retained(event.id);
    case "reported": {
      const ids = toList(event.ids);
      return core.Event$Reported(ids);
    }
    case "stopped":
      return core.Event$Stopped(event.id);
  }
};

export const updateRegistry = (
  model: Registry,
  event: RegistryEvent,
  attached: ReadonlySet<string>,
): Registry => {
  const completed = toList([...model.completed]);
  const pending = toList([...model.pendingReports]);
  const reservations = toList([...model.reservations]);
  const current = core.Registry$Registry(
    model.closed,
    completed,
    pending,
    reservations,
  );
  const message = eventValue(event);
  const ids = toList([...attached]);
  const next = core.update(current, message, ids);
  return registry(next);
};
