import type { DiscoveredModel } from "./schema.ts";

export type DiscoveryErrorCode =
  | "http"
  | "release"
  | "catalog"
  | "json"
  | "credentials"
  | "model";

export type DiscoveryModelFailure = Readonly<{
  code: "model";
  index: number;
}>;

export type DiscoveryFailure =
  | Readonly<{ code: "http"; status: number }>
  | Readonly<{ code: Exclude<DiscoveryErrorCode, "http" | "model"> }>
  | DiscoveryModelFailure;

export type DiscoveryResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{
      success: false;
      error: Exclude<DiscoveryFailure, DiscoveryModelFailure>;
    }>;

export type DiscoveryCatalogResult =
  | Readonly<{
      success: true;
      data: readonly DiscoveredModel[];
      failures: readonly DiscoveryModelFailure[];
    }>
  | Extract<DiscoveryResult<never>, { success: false }>;
