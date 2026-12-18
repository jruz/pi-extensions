import * as core from "../../gleam/build/dev/javascript/activity/registry.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type {
  Activity,
  ActivityUpdate,
} from "../../extensions/shared/activity.ts";
import type { ActivityStatus } from "../../extensions/activity-status/model.types.ts";

const initialState = () => core.init<ActivityStatus>({ state: "idle" });

const encode = ({
  id: _id,
  ...status
}: Activity): core.Status$<ActivityStatus> =>
  status.state === "blocked"
    ? core.Status$Blocked(status)
    : core.Status$Working(status);

const updateState = (
  state: core.Registry$<ActivityStatus>,
  update: ActivityUpdate,
) => {
  if (update.type === "remove") return core.remove(state, update.source);
  const settled =
    update.outcome === undefined ? state : core.settle(state, update.outcome);
  const statuses = update.activities.map(encode);
  const activities = toList(statuses);
  return core.replace(settled, update.source, activities);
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
    status: (): ActivityStatus => core.status(state.current),
  };
};
