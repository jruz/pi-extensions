import type {
  DiscoveryCatalogResult,
  DiscoveryErrorCode,
  DiscoveryFailure,
  DiscoveryModelFailure,
  DiscoveryResult,
} from "./http.types.ts";
import { retryHttp } from "./retry.ts";
import {
  catalogSchema,
  discoveryCredentialsSchema,
  modelSchema,
  releaseSchema,
} from "./schema.ts";

const discoveryFailureLabels: Readonly<Record<DiscoveryErrorCode, string>> = {
  catalog: "Codex discovery: invalid model metadata",
  credentials: "Codex discovery: invalid credentials",
  http: "Codex discovery HTTP",
  json: "Codex discovery: invalid JSON",
  model: "Codex discovery: invalid model at index",
  release: "Codex discovery: invalid release metadata",
};

export const discoveryFailureMessage = (error: DiscoveryFailure): string => {
  const label = discoveryFailureLabels[error.code];
  switch (error.code) {
    case "http":
      return `${label}: ${error.status}`;
    case "model":
      return `${label} ${error.index}`;
    default:
      return label;
  }
};
const readJson = async (
  response: Response,
): Promise<DiscoveryResult<unknown>> => {
  if (!response.ok) {
    await response.body?.cancel();
    return {
      error: { code: "http", status: response.status },
      success: false,
    };
  }
  try {
    return { data: await response.json(), success: true };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { error: { code: "json" }, success: false };
  }
};

const isTransientStatus = (status: number): boolean =>
  status === 408 || status === 429 || (status >= 500 && status <= 599);

const requestJson = async (
  request: typeof fetch,
  url: string,
  headers: Headers,
  signal: AbortSignal,
): Promise<DiscoveryResult<unknown>> => {
  const outcome = await retryHttp(
    async (attemptSignal) => {
      const response = await request(url, {
        headers,
        redirect: "error",
        signal: attemptSignal,
      });
      const result = await readJson(response);
      return { response, result };
    },
    ({ response }) =>
      isTransientStatus(response.status)
        ? response.headers.get("Retry-After")
        : false,
    signal,
  );
  return outcome.result;
};

export const discoverCatalog = async (
  request: typeof fetch,
  access: string,
  accountId: string,
  signal: AbortSignal,
): Promise<DiscoveryCatalogResult> => {
  const credentials = discoveryCredentialsSchema.safeParse({
    access,
    accountId,
  });
  if (!credentials.success)
    return { error: { code: "credentials" }, success: false };
  const release = await requestJson(
    request,
    "https://api.github.com/repos/openai/codex/releases/latest",
    new Headers({ Accept: "application/vnd.github+json" }),
    signal,
  );
  if (!release.success) return release;
  const parsedRelease = releaseSchema.safeParse(release.data);
  if (!parsedRelease.success)
    return {
      error: { code: "release" },
      success: false,
    } as const;
  const version = parsedRelease.data.tag_name.slice("rust-v".length);
  const catalog = await requestJson(
    request,
    `https://chatgpt.com/backend-api/codex/models?client_version=${version}`,
    new Headers({
      Authorization: `Bearer ${credentials.data.access}`,
      "ChatGPT-Account-Id": credentials.data.accountId,
      "User-Agent": `codex_cli_rs/${version}`,
      originator: "codex_cli_rs",
    }),
    signal,
  );
  if (!catalog.success) return catalog;
  const parsedCatalog = catalogSchema.safeParse(catalog.data);
  if (!parsedCatalog.success)
    return {
      error: { code: "catalog" },
      success: false,
    } as const;
  const entries = parsedCatalog.data.models.map((entry, index) => {
    const parsed = modelSchema.safeParse(entry);
    if (parsed.success) return { data: parsed.data, success: true } as const;
    const error: DiscoveryModelFailure = { code: "model", index };
    return { error, success: false } as const;
  });
  return {
    data: entries.flatMap((entry) => (entry.success ? [entry.data] : [])),
    failures: entries.flatMap((entry) => (entry.success ? [] : [entry.error])),
    success: true,
  };
};
