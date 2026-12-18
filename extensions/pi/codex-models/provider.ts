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
import {
  discoveryUpdate,
  refreshUpdate,
} from "../../codex-models/lifecycle.ts";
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
    data: discoveryUpdate(catalog.models, [
      ...result.failures,
      ...catalog.failures,
    ]),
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
      const action = refreshUpdate(catalog, context, () =>
        restoredCatalog(context, base.id),
      );
      if (action === "keep") return;
      if (action !== "discover") {
        await context.publish({
          update: () => {
            catalog = action;
          },
        });
        return;
      }
      const result = await loadCatalog(request, metadata, context);
      if (!result.success)
        throw new Error(providerFailureMessage(result.error));
      context.signal.throwIfAborted();
      const { publication, failures } = result.data;
      if (publication) {
        await context.publish({
          persist: { checkedAt: Date.now(), models: publication.models },
          update: () => {
            catalog = publication;
          },
        });
      }
      if (failures.length > 0)
        throw new Error(failures.map(providerFailureMessage).join("\n"));
    },
  };
};
