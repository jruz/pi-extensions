import { randomUUID } from "node:crypto";
import * as core from "../../gleam/build/dev/javascript/activity/messenger.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type {
  RuntimeOptions,
  ContextTexts,
  SendOutcome,
} from "./runtime.types.ts";
export type {
  RuntimeOptions,
  ContextTexts,
  SendOutcome,
} from "./runtime.types.ts";
import {
  messageIdSchema,
  messageSchema,
  toMessage,
  type AgentRecord,
  type MessageId,
  type MessagePriority,
  type MessageRecord,
} from "./protocol.ts";

const output = (effect: core.Effect$): string => {
  if (core.Effect$isOutput(effect)) return core.Effect$Output$text(effect);
  throw new Error("messenger: expected output");
};

export const createRuntime = (options: RuntimeOptions) => {
  const { transport, agent } = options;
  const state = { model: core.init(agent.id, agent.instanceId) };
  const paginate = (content: string) => {
    const parts = options.checkpointPages(content);
    return toList(parts);
  };
  const dispatch = (event: core.Event$) => {
    const [model, effect] = core.update(state.model, event, paginate);
    state.model = model;
    if (core.Effect$isReject(effect))
      throw new Error(core.Effect$Reject$reason(effect));
    return effect;
  };
  const identity = (): AgentRecord => ({
    ...agent,
    status: options.isIdle() ? "idle" : "busy",
  });
  const receive = (instance: string, input: MessageRecord): void => {
    const record = messageSchema.parse(input);
    const message = toMessage(record);
    const receiveEvent = core.Event$Receive(instance, message);
    dispatch(receiveEvent);
  };
  const inject = async (event: core.Event$): Promise<void> => {
    const effect = dispatch(event);
    if (!core.Effect$isInject(effect)) return;
    const text = core.Effect$Inject$text(effect);
    const urgent = core.Effect$Inject$urgent(effect);
    try {
      await options.deliver(text, urgent ? "steer" : "followUp");
    } catch (error) {
      const introduced = core.Effect$Inject$introduced(effect);
      const failed = core.Event$Failed(text, introduced);
      dispatch(failed);
      throw error;
    }
  };
  return {
    history: (limit: number, offset: number): string => {
      const historyEvent = core.Event$History(limit, offset);
      const effect = dispatch(historyEvent);
      return output(effect);
    },
    identity,
    peers: async (): Promise<readonly AgentRecord[]> => {
      const discoverEvent = core.Event$Discover();
      dispatch(discoverEvent);
      const agents = await transport.peers();
      const records = toList(agents);
      const others = core.other_agents(agent.id, records, (peer) => peer.id);
      return [...others];
    },
    poll: async (): Promise<void> => {
      const pollUrgentEvent = core.Event$PollUrgent();
      await inject(pollUrgentEvent);
      if (core.stopped(state.model)) return;
      const idle = options.isIdle();
      const pollNormalEvent = core.Event$PollNormal(idle);
      await inject(pollNormalEvent);
    },
    recordContext: (texts: ContextTexts): void => {
      const user = toList(texts.user);
      const tool = toList(texts.tool);
      const contextEvent = core.Event$Context(user, tool);
      dispatch(contextEvent);
    },
    send: async (
      recipientId: string,
      text: string,
      priority: MessagePriority,
      replyTo: MessageId | undefined,
    ): Promise<SendOutcome> => {
      const record = messageSchema.parse({
        id: randomUUID(),
        message: text,
        priority,
        recipientId,
        replyTo:
          replyTo === undefined ? undefined : messageIdSchema.parse(replyTo),
        senderId: agent.id,
        senderProjectPath: agent.projectPath,
        sentAt: Date.now(),
      });
      const message = toMessage(record);
      const draftEvent = core.Event$Draft(message);
      const initial = dispatch(draftEvent);
      if (core.Effect$isWithheld(initial))
        return { text: core.Effect$Withheld$text(initial), type: "withheld" };
      const target = await transport.identity(recipientId);
      const resolvedEvent = core.Event$Resolved(message);
      const resolved = dispatch(resolvedEvent);
      if (core.Effect$isWithheld(resolved))
        return { text: core.Effect$Withheld$text(resolved), type: "withheld" };
      await transport.send(target, record);
      const acceptedEvent = core.Event$Accepted(message, target.projectPath);
      const accepted = dispatch(acceptedEvent);
      return { text: output(accepted), type: "sent" };
    },
    start: (): Promise<void> => transport.start(identity, receive),
    stop: async (): Promise<void> => {
      const shutdownEvent = core.Event$Shutdown();
      const effect = dispatch(shutdownEvent);
      if (core.Effect$isStop(effect)) await transport.stop();
    },
  };
};
export type MessengerRuntime = ReturnType<typeof createRuntime>;
