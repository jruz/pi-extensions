import type { ActivityUpdate } from "../shared/activity.ts";
import type { ActivityStatus, RegistryState } from "./model.types.ts";

const initialState = (): RegistryState => ({
  outcome: { state: "idle" },
  snapshots: [],
});

const updateState = (
  state: RegistryState,
  update: ActivityUpdate,
): RegistryState => {
  const snapshots = state.snapshots.filter(
    (snapshot) => snapshot.source !== update.source,
  );
  if (update.type === "remove") return { ...state, snapshots };
  return {
    outcome: update.outcome === undefined ? state.outcome : update.outcome,
    snapshots: [
      ...snapshots,
      { activities: update.activities, source: update.source },
    ],
  };
};

const selectStatus = (state: RegistryState): ActivityStatus => {
  const activities = state.snapshots.flatMap((snapshot) => snapshot.activities);
  const blocked = activities.findLast(
    (activity) => activity.state === "blocked",
  );
  if (blocked !== undefined) {
    const { id: _id, ...status } = blocked;
    return status;
  }
  if (activities.some((activity) => activity.state === "working")) {
    return { state: "working" };
  }
  return state.outcome;
};

export const createActivityRegistry = () => {
  const state = { current: initialState() };
  return {
    reset: (): void => {
      state.current = initialState();
    },
    send: (update: ActivityUpdate): void => {
      state.current = updateState(state.current, update);
    },
    status: (): ActivityStatus => selectStatus(state.current),
  };
};
