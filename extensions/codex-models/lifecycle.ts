import type {
  CatalogPublication,
  CatalogState,
  CatalogUpdate,
  RefreshPolicy,
} from "./provider.types.ts";

export const refreshUpdate = <T>(
  catalog: CatalogState<T>,
  policy: RefreshPolicy,
  restore: () => readonly T[] | undefined,
): "discover" | "keep" | CatalogPublication<T> => {
  if (policy.allowNetwork && policy.force) return "discover";
  if (catalog.status === "discovered") return "keep";
  const stored = restore();
  if (stored === undefined) return "keep";
  return { models: stored, status: "restored" };
};

export const discoveryUpdate = <T>(
  models: readonly T[],
  failures: CatalogUpdate<T>["failures"],
): CatalogUpdate<T> => {
  if (models.length === 0) return { failures };
  return { failures, publication: { models, status: "discovered" } };
};
