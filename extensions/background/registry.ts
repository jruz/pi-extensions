import type { Registry, RegistryEvent } from "./registry.types.ts";

const historyLimit = 32;

export const initialRegistry = (): Registry => ({
  closed: false,
  completed: new Map(),
  pendingReports: new Set(),
});

const trimHistory = (
  model: Registry,
  attached: ReadonlySet<string>,
): Registry => {
  const excess = model.completed.size - historyLimit;
  if (excess <= 0) return model;
  const retained = [...model.completed].filter(
    ([id], index) =>
      index >= excess || model.pendingReports.has(id) || attached.has(id),
  );
  return { ...model, completed: new Map(retained) };
};

export const updateRegistry = (
  model: Registry,
  event: RegistryEvent,
  attached: ReadonlySet<string>,
): Registry => {
  const { completed, pendingReports } = model;
  switch (event.type) {
    case "closing":
      return { ...model, closed: true };
    case "closed":
      return { ...model, completed: new Map(), pendingReports: new Set() };
    case "published":
      return trimHistory(
        {
          ...model,
          completed: new Map([
            ...completed,
            [event.snapshot.id, event.snapshot],
          ]),
        },
        attached,
      );
    case "removed":
      return trimHistory(model, attached);
    case "retained":
      return {
        ...model,
        pendingReports: new Set([...pendingReports, event.id]),
      };
    case "reported":
      return trimHistory(
        {
          ...model,
          pendingReports: new Set(
            [...pendingReports].filter((id) => !event.ids.includes(id)),
          ),
        },
        attached,
      );
    case "stopped":
      return {
        ...model,
        completed: new Map([...completed].filter(([id]) => id !== event.id)),
        pendingReports: new Set(
          [...pendingReports].filter((id) => id !== event.id),
        ),
      };
  }
};
