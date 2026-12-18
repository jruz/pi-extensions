import { List$Empty, List$NonEmpty } from "../build/dev/javascript/prelude.mjs";

export const toList = <T>(items: readonly T[]) => {
  const state = { list: List$Empty<T>() };
  items.toReversed().forEach((item) => {
    state.list = List$NonEmpty(item, state.list);
  });
  return state.list;
};
