import type { CatalogFailure } from "./catalog.types.ts";
import type { DiscoveryModelFailure } from "./http.types.ts";

export type RefreshPolicy = Readonly<{
  allowNetwork: boolean;
  force?: boolean;
}>;

export type CatalogPublication<T> = Readonly<{
  status: "restored" | "discovered";
  models: readonly T[];
}>;

export type CatalogUpdate<T> = Readonly<{
  publication?: CatalogPublication<T>;
  failures: readonly (CatalogFailure | DiscoveryModelFailure)[];
}>;

export type ProviderErrorCode = "login" | "account";
export type ProviderFailure = Readonly<{ code: ProviderErrorCode }>;

export type CatalogState<T> =
  | Readonly<{ status: "initial"; models: readonly [] }>
  | CatalogPublication<T>;

export type ProviderResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: ProviderFailure }>;
