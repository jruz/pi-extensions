import type { Model } from "@earendil-works/pi-ai";

const astraSupplements = (
  astra: Model<"openai-codex-responses"> | undefined,
): readonly Model<"openai-codex-responses">[] => {
  if (astra === undefined) return [];
  const cost = {
    cacheRead: 0.4,
    cacheWrite: 10,
    input: 8,
    output: 40,
    tiers: [
      {
        cacheRead: 0.8,
        cacheWrite: 20,
        input: 16,
        inputTokensAbove: 272000,
        output: 60,
      },
    ],
  };
  return [
    { ...astra, cost, id: "gpt-6.2-astra", name: "GPT-6.2 Astra" },
    {
      ...astra,
      cost,
      id: "gpt-6.3-astra",
      maxTokens: 128000,
      name: "GPT-6.3 Astra",
    },
  ];
};

const solSupplements = (
  sol: Model<"openai-codex-responses"> | undefined,
): readonly Model<"openai-codex-responses">[] => {
  if (sol === undefined) return [];
  return [
    {
      ...sol,
      cost: {
        cacheRead: 0.05,
        cacheWrite: 1.25,
        input: 1,
        output: 5,
        tiers: [
          {
            cacheRead: 0.1,
            cacheWrite: 2.5,
            input: 2,
            inputTokensAbove: 272000,
            output: 7.5,
          },
        ],
      },
      id: "gpt-6.1-terra",
      name: "GPT-6.1 Terra",
    },
    { ...sol, id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
  ];
};

export const modelMetadata = (
  builtins: readonly Model<"openai-codex-responses">[],
): readonly Model<"openai-codex-responses">[] => {
  const astra = builtins.find(({ id }) => id === "gpt-6-astra");
  const sol = builtins.find(({ id }) => id === "gpt-6.1-sol");
  const supplements = [...solSupplements(sol), ...astraSupplements(astra)];
  return [
    ...builtins,
    ...supplements.filter(
      ({ id }) => !builtins.some((model) => model.id === id),
    ),
  ];
};
