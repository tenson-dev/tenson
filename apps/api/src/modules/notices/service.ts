import {
  buildDataScopeFilter,
  type Database,
  schema,
  matchesKeyword,
  USER_DATA_SCOPE_COLS,
} from "@tenson/db";
import {
  type AuthzSnapshot,
  plainTextToRichTextDoc,
  extractRichTextPlainText,
  hasMeaningfulRichTextContent,
  NOTICE_STATUSES,
  REALTIME_EVENT_TYPES,
  type RichTextDoc,
  RichTextValidationError,
  validateAndSanitizeRichTextDoc,
} from "@tenson/shared";
import {
  or,
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff, recordCommittedAuditDiff } from "../../middlewares/audit";
import type { DatabaseTransaction } from "../authz/service";
import type { RealtimeEventHub } from "../events/hub";
import type {
  listNoticesQuerySchema,
  listInboxNoticesQuerySchema,
  createNoticeBodySchema,
  updateNoticeBodySchema,
  ListNoticeReadersDto,
  ListNoticeReadersInput,
  MarkNoticeReadDto,
  NoticeInboxDetailDto,
  NoticeInboxItemDto,
  NoticeItemDto,
} from "./schema";

const EXCERPT_MAX_LENGTH = 160;

function sanitizeRichTextOrThrow(doc: unknown): RichTextDoc {
  try {
    return validateAndSanitizeRichTextDoc(doc);
  } catch (err) {
    if (err instanceof RichTextValidationError) {
      throw DomainError.badRequest(err.messageKey, err.messageParams);
    }
    throw err;
  }
}

function buildExcerpt(doc: RichTextDoc): string {
  const plain = extractRichTextPlainText(doc);
  if (plain.length <= EXCERPT_MAX_LENGTH) {
    return plain;
  }
  return `${plain.slice(0, EXCERPT_MAX_LENGTH).trimEnd()}…`;
}

function noticeMetadata(row: schema.NoticeRow) {
  return {
    id: row.id,
    title: row.title,
    noticeType: row.noticeType,
    status: row.status,
    publicationNumber: row.publicationNumber,
    createdBy: row.createdBy,
    publishedBy: row.publishedBy,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    revokedBy: row.revokedBy,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

function toNoticeAuditSnapshot(row: schema.NoticeRow) {
  return { ...noticeMetadata(row), excerpt: buildExcerpt(row.content) };
}

export type ListNoticesInput = z.infer<typeof listNoticesQuerySchema>;
export type ListInboxNoticesInput = Omit<
  z.infer<typeof listInboxNoticesQuerySchema>,
  "unreadOnly"
> & {
  unreadOnly?: boolean;
};
export type CreateNoticeInput = z.infer<typeof createNoticeBodySchema>;
export type UpdateNoticeInput = z.infer<typeof updateNoticeBodySchema>;

function noticeFilter({ keyword, noticeType }: Pick<ListNoticesInput, "keyword" | "noticeType">) {
  return and(
    matchesKeyword(keyword, schema.sysNotices.title),
    noticeType ? eq(schema.sysNotices.noticeType, noticeType) : undefined,
  );
}

const broadcast = isNull(schema.sysNotices.recipientUserIds);
function publishedFor(userId: string) {
  return and(
    eq(schema.sysNotices.status, NOTICE_STATUSES.PUBLISHED),
    or(broadcast, sql`${userId} = ANY(${schema.sysNotices.recipientUserIds})`),
  );
}
async function lockNoticeForWrite(tx: DatabaseTransaction, id: number, expectedUpdatedAt: string) {
  const [notice] = await tx
    .select()
    .from(schema.sysNotices)
    .where(and(broadcast, eq(schema.sysNotices.id, id)))
    .for("update");

  if (!notice) throw DomainError.notFound("errors.noticeNotFound");
  // 状态可能经历撤回、重发后又回到原值，必须锁定后比对操作者看到的那一版。
  if (notice.updatedAt.toISOString() !== expectedUpdatedAt) {
    throw DomainError.conflict("errors.noticeChanged");
  }
  return notice;
}

function nextNoticeUpdateTime(notice: schema.NoticeRow) {
  // 接口以毫秒精度返回版本，同一毫秒内的连续写入也必须产生不同的版本。
  return new Date(Math.max(Date.now(), notice.updatedAt.getTime() + 1));
}

function requireEditableNotice(notice: schema.NoticeRow) {
  if (notice.status === NOTICE_STATUSES.PUBLISHED) {
    throw DomainError.conflict("errors.publishedNoticeReadOnly");
  }
}

function readsForPublication(
  notice: Pick<schema.NoticeRow, "id" | "publicationNumber"> | typeof schema.sysNotices,
) {
  return and(
    eq(schema.sysNoticeReads.noticeId, notice.id),
    eq(schema.sysNoticeReads.publicationNumber, notice.publicationNumber),
  );
}

function noticeReadBy(userId: string) {
  return and(readsForPublication(schema.sysNotices), eq(schema.sysNoticeReads.userId, userId));
}

export function createNoticeService(db: Database, eventHub?: RealtimeEventHub) {
  function selectInbox(userId: string, executor: Pick<Database, "select">) {
    return executor
      .select({
        id: schema.sysNotices.id,
        title: schema.sysNotices.title,
        actionUrl: schema.sysNotices.actionUrl,
        noticeType: schema.sysNotices.noticeType,
        content: schema.sysNotices.content,
        publicationNumber: schema.sysNotices.publicationNumber,
        publishedAt: schema.sysNotices.publishedAt,
        publishedByName: schema.sysUsers.name,
        publishedByArchived: sql<boolean>`${schema.sysUsers.deletedAt} IS NOT NULL`,
        readAt: schema.sysNoticeReads.readAt,
      })
      .from(schema.sysNotices)
      .leftJoin(schema.sysUsers, eq(schema.sysNotices.publishedBy, schema.sysUsers.id))
      .leftJoin(schema.sysNoticeReads, noticeReadBy(userId));
  }

  function inboxMetadata(row: Awaited<ReturnType<typeof selectInbox>>[number]) {
    return {
      id: row.id,
      title: row.title,
      noticeType: row.noticeType,
      publicationNumber: row.publicationNumber,
      publishedAt: row.publishedAt?.toISOString() ?? null,
      publishedByName: row.publishedByName,
      publishedByArchived: Boolean(row.publishedByArchived),
      isRead: row.readAt !== null,
      readAt: row.readAt?.toISOString() ?? null,
    };
  }

  const unreadPublished = (userId: string) =>
    and(publishedFor(userId), isNull(schema.sysNoticeReads.noticeId));

  function countInbox(userId: string, tx: DatabaseTransaction, where: SQL | undefined) {
    const notices = tx
      .select({ id: schema.sysNotices.id })
      .from(schema.sysNotices)
      .leftJoin(schema.sysNoticeReads, noticeReadBy(userId))
      .where(where)
      .as("inbox_notices");
    return tx.$count(notices);
  }

  async function loadNoticeUserNames(rows: readonly schema.NoticeRow[]) {
    const ids = new Set(
      rows
        .flatMap((row) => [row.createdBy, row.publishedBy, row.revokedBy])
        .filter((id) => id !== null),
    );
    if (!ids.size) return new Map<string, { name: string; archived: boolean }>();
    const users = await db
      .select({
        id: schema.sysUsers.id,
        name: schema.sysUsers.name,
        archived: sql<boolean>`${schema.sysUsers.deletedAt} IS NOT NULL`,
      })
      .from(schema.sysUsers)
      .where(inArray(schema.sysUsers.id, [...ids]));
    return new Map(
      users.map(({ id, name, archived }) => [id, { name, archived: Boolean(archived) }]),
    );
  }

  function toNoticeItem(
    row: schema.NoticeRow,
    usersById: ReadonlyMap<string, { name: string; archived: boolean }>,
    readCount: number | null,
  ): NoticeItemDto {
    const nameOf = (id: string | null) => (id ? (usersById.get(id)?.name ?? null) : null);
    const archivedOf = (id: string | null) => (id ? (usersById.get(id)?.archived ?? false) : false);
    return {
      ...noticeMetadata(row),
      content: row.content,
      createdByName: nameOf(row.createdBy),
      createdByArchived: archivedOf(row.createdBy),
      publishedByName: nameOf(row.publishedBy),
      publishedByArchived: archivedOf(row.publishedBy),
      revokedByName: nameOf(row.revokedBy),
      revokedByArchived: archivedOf(row.revokedBy),
      readCount: row.status === NOTICE_STATUSES.PUBLISHED ? readCount : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async function hydrateNotice(row: schema.NoticeRow): Promise<NoticeItemDto> {
    const [names, readCount] = await Promise.all([
      loadNoticeUserNames([row]),
      row.status === NOTICE_STATUSES.PUBLISHED
        ? db.$count(schema.sysNoticeReads, readsForPublication(row))
        : null,
    ]);
    return toNoticeItem(row, names, readCount);
  }

  return {
    async publishToUsers(
      actorUserId: string | null,
      recipientUserIds: string[],
      title: string,
      text: string,
      claim?: (tx: DatabaseTransaction) => Promise<boolean>,
      actionUrl?: string,
    ) {
      if (actionUrl !== undefined) {
        const origin = "https://tenson.invalid";
        const target = URL.parse(actionUrl, origin);
        if (
          !actionUrl.startsWith("/") ||
          actionUrl.startsWith("//") ||
          /[\\\p{Cc}]/u.test(actionUrl) ||
          target?.origin !== origin ||
          target.pathname.startsWith("//")
        )
          throw DomainError.badRequest("errors.badRequest");
      }
      // Publish atomically so a private result can never be edited or republished as a broadcast.
      const publishedAt = new Date();
      const insert = (executor: Pick<Database, "insert">) =>
        executor
          .insert(schema.sysNotices)
          .values({
            title,
            actionUrl,
            content: sanitizeRichTextOrThrow(plainTextToRichTextDoc(text)),
            recipientUserIds,
            createdBy: actorUserId,
            publishedBy: actorUserId,
            publishedAt,
            status: NOTICE_STATUSES.PUBLISHED,
            publicationNumber: 1,
          })
          .returning();
      const [notice] = claim
        ? await db.transaction(async (tx) => ((await claim(tx)) ? insert(tx) : []))
        : await insert(db);
      if (!notice) return false;
      if (!eventHub) return true;
      await Promise.all(
        recipientUserIds.map((userId) =>
          eventHub.publishToUser(userId, {
            type: REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
            payload: {
              noticeId: notice!.id,
              publicationNumber: 1,
              title,
              noticeType: notice!.noticeType,
              publishedAt: publishedAt.toISOString(),
            },
          }),
        ),
      );
      return true;
    },
    async listAdmin(input: ListNoticesInput) {
      const whereClause = and(
        noticeFilter(input),
        broadcast,
        input.status ? eq(schema.sysNotices.status, input.status) : undefined,
      );
      const order = input.sortOrder === "asc" ? asc : desc;
      const orderExpr = order(schema.sysNotices[input.sortBy]);

      const [total, rows] = await Promise.all([
        db.$count(schema.sysNotices, whereClause),
        db
          .select({
            ...getTableColumns(schema.sysNotices),
            readCount: db.$count(schema.sysNoticeReads, readsForPublication(schema.sysNotices)),
          })
          .from(schema.sysNotices)
          .where(whereClause)
          .orderBy(
            input.sortBy === "publishedAt" ? sql`${orderExpr} NULLS LAST` : orderExpr,
            desc(schema.sysNotices.id),
          )
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      const names = await loadNoticeUserNames(rows);
      return {
        items: rows.map((row) => toNoticeItem(row, names, row.readCount)),
        total,
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async listReaders(
      id: number,
      input: ListNoticeReadersInput,
      actor: AuthzSnapshot,
    ): Promise<ListNoticeReadersDto> {
      const scope = buildDataScopeFilter(USER_DATA_SCOPE_COLS, actor);
      // 并发确认或撤回时，发布序号、全员汇总和可见分页必须来自同一快照。
      return db.transaction(
        async (tx) => {
          const [notice] = await tx
            .select({
              id: schema.sysNotices.id,
              publicationNumber: schema.sysNotices.publicationNumber,
              readCount: tx.$count(schema.sysNoticeReads, readsForPublication(schema.sysNotices)),
            })
            .from(schema.sysNotices)
            .where(
              and(
                eq(schema.sysNotices.id, id),
                broadcast,
                eq(schema.sysNotices.status, NOTICE_STATUSES.PUBLISHED),
              ),
            );
          if (!notice) throw DomainError.notFound("errors.noticeUnpublished");
          if (notice.publicationNumber !== input.publicationNumber) {
            throw DomainError.conflict("errors.noticeReadersChanged");
          }

          const visibleReaders = tx
            .select({
              userId: schema.sysNoticeReads.userId,
              username: schema.sysUsers.username,
              name: schema.sysUsers.name,
              deletedAt: schema.sysUsers.deletedAt,
              readAt: schema.sysNoticeReads.readAt,
            })
            .from(schema.sysNoticeReads)
            .innerJoin(schema.sysUsers, eq(schema.sysUsers.id, schema.sysNoticeReads.userId))
            .where(and(readsForPublication(notice), scope))
            .as("visible_readers");
          const total = scope ? await tx.$count(visibleReaders) : notice.readCount;
          const readers = await tx
            .select()
            .from(visibleReaders)
            .orderBy(asc(visibleReaders.readAt), asc(visibleReaders.userId))
            .limit(input.pageSize)
            .offset((input.page - 1) * input.pageSize);

          return {
            publicationNumber: notice.publicationNumber,
            readCount: notice.readCount,
            scopeLimited: scope !== undefined,
            items: readers.map(({ deletedAt, readAt, ...reader }) => ({
              ...reader,
              userArchived: deletedAt !== null,
              readAt: readAt.toISOString(),
            })),
            total,
            page: input.page,
            pageSize: input.pageSize,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async getAdminById(id: number): Promise<NoticeItemDto> {
      const [row] = await db
        .select()
        .from(schema.sysNotices)
        .where(and(broadcast, eq(schema.sysNotices.id, id)))
        .limit(1);

      if (!row) {
        throw DomainError.notFound("errors.noticeNotFound");
      }

      return hydrateNotice(row);
    },

    async create(input: CreateNoticeInput, actorUserId: string | null): Promise<NoticeItemDto> {
      const sanitizedContent = sanitizeRichTextOrThrow(input.content);
      const [created] = await db
        .insert(schema.sysNotices)
        .values({
          title: input.title.trim(),
          noticeType: input.noticeType,
          content: sanitizedContent,
          status: NOTICE_STATUSES.DRAFT,
          publishedAt: null,
          createdBy: actorUserId,
        })
        .returning();

      if (!created) {
        throw new Error("Failed to insert notice");
      }

      recordAuditDiff({ before: null, after: toNoticeAuditSnapshot(created) });
      return hydrateNotice(created);
    },

    async update(
      id: number,
      input: UpdateNoticeInput,
      expectedUpdatedAt: string,
    ): Promise<NoticeItemDto> {
      const sanitizedContent =
        input.content !== undefined ? sanitizeRichTextOrThrow(input.content) : undefined;

      const { before, updated } = await db.transaction(async (tx) => {
        const locked = await lockNoticeForWrite(tx, id, expectedUpdatedAt);
        requireEditableNotice(locked);
        const [saved] = await tx
          .update(schema.sysNotices)
          .set({
            ...(input.title !== undefined ? { title: input.title.trim() } : {}),
            ...(input.noticeType !== undefined ? { noticeType: input.noticeType } : {}),
            ...(sanitizedContent !== undefined ? { content: sanitizedContent } : {}),
            updatedAt: nextNoticeUpdateTime(locked),
          })
          .where(eq(schema.sysNotices.id, locked.id))
          .returning();

        if (!saved) throw DomainError.notFound("errors.noticeNotFound");
        return { before: toNoticeAuditSnapshot(locked), updated: saved };
      });

      recordAuditDiff({ before, after: toNoticeAuditSnapshot(updated) });
      return hydrateNotice(updated);
    },

    async publish(
      id: number,
      expectedUpdatedAt: string,
      actorUserId: string,
    ): Promise<NoticeItemDto> {
      const { before, published } = await db.transaction(async (tx) => {
        const locked = await lockNoticeForWrite(tx, id, expectedUpdatedAt);
        if (locked.status === NOTICE_STATUSES.PUBLISHED) {
          throw DomainError.conflict("errors.noticeAlreadyPublished");
        }
        if (!hasMeaningfulRichTextContent(locked.content)) {
          throw DomainError.badRequest("errors.publishNoticeContentRequired");
        }

        const now = nextNoticeUpdateTime(locked);
        const [saved] = await tx
          .update(schema.sysNotices)
          .set({
            status: NOTICE_STATUSES.PUBLISHED,
            publicationNumber: locked.publicationNumber + 1,
            publishedBy: actorUserId,
            publishedAt: now,
            // 撤回信息只属于上一轮，历史记录保留在 Audit Log。
            revokedBy: null,
            revokedAt: null,
            updatedAt: now,
          })
          .where(eq(schema.sysNotices.id, locked.id))
          .returning();

        if (!saved) throw DomainError.notFound("errors.noticeNotFound");
        return { before: toNoticeAuditSnapshot(locked), published: saved };
      });

      await recordCommittedAuditDiff({ before, after: toNoticeAuditSnapshot(published) });
      if (published.publishedAt) {
        await eventHub?.publishBroadcast({
          type: REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
          payload: {
            noticeId: published.id,
            publicationNumber: published.publicationNumber,
            title: published.title,
            noticeType: published.noticeType,
            publishedAt: published.publishedAt.toISOString(),
          },
        });
      }
      return hydrateNotice(published);
    },

    async revoke(
      id: number,
      expectedUpdatedAt: string,
      actorUserId: string,
    ): Promise<NoticeItemDto> {
      const { before, revoked } = await db.transaction(async (tx) => {
        const locked = await lockNoticeForWrite(tx, id, expectedUpdatedAt);
        if (locked.status !== NOTICE_STATUSES.PUBLISHED) {
          throw DomainError.conflict("errors.noticeNotPublished");
        }
        const now = nextNoticeUpdateTime(locked);
        const [saved] = await tx
          .update(schema.sysNotices)
          .set({
            status: NOTICE_STATUSES.REVOKED,
            revokedBy: actorUserId,
            revokedAt: now,
            updatedAt: now,
          })
          .where(eq(schema.sysNotices.id, locked.id))
          .returning();

        if (!saved) throw DomainError.notFound("errors.noticeNotFound");
        return { before: toNoticeAuditSnapshot(locked), revoked: saved };
      });

      await recordCommittedAuditDiff({ before, after: toNoticeAuditSnapshot(revoked) });
      await eventHub?.publishBroadcast({
        type: REALTIME_EVENT_TYPES.NOTICE_REVOKED,
        payload: { noticeId: revoked.id, publicationNumber: revoked.publicationNumber },
      });
      return hydrateNotice(revoked);
    },

    async remove(id: number, expectedUpdatedAt: string): Promise<{ deleted: true; id: number }> {
      const deleted = await db.transaction(async (tx) => {
        const locked = await lockNoticeForWrite(tx, id, expectedUpdatedAt);
        requireEditableNotice(locked);
        await tx.delete(schema.sysNotices).where(eq(schema.sysNotices.id, id));
        return locked;
      });

      recordAuditDiff({ before: toNoticeAuditSnapshot(deleted), after: null });
      return { deleted: true, id };
    },

    async listInbox(userId: string, input: ListInboxNoticesInput) {
      const whereClause = and(
        publishedFor(userId),
        noticeFilter(input),
        input.unreadOnly ? isNull(schema.sysNoticeReads.noticeId) : undefined,
      );

      // 发布、撤回或确认已读可能发生在翻页期间。列表和两个计数必须反映同一时刻。
      return db.transaction(
        async (tx) => {
          const total = await countInbox(userId, tx, whereClause);
          const unreadCount = await countInbox(userId, tx, unreadPublished(userId));
          const rows = await selectInbox(userId, tx)
            .where(whereClause)
            .orderBy(desc(schema.sysNotices.publishedAt), desc(schema.sysNotices.id))
            .limit(input.pageSize)
            .offset((input.page - 1) * input.pageSize);

          const items: NoticeInboxItemDto[] = rows.map((row) => ({
            ...inboxMetadata(row),
            actionUrl: row.actionUrl,
            excerpt: buildExcerpt(row.content),
          }));
          return {
            items,
            total,
            unreadCount,
            page: input.page,
            pageSize: input.pageSize,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async getInboxById(userId: string, id: number): Promise<NoticeInboxDetailDto> {
      const [row] = await selectInbox(userId, db)
        .where(and(eq(schema.sysNotices.id, id), publishedFor(userId)))
        .limit(1);

      if (!row) {
        throw DomainError.notFound("errors.noticeUnpublished");
      }

      return { ...inboxMetadata(row), content: row.content };
    },

    async markInboxRead(
      userId: string,
      id: number,
      publicationNumber: number,
    ): Promise<MarkNoticeReadDto> {
      const { readAt, unreadCount, inserted } = await db.transaction(async (tx) => {
        // Keep publication changes out until the receipt for the displayed content is committed.
        const [publishedNotice] = await tx
          .select({
            id: schema.sysNotices.id,
            publicationNumber: schema.sysNotices.publicationNumber,
          })
          .from(schema.sysNotices)
          .where(and(eq(schema.sysNotices.id, id), publishedFor(userId)))
          .for("share")
          .limit(1);

        if (!publishedNotice) {
          throw DomainError.notFound("errors.noticeUnpublished");
        }

        if (publishedNotice.publicationNumber !== publicationNumber) {
          throw DomainError.conflict("errors.noticePublicationChanged");
        }

        const [firstRead] = await tx
          .insert(schema.sysNoticeReads)
          .values({ noticeId: id, publicationNumber, userId })
          .onConflictDoNothing()
          .returning({ readAt: schema.sysNoticeReads.readAt });

        let resolvedReadAt = firstRead?.readAt;
        if (!resolvedReadAt) {
          const [receipt] = await tx
            .select({ readAt: schema.sysNoticeReads.readAt })
            .from(schema.sysNoticeReads)
            .where(
              and(readsForPublication(publishedNotice), eq(schema.sysNoticeReads.userId, userId)),
            );
          if (!receipt) throw new Error("Missing existing Notice read receipt");
          resolvedReadAt = receipt.readAt;
        }

        const remainingUnread = await countInbox(userId, tx, unreadPublished(userId));
        return {
          readAt: resolvedReadAt,
          unreadCount: remainingUnread,
          inserted: firstRead !== undefined,
        };
      });

      const readAtIso = readAt.toISOString();
      recordAuditDiff({
        before: inserted
          ? { noticeId: id, publicationNumber, userId, isRead: false }
          : { noticeId: id, publicationNumber, userId, isRead: true, readAt: readAtIso },
        after: { noticeId: id, publicationNumber, userId, isRead: true, readAt: readAtIso },
      });

      return {
        noticeId: id,
        publicationNumber,
        read: true,
        readAt: readAtIso,
        unreadCount,
      };
    },
  };
}

export type NoticeService = ReturnType<typeof createNoticeService>;
