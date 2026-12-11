export type ProviderErrorCode = "login" | "account";
export type ProviderFailure = Readonly<{ code: ProviderErrorCode }>;

export type CatalogState<T> =
  | Readonly<{ status: "initial"; models: readonly [] }>
  | Readonly<{ status: "restored" | "discovered"; models: readonly T[] }>;

export type ProviderResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: ProviderFailure }>;
