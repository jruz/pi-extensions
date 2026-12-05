import type { ContextBudget } from "../shared/context-budget.ts";
import type { OpenError, OpenResult, Worker } from "./worker.ts";
import type { SubagentRole } from "./config.ts";

export type WorkerId = number;

type Conversation = Readonly<{ question: string; reply: string }>;
type Settled = Readonly<{
  replies: readonly string[];
  role: SubagentRole;
  context?: ContextBudget;
}>;
type Outcome = Settled &
  (
    | Readonly<{
        assignment: string;
        conversations: readonly Conversation[];
        id: WorkerId;
        state: "review" | "context-stop";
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
  context?: ContextBudget;
  role: SubagentRole;
  transcript: string;
}>;
type Opening = Readonly<{ id: WorkerId; role: SubagentRole; state: "opening" }>;
export type SubagentStatus = Opening | Running | Outcome;

type Slot =
  | Readonly<{ state: "opening"; status: Opening }>
  | Readonly<{
      state: "active";
      status: Running | Outcome;
      worker: Worker;
    }>;

export type RuntimeError =
  | Readonly<{
      code:
        | "closed-during-start"
        | "context-stopped"
        | "no-worker"
        | "not-streaming";
    }>
  | OpenError;

type Reply =
  | Readonly<{
      action: "Started" | "Steered" | "Reply sent";
      data: SubagentStatus;
      success: true;
    }>
  | Readonly<{
      error: RuntimeError;
      success: false;
    }>;

export const createSubagentRuntime = (
  open: (role: SubagentRole) => Promise<OpenResult>,
  notify: (outcome: Outcome) => void,
  onActiveChange?: (count: number) => void,
) => {
  const slots = new Map<WorkerId, Slot>();
  const sequence = { id: 0 };
  const status = (): readonly SubagentStatus[] =>
    [...slots.values()].map((slot) => {
      if (slot.state !== "active" || slot.status.state !== "running")
        return slot.status;
      const context = slot.worker.context?.();
      return context === undefined ? slot.status : { ...slot.status, context };
    });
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
    if (previous === undefined) throw new Error("Subagent slot missing");
    const role = previous.status.role;
    const running: Running = {
      assignment,
      conversations,
      id,
      role,
      state: "running",
      transcript: worker.transcript,
    };
    const slot = { state: "active", status: running, worker } as const;
    slots.set(id, slot);
    publish();
    const settle = (outcome: Outcome) => {
      if (slots.get(id) !== slot) return;
      const context = outcome.context ?? worker.context?.();
      const report = context === undefined ? outcome : { ...outcome, context };
      slots.set(id, { state: "active", status: report, worker });
      publish();
      notify(report);
    };
    worker
      .prompt(message)
      .then(
        ({ contextStop, error, question, replies }) => {
          if (contextStop !== undefined) {
            settle({
              assignment,
              context: contextStop,
              conversations,
              id,
              replies,
              role,
              state: "context-stop",
              transcript: worker.transcript,
            });
            return;
          }
          if (error !== undefined) {
            settle({
              assignment,
              conversations,
              error,
              id,
              replies,
              role,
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
                  role,
                  state: "review",
                  transcript: worker.transcript,
                }
              : {
                  assignment,
                  conversations,
                  id,
                  question,
                  replies,
                  role,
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
            role,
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
    start: async (assignment: string, role: SubagentRole): Promise<Reply> => {
      const id = ++sequence.id;
      const opening: Slot = {
        state: "opening",
        status: { id, role, state: "opening" },
      };
      slots.set(id, opening);
      const opened = await open(role).catch((error: unknown) => {
        slots.delete(id);
        throw error;
      });
      if (!opened.success) {
        slots.delete(id);
        return opened;
      }
      if (!slots.has(id)) {
        opened.data.close();
        return { error: { code: "closed-during-start" }, success: false };
      }
      return run(id, opened.data, assignment, "Started");
    },
    status,
    steer: async (id: WorkerId, feedback: string): Promise<Reply> => {
      const slot = slots.get(id);
      if (slot === undefined)
        return { error: { code: "no-worker" }, success: false };
      if (slot.state === "opening")
        return { error: { code: "not-streaming" }, success: false };
      if (slot.status.state === "context-stop")
        return { error: { code: "context-stopped" }, success: false };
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
        return { error: { code: "not-streaming" }, success: false };
      if ((await slot.worker.steer(feedback)) === false)
        return { error: { code: "context-stopped" }, success: false };
      return { action: "Steered", data: slot.status, success: true };
    },
  };
};

export type SubagentRuntime = ReturnType<typeof createSubagentRuntime>;
