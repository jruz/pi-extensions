import {
  hasApi,
  type Model,
  type Provider,
  type RefreshModelsContext,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { z } from "zod";
import * as core from "../../../gleam/build/dev/javascript/activity/codex_models.mjs";
import { catalogModels } from "./catalog.ts";
import {
  discoverCatalog,
  discoveryFailureMessage,
} from "../../codex-models/http.ts";

const accountSchema = z
  .object({
    access: z.string().min(1),
    accountId: z.string().min(1),
  })
  .readonly();

const discover = async (
  request: typeof fetch,
  { credential, signal }: RefreshModelsContext,
) => {
  if (credential?.type !== "oauth") throw new Error(core.login);
  const parsed = accountSchema.safeParse(credential);
  if (!parsed.success) throw new Error(core.account);
  const result = await discoverCatalog(
    request,
    parsed.data.access,
    parsed.data.accountId,
    signal,
  );
  if (!result.success) throw new Error(discoveryFailureMessage(result.error));
  return result;
};

export const createCodexProvider = (request: typeof fetch): Provider => {
  const base = builtinProviders().find(({ id }) => id === "openai-codex");
  if (!base) throw new Error("Pi's built-in Codex provider is missing");
  const builtins = base
    .getModels()
    .filter((model) => hasApi(model, "openai-codex-responses"));
  let models: readonly Model<"openai-codex-responses">[] = [];
  let live = false;
  return {
    ...base,
    getAllModels: () => models,
    getModels: () => models,
    name: "OpenAI Codex",
    refreshModels: async (context) => {
      const { stored, allowNetwork, force } = context;
      const action = core.refresh(
        live,
        allowNetwork,
        force === true,
        stored !== undefined,
      );
      if (core.Action$isKeep(action)) return;
      if (core.Action$isRestore(action) && stored !== undefined) {
        const restored = stored.models
          .filter((model) => model.provider === base.id)
          .filter((model) => hasApi(model, "openai-codex-responses"));
        await context.publish({
          update: () => {
            models = restored;
          },
        });
        return;
      }
      const result = await discover(request, context);
      const catalog = catalogModels(builtins, result.data);
      context.signal.throwIfAborted();
      const next = catalog.models;
      if (next !== undefined) {
        await context.publish({
          persist: { checkedAt: Date.now(), models: next },
          update: () => {
            models = next;
            live = true;
          },
        });
      }
      const errors = [
        ...result.failures.map(discoveryFailureMessage),
        ...catalog.failures,
      ];
      if (errors.length > 0) throw new Error(errors.join("\n"));
    },
  };
};
