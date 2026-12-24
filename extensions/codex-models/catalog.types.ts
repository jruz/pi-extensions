export type CatalogModel = Readonly<{
  contextWindow: number;
  id: string;
  name: string;
}>;

export type CatalogErrorCode =
  | "metadata"
  | "input"
  | "reasoning"
  | "empty"
  | "duplicate";

export type CatalogFailure =
  | Readonly<{ code: Exclude<CatalogErrorCode, "empty">; slug: string }>
  | Readonly<{ code: "empty" }>;

export type CatalogResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: CatalogFailure }>;
