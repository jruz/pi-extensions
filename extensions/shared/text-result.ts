export const result = (text: string, isError = false, details?: unknown) => ({
  content: [{ text, type: "text" as const }],
  details,
  isError,
});
