import {
  hasApi,
  type Credential,
  type Model,
  type Provider,
  type RefreshModelsContext,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { z } from "zod";
import { catalogFailureMessage, catalogModels } from "./catalog.ts";
import type { CatalogFailure } from "../../codex-models/catalog.types.ts";
import {
  discoverCatalog,
  discoveryFailureMessage,
} from "../../codex-models/http.ts";
import type { DiscoveryFailure } from "../../codex-models/http.types.ts";
import { modelMetadata } from "./metadata.ts";
import type {
  CatalogState,
  ProviderErrorCode,
  ProviderFailure,
  ProviderResult,
} from "../../codex-models/provider.types.ts";

const failureLabels: Readonly<Record<ProviderErrorCode, string>> = {
  account: "Codex discovery: account ID missing",
  login: "Codex discovery: ChatGPT login required",
};

const accountSchema = z
  .object({
    access: z.string().min(1),
    accountId: z.string().min(1),
  })
  .readonly();

const discoveryAccount = (
  credential: Credential | undefined,
): ProviderResult<z.infer<typeof accountSchema>> => {
  if (credential?.type !== "oauth")
    return { error: { code: "login" }, success: false };
  const parsed = accountSchema.safeParse(credential);
  if (!parsed.success) return { error: { code: "account" }, success: false };
  return { data: parsed.data, success: true };
};

const providerFailureMessage = (
  failure: ProviderFailure | DiscoveryFailure | CatalogFailure,
): string => {
  switch (failure.code) {
    case "login":
    case "account":
      return failureLabels[failure.code];
    case "duplicate":
    case "metadata":
    case "input":
    case "reasoning":
    case "empty":
      return catalogFailureMessage(failure);
    default:
      return discoveryFailureMessage(failure);
  }
};

const loadCatalog = async (
  request: typeof fetch,
  metadata: readonly Model<"openai-codex-responses">[],
  context: RefreshModelsContext,
) => {
  const account = discoveryAccount(context.credential);
  if (!account.success) return account;
  const result = await discoverCatalog(
    request,
    account.data.access,
    account.data.accountId,
    context.signal,
  );
  if (!result.success) return result;
  const catalog = catalogModels(metadata, result.data);
  return {
    data: {
      failures: [...result.failures, ...catalog.failures],
      models: catalog.models,
    },
    success: true,
  } as const;
};

const restoredCatalog = (context: RefreshModelsContext, providerId: string) =>
  context.stored?.models
    .filter((model) => model.provider === providerId)
    .filter((model) => hasApi(model, "openai-codex-responses"));

export const createCodexProvider = (request: typeof fetch): Provider => {
  const base = builtinProviders().find(({ id }) => id === "openai-codex");
  if (!base) throw new Error("Pi's built-in Codex provider is missing");
  const builtins = base
    .getModels()
    .filter((model) => hasApi(model, "openai-codex-responses"));
  const metadata = modelMetadata(builtins);
  let catalog: CatalogState<Model<"openai-codex-responses">> = {
    models: [],
    status: "initial",
  };
  return {
    ...base,
    getAllModels: () => catalog.models,
    getModels: () => catalog.models,
    name: "OpenAI Codex",
    refreshModels: async (context) => {
      if (!context.allowNetwork || !context.force) {
        if (catalog.status === "discovered") return;
        const restored = restoredCatalog(context, base.id);
        if (restored === undefined) return;
        await context.publish({
          update: () => {
            catalog = { models: restored, status: "restored" };
          },
        });
        return;
      }
      const result = await loadCatalog(request, metadata, context);
      if (!result.success)
        throw new Error(providerFailureMessage(result.error));
      const { models: discovered, failures } = result.data;
      context.signal.throwIfAborted();
      if (discovered.length > 0) {
        await context.publish({
          persist: { checkedAt: Date.now(), models: discovered },
          update: () => {
            catalog = { models: discovered, status: "discovered" };
          },
        });
      }
      if (failures.length > 0)
        throw new Error(failures.map(providerFailureMessage).join("\n"));
    },
  };
};
