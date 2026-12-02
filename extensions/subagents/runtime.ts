import type { Worker } from "./worker.ts";

export type WorkerId = number;

type Conversation = Readonly<{ question: string; reply: string }>;
type Settled = Readonly<{ replies: readonly string[] }>;
type Outcome = Settled &
  (
    | Readonly<{
        assignment: string;
        conversations: readonly Conversation[];
        id: WorkerId;
        state: "review";
        transcript: string;
      }>
    | Readonly<{
        assignment: string;
        conversations: readonly Conversation[];
        error: string;
        id: WorkerId;
        state: "failed";
        transcript: string;
      }>
    | Readonly<{
        assignment: string;
        conversations: readonly Conversation[];
        id: WorkerId;
        question: string;
        state: "input";
        transcript: string;
      }>
  );

type Running = Readonly<{
  assignment: string;
  conversations: readonly Conversation[];
  id: WorkerId;
  state: "running";
  transcript: string;
}>;
type Opening = Readonly<{ id: WorkerId; state: "opening" }>;
export type SubagentStatus = Opening | Running | Outcome;

type Slot =
  | Readonly<{ state: "opening"; status: Opening }>
  | Readonly<{
      state: "active";
      status: Running | Outcome;
      worker: Worker;
    }>;

type Reply =
  | Readonly<{
      action: "Started" | "Steered" | "Reply sent";
      data: SubagentStatus;
      success: true;
    }>
  | Readonly<{
      error: "closed-during-start" | "no-worker" | "not-streaming";
      success: false;
    }>;

export const createSubagentRuntime = (
  open: () => Promise<Worker>,
  notify: (outcome: Outcome) => void,
  onActiveChange?: (count: number) => void,
) => {
  const slots = new Map<WorkerId, Slot>();
  const sequence = { id: 0 };
  const status = (): readonly SubagentStatus[] =>
    [...slots.values()].map((slot) => slot.status);
  const publish = () => {
    const count = status().filter(
      (worker) => worker.state === "running",
    ).length;
    onActiveChange?.(count);
  };

  const run = (
    id: WorkerId,
    worker: Worker,
    message: string,
    action: "Started" | "Reply sent",
    nextConversations?: readonly Conversation[],
  ): Reply => {
    const previous = slots.get(id);
    const conversations =
      nextConversations ??
      (previous?.state === "active" ? previous.status.conversations : []);
    const assignment =
      previous?.state === "active" ? previous.status.assignment : message;
    const running: Running = {
      assignment,
      conversations,
      id,
      state: "running",
      transcript: worker.transcript,
    };
    const slot = { state: "active", status: running, worker } as const;
    slots.set(id, slot);
    publish();
    const settle = (outcome: Outcome) => {
      if (slots.get(id) !== slot) return;
      slots.set(id, { state: "active", status: outcome, worker });
      publish();
      notify(outcome);
    };
    worker
      .prompt(message)
      .then(
        ({ error, question, replies }) => {
          if (error !== undefined) {
            settle({
              assignment,
              conversations,
              error,
              id,
              replies,
              state: "failed",
              transcript: worker.transcript,
            });
            return;
          }
          settle(
            question === undefined
              ? {
                  assignment,
                  conversations,
                  id,
                  replies,
                  state: "review",
                  transcript: worker.transcript,
                }
              : {
                  assignment,
                  conversations,
                  id,
                  question,
                  replies,
                  state: "input",
                  transcript: worker.transcript,
                },
          );
        },
        (error: unknown) => {
          settle({
            assignment,
            conversations,
            error: String(error),
            id,
            replies: [],
            state: "failed",
            transcript: worker.transcript,
          });
        },
      )
      .catch((error: unknown) => {
        process.emitWarning(`Subagent notification failed: ${String(error)}`);
      });
    return { action, data: running, success: true };
  };

  const close = (id: WorkerId): boolean => {
    const slot = slots.get(id);
    if (slot === undefined) return false;
    slots.delete(id);
    if (slot.state === "active") slot.worker.close();
    if (slot.status.state === "running") publish();
    return true;
  };

  return {
    close,
    closeAll: () => {
      slots.forEach((_slot, id) => {
        close(id);
      });
    },
    start: async (assignment: string): Promise<Reply> => {
      const id = ++sequence.id;
      const opening: Slot = {
        state: "opening",
        status: { id, state: "opening" },
      };
      slots.set(id, opening);
      const worker = await open().catch((error: unknown) => {
        slots.delete(id);
        throw error;
      });
      if (!slots.has(id)) {
        worker.close();
        return { error: "closed-during-start", success: false };
      }
      return run(id, worker, assignment, "Started");
    },
    status,
    steer: async (id: WorkerId, feedback: string): Promise<Reply> => {
      const slot = slots.get(id);
      if (slot === undefined) return { error: "no-worker", success: false };
      if (slot.state === "opening")
        return { error: "not-streaming", success: false };
      if (slot.status.state === "input") {
        const conversations = [
          ...slot.status.conversations,
          { question: slot.status.question, reply: feedback },
        ];
        return run(id, slot.worker, feedback, "Reply sent", conversations);
      }
      if (slot.status.state !== "running")
        return run(id, slot.worker, feedback, "Reply sent");
      if (!slot.worker.isStreaming())
        return { error: "not-streaming", success: false };
      await slot.worker.steer(feedback);
      return { action: "Steered", data: slot.status, success: true };
    },
  };
};

export type SubagentRuntime = ReturnType<typeof createSubagentRuntime>;
