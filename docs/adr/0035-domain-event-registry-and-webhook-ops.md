# Code-first Domain Event registry and Outbound Webhook operations

Business mutations publish typed **Domain Events** through a code-first `DomainEventRegistry` (`defineDomainEvent`) and an in-process post-commit dispatcher (`domainEventBus.publish`) rather than calling **Outbound Webhook** dispatch directly from route handlers. Core modules register their built-in events at startup, downstream business modules register domain-specific events at composition time without modifying shared enums, and `GET /api/webhooks/events` plus subscription validation read from the live registry (`webhook.test` remains an internal non-subscribable synthetic event).

The publisher validates payloads against each event's Zod schema and awaits registered subscribers after the database transaction commits, isolating each subscriber with `try/catch` so a subscriber failure logs structured errors without blocking sibling subscribers or failing the committed request. Delivery durability remains owned by each durable subscriber (for example, **Outbound Webhooks** persist `sys_webhook_deliveries` rows as an outbox before enqueuing BullMQ jobs), allowing future consumers such as Notification Hub and event-driven **Agent Automations** to subscribe without rewriting emitters.

For **Outbound Webhook** operations, batch dead-letter replay supports both explicit `deliveryIds` and filter-based selection (capped per batch with preview count) and excludes deliveries that already have a `pending`, `delivering`, or `succeeded` child replay (`replayed_from_id`) by default so repeated filter runs do not duplicate dispatches. Subscription `consecutive_failures` counts terminal `dead_letter` transitions (resetting on any `succeeded` delivery) rather than individual retry attempts. Sliding-window failure-rate health excludes synthetic `webhook.test` deliveries and sends cooldown-throttled in-app **Notices** to authorized operators via **System Settings** thresholds without silently auto-disabling subscriptions.

## Considered Options

- **Keep a Webhook-only event registry**: Simpler in the short term, but forces a second event catalog or emitter refactor when Notification Hub and event-driven **Agent Automations** need to subscribe to the same domain occurrences.
- **Database-defined dynamic event types**: Loosens typing, breaks code-owned contract discipline (ADR-0028), and invites drift between emitted payloads and configured event names.
- **Dedicated transactional outbox table or external broker for all Domain Events**: Adds double-outbox write amplification alongside `sys_webhook_deliveries` and extra operational infrastructure before multi-service fan-out exists.
- **Auto-disable subscriptions when failure rates spike**: Prevents retry noise during prolonged outages, but risks silently dropping business events across transient downstream blips; operators instead receive throttled **Notices** and choose between disabling and batch replaying.

## Consequences

- Downstream repositories add business **Domain Events** declaratively without forking `packages/shared` enums, keeping upstream sync low-conflict (ADR-0028).
- Subscriptions referencing an event type removed in a later deployment stay readable with a warning indicator in Admin, while create/update requests validate against the active registry.
- **Outbound Webhook** batch replay reuses `system:webhook:replay`, skips disabled subscriptions with per-reason counts, and records committed audit metadata without altering existing delivery status semantics.
