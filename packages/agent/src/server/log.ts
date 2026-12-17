import { isDeepStrictEqual } from "node:util";

import {
  LogConflictError,
  LogTruncatedError,
  OwnershipLostError,
  type LogRecord,
  type LogSnapshot,
  type LogStore,
  type OfferedInput,
  type OrphanedLog,
} from "@tanstack/ai-persistence";
import type { Database } from "@workspace/db";

import { checkpoints } from "./checkpoints";

interface Journal {
  logId: string;
  epoch: number;
  harness?: string;
  owner?: string;
  expires: number;
  wake?: number;
  pin?: string;
  deleted?: boolean;
  offset: number;
  records: LogRecord[];
  inputs: (OfferedInput & { consumed?: boolean })[];
  snapshot?: LogSnapshot;
  notifications: number;
}
function empty(logId: string): Journal {
  return { logId, epoch: 0, expires: 0, offset: 0, records: [], inputs: [], notifications: 0 };
}
function fence(log: Journal, epoch: number, allowUnowned = false) {
  if (log.deleted || log.epoch !== epoch || (!log.owner && !(allowUnowned && epoch === 0)))
    throw new OwnershipLostError(log.logId, epoch);
}
function deadline(ms: number, minimum = 1) {
  if (!Number.isSafeInteger(ms) || ms < minimum) throw new RangeError("Invalid lease duration");
  return Date.now() + ms;
}
function orphan(log: Journal, now: number) {
  if (!log.harness || log.deleted) return;
  const { logId, harness } = log;
  const at = (reason: OrphanedLog["reason"], due: number) => ({
    entry: { logId, harness, reason },
    due,
  });
  if (log.owner) return log.expires <= now ? at("expired", log.expires) : undefined;
  const pending = log.inputs.find((input) => !input.consumed);
  if (pending) return at("offered", pending.offeredAt);
  if (log.wake !== undefined && log.wake <= now) return at("wake", log.wake);
}

// Host log, distinct from the short-lived SSE delivery log. An ownership fence,
// input consumption and an append must commit as one revision, even across hosts.
export function createLogStore(
  db: Database,
  scope: string,
  onError?: (cause: unknown) => void,
): LogStore {
  const journals = checkpoints<Journal>(db, scope, "logs");
  const hosts = checkpoints<number>(db, scope, "host-expiry");
  const get = async (id: string) => (await journals.get(id)) ?? empty(id);
  const pinned = async (pin?: string, affinity?: string) =>
    pin !== undefined && pin !== affinity && ((await hosts.get(pin)) ?? 0) > Date.now();
  function update<R>(id: string, fn: (log: Journal) => R) {
    return journals.change(id, (current) => {
      const log = current ?? empty(id);
      return { value: log, result: fn(log) };
    });
  }
  return {
    async append({ logId, seq, epoch, records, consumes = [] }) {
      if (!records.length && !consumes.length) return;
      await update(logId, (log) => {
        fence(log, epoch, true);
        if (seq !== log.offset + log.records.length + 1) throw new LogConflictError(logId, seq);
        for (const id of consumes) {
          const input = log.inputs.find((item) => item.inputId === id && !item.consumed);
          if (!input) throw new TypeError("Input is not pending");
          input.consumed = true;
        }
        log.records.push(...records);
        log.notifications++;
      });
    },
    async read({ logId, after = 0, limit }) {
      const { offset, records } = await get(logId);
      if (after < offset) throw new LogTruncatedError(logId, offset + 1);
      const start = after - offset;
      return records
        .slice(start, limit === undefined ? undefined : start + limit)
        .map((record, i) => ({ seq: after + i + 1, record }));
    },
    subscribe({ logId, listener }) {
      let stopped = false;
      let timer: NodeJS.Timeout;
      let seen: number | undefined;
      async function poll() {
        try {
          const { notifications } = await get(logId);
          seen ??= notifications;
          while (!stopped && seen < notifications) {
            seen++;
            listener();
          }
        } catch (error) {
          onError?.(error);
        }
        if (!stopped) timer = setTimeout(() => void poll(), 50);
      }
      void poll();
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },
    async acquireOwnership({ logId, harness, ownerId, ttlMs, affinity }) {
      const expires = deadline(ttlMs);
      for (;;) {
        const row = await journals.versioned(logId);
        const log = row?.value ?? empty(logId);
        const live = log.owner !== undefined && log.expires > Date.now();
        if ((live && log.owner !== ownerId) || (await pinned(log.pin, affinity))) return null;
        const expired = !!log.owner && log.owner !== ownerId;
        const epoch = live ? log.epoch : log.epoch + 1;
        const write = await journals.setIf(
          logId,
          { ...log, harness, epoch, owner: ownerId, expires, wake: undefined, deleted: false },
          row?.revision ?? null,
        );
        if (write.ok) return expired ? { epoch, expired: true } : { epoch };
      }
    },
    async renewOwnership({ logId, ownerId, epoch, ttlMs }) {
      const expires = deadline(ttlMs);
      return update(logId, (log) => {
        if (log.owner !== ownerId || epoch !== log.epoch) return false;
        log.expires = expires;
        return true;
      });
    },
    async releaseOwnership({ logId, ownerId, epoch, wakeInMs }) {
      const wake = wakeInMs === undefined ? undefined : deadline(wakeInMs, 0);
      await update(logId, (log) => {
        if (log.owner === ownerId && epoch === log.epoch) {
          log.owner = undefined;
          log.wake = wake;
        }
      });
    },
    async pinToWorkers({ logId, epoch, affinity }) {
      await update(logId, (log) => {
        fence(log, epoch);
        log.pin = affinity ?? undefined;
      });
    },
    async markHostAlive({ hostId, ttlMs }) {
      await hosts.set(hostId, deadline(ttlMs));
    },
    async listLogsWithoutOwner({ limit, harnesses, affinity }) {
      const now = Date.now();
      const entries = [];
      for (const log of await journals.all()) {
        const due = orphan(log, now);
        if (
          due &&
          (!harnesses || harnesses.includes(due.entry.harness)) &&
          !(await pinned(log.pin, affinity))
        )
          entries.push(due);
      }
      return entries
        .sort((a, b) => a.due - b.due)
        .slice(0, limit)
        .map(({ entry }) => entry);
    },
    async offerInput({ logId, harness, inputId, record }) {
      return update(logId, (log) => {
        if (log.deleted) return "deleted";
        const previous = log.inputs.find((input) => input.inputId === inputId);
        if (previous) return isDeepStrictEqual(record, previous.record) ? "duplicate" : "conflict";
        log.harness ??= harness;
        log.inputs.push({ record, inputId, offeredAt: Date.now() });
        log.notifications++;
        return "offered";
      });
    },
    async listOfferedInputs({ logId }) {
      return (await get(logId)).inputs.filter((input) => !input.consumed);
    },
    async getSnapshot({ logId }) {
      return (await get(logId)).snapshot ?? null;
    },
    async putSnapshot({ logId, epoch, ...snapshot }) {
      await update(logId, (log) => {
        fence(log, epoch);
        if (snapshot.seq < log.offset || snapshot.seq > log.offset + log.records.length)
          throw new RangeError("Invalid snapshot position");
        log.snapshot = snapshot;
      });
    },
    async truncate({ logId, epoch, beforeSeq }) {
      await update(logId, (log) => {
        fence(log, epoch);
        const offset = beforeSeq - 1;
        if (!log.snapshot || log.snapshot.seq < offset)
          throw new RangeError("Snapshot required before truncation");
        if (offset > log.offset) {
          log.records.splice(0, offset - log.offset);
          log.offset = offset;
        }
      });
    },
    async deleteLog({ logId }) {
      await journals.change(logId, (current) => ({
        value: {
          ...empty(logId),
          deleted: true,
          epoch: current?.epoch ?? 0,
          notifications: (current?.notifications ?? 0) + 1,
        },
        result: undefined,
      }));
    },
  };
}
