import type { z } from "zod";

import { logger } from "../../lib/infra/observability";

export interface DomainEventDefinition {
  readonly type: string;
  readonly group: string;
  readonly labelKey: string;
  readonly descriptionKey: string;
  readonly payloadSchema: z.ZodType;
  readonly webhookSubscribable?: boolean;
}

export function defineDomainEvent<const D extends DomainEventDefinition>(definition: D): D {
  if (
    !/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/.test(definition.type) ||
    definition.type === "webhook.test"
  ) {
    throw new Error(`Invalid Domain Event type: ${definition.type}`);
  }
  return definition;
}

export class DomainEventRegistry {
  private readonly definitions = new Map<string, DomainEventDefinition>();
  constructor(events: readonly DomainEventDefinition[] = []) {
    for (const event of events) this.register(event);
  }
  register(event: DomainEventDefinition) {
    if (this.definitions.has(event.type)) throw new Error(`Duplicate Domain Event: ${event.type}`);
    this.definitions.set(event.type, defineDomainEvent(event));
  }
  get(type: string) {
    return this.definitions.get(type);
  }
  list() {
    return [...this.definitions.values()];
  }
}

type Subscriber = (event: DomainEventDefinition, data: unknown) => void | Promise<void>;

export function createDomainEventBus<const D extends readonly DomainEventDefinition[]>(events: D) {
  const registry = new DomainEventRegistry(events);
  const subscribers = new Map<string, Subscriber>();
  type Payload<T> = T extends D[number]["type"]
    ? z.input<Extract<D[number], { type: T }>["payloadSchema"]>
    : unknown;
  return {
    registry,
    subscribe(name: string, subscriber: Subscriber) {
      if (subscribers.has(name)) throw new Error(`Duplicate Domain Event subscriber: ${name}`);
      subscribers.set(name, subscriber);
    },
    async publish<const T extends string>(type: T, data: Payload<T>) {
      const definition = registry.get(type);
      // The mutation has already committed. Reject invalid events without logging business data.
      if (!definition) {
        logger.error({ scope: "domain-events", type }, "Unregistered Domain Event");
        return;
      }
      const parsed = await definition.payloadSchema.safeParseAsync(data);
      if (!parsed.success) {
        logger.error(
          {
            scope: "domain-events",
            type,
            issues: parsed.error.issues.map(({ code, path }) => ({ code, path })),
          },
          "Invalid Domain Event payload",
        );
        return;
      }
      await Promise.all(
        [...subscribers].map(async ([subscriber, handle]) => {
          try {
            await handle(definition, parsed.data);
          } catch {
            // Subscriber errors can contain the original event payload in SQL parameters or a stack.
            logger.error(
              { scope: "domain-events", type, subscriber },
              "Domain Event subscriber failed",
            );
          }
        }),
      );
    },
  };
}
