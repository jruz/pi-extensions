export const lifecycleWarning = (snapshot: object) =>
  "lifecycleError" in snapshot
    ? `\nLifecycle unavailable: ${String(snapshot.lifecycleError)}`
    : "";
