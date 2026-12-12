import {
  buildDataScopeFilter,
  type Database,
  schema,
  toContainsLikePattern,
  USER_DATA_SCOPE_COLS,
} from "@workspace/db";
import {
  type AuthzSnapshot,
  extractRichTextPlainText,
  hasMeaningfulRichTextContent,
  NOTICE_STATUSES,
  type NoticeStatus,
  type NoticeType,
  REALTIME_EVENT_TYPES,
  type RichTextDoc,
  RichTextValidationError,
  validateAndSanitizeRichTextDoc,
} from "@workspace/shared";
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNull,
  sql,
} from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff, recordCommittedAuditDiff } from "../../middlewares/audit";
import type { DatabaseTransaction } from "../authz/service";
import type { RealtimeEventHub } from "../events/hub";
import type {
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

export interface ListNoticesInput {
  page: number;
  pageSize: number;
  keyword?: string;
  noticeType?: NoticeType;
  status?: NoticeStatus;
  sortBy: "id" | "title" | "publishedAt" | "createdAt" | "updatedAt";
  sortOrder: "asc" | "desc";
}

export interface ListInboxNoticesInput {
  page: number;
  pageSize: number;
  keyword?: string;
  noticeType?: NoticeType;
  unreadOnly?: boolean;
}

export interface CreateNoticeInput {
  title: string;
  noticeType: NoticeType;
  content: RichTextDoc;
}

export interface UpdateNoticeInput {
  title?: string;
  noticeType?: NoticeType;
  content?: RichTextDoc;
}

async function lockNoticeForWrite(tx: DatabaseTransaction, id: number, expectedUpdatedAt: string) {
  const [notice] = await tx
    .select()
    .from(schema.sysNotices)
    .where(eq(schema.sysNotices.id, id))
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
        noticeType: schema.sysNotices.noticeType,
        content: schema.sysNotices.content,
        publicationNumber: schema.sysNotices.publicationNumber,
        publishedAt: schema.sysNotices.publishedAt,
        publishedByName: schema.sysUsers.name,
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
      isRead: row.readAt !== null,
      readAt: row.readAt?.toISOString() ?? null,
    };
  }

  async function countUnreadPublished(
    userId: string,
    executor: Pick<Database, "select">,
  ): Promise<number> {
    const [result] = await executor
      .select({ total: count() })
      .from(schema.sysNotices)
      .leftJoin(schema.sysNoticeReads, noticeReadBy(userId))
      .where(
        and(
          eq(schema.sysNotices.status, NOTICE_STATUSES.PUBLISHED),
          isNull(schema.sysNoticeReads.noticeId),
        ),
      );
    return Number(result?.total ?? 0);
  }

  async function loadNoticeUserNames(rows: readonly schema.NoticeRow[]) {
    const ids = new Set(
      rows
        .flatMap((row) => [row.createdBy, row.publishedBy, row.revokedBy])
        .filter((id) => id !== null),
    );
    if (!ids.size) return new Map<string, string>();
    const users = await db
      .select({ id: schema.sysUsers.id, name: schema.sysUsers.name })
      .from(schema.sysUsers)
      .where(inArray(schema.sysUsers.id, [...ids]));
    return new Map(users.map(({ id, name }) => [id, name]));
  }

  function toNoticeItem(
    row: schema.NoticeRow,
    names: ReadonlyMap<string, string>,
    readCount: number | null,
  ): NoticeItemDto {
    const nameOf = (id: string | null) => (id ? (names.get(id) ?? null) : null);
    return {
      ...noticeMetadata(row),
      content: row.content,
      createdByName: nameOf(row.createdBy),
      publishedByName: nameOf(row.publishedBy),
      revokedByName: nameOf(row.revokedBy),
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
    async listAdmin(input: ListNoticesInput) {
      const conditions = [];
      if (input.keyword && input.keyword.trim().length > 0) {
        const pattern = toContainsLikePattern(input.keyword);
        conditions.push(ilike(schema.sysNotices.title, pattern));
      }
      if (input.noticeType) {
        conditions.push(eq(schema.sysNotices.noticeType, input.noticeType));
      }
      if (input.status) {
        conditions.push(eq(schema.sysNotices.status, input.status));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const orderExpr =
        input.sortBy === "publishedAt"
          ? input.sortOrder === "asc"
            ? sql`${schema.sysNotices.publishedAt} ASC NULLS LAST`
            : sql`${schema.sysNotices.publishedAt} DESC NULLS LAST`
          : (() => {
              const sortColumn =
                input.sortBy === "title"
                  ? schema.sysNotices.title
                  : input.sortBy === "createdAt"
                    ? schema.sysNotices.createdAt
                    : input.sortBy === "id"
                      ? schema.sysNotices.id
                      : schema.sysNotices.updatedAt;
              return input.sortOrder === "asc" ? asc(sortColumn) : desc(sortColumn);
            })();

      const [totalResult, rows] = await Promise.all([
        db.select({ total: count() }).from(schema.sysNotices).where(whereClause),
        db
          .select({
            ...getTableColumns(schema.sysNotices),
            readCount: db.$count(schema.sysNoticeReads, readsForPublication(schema.sysNotices)),
          })
          .from(schema.sysNotices)
          .where(whereClause)
          .orderBy(orderExpr, desc(schema.sysNotices.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      const names = await loadNoticeUserNames(rows);
      return {
        items: rows.map((row) => toNoticeItem(row, names, row.readCount)),
        total: Number(totalResult[0]?.total ?? 0),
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
            items: readers.map((reader) => ({ ...reader, readAt: reader.readAt.toISOString() })),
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
        .where(eq(schema.sysNotices.id, id))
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
      const conditions = [eq(schema.sysNotices.status, NOTICE_STATUSES.PUBLISHED)];
      if (input.keyword && input.keyword.trim().length > 0) {
        conditions.push(ilike(schema.sysNotices.title, toContainsLikePattern(input.keyword)));
      }
      if (input.noticeType) {
        conditions.push(eq(schema.sysNotices.noticeType, input.noticeType));
      }
      if (input.unreadOnly) {
        conditions.push(isNull(schema.sysNoticeReads.noticeId));
      }

      const whereClause = and(...conditions);

      // 发布、撤回或确认已读可能发生在翻页期间。列表和两个计数必须反映同一时刻。
      return db.transaction(
        async (tx) => {
          const [total] = await tx
            .select({ total: count() })
            .from(schema.sysNotices)
            .leftJoin(schema.sysNoticeReads, noticeReadBy(userId))
            .where(whereClause);
          const unreadCount = await countUnreadPublished(userId, tx);
          const rows = await selectInbox(userId, tx)
            .where(whereClause)
            .orderBy(desc(schema.sysNotices.publishedAt), desc(schema.sysNotices.id))
            .limit(input.pageSize)
            .offset((input.page - 1) * input.pageSize);

          const items: NoticeInboxItemDto[] = rows.map((row) => ({
            ...inboxMetadata(row),
            excerpt: buildExcerpt(row.content),
          }));
          return {
            items,
            total: Number(total?.total ?? 0),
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
        .where(
          and(
            eq(schema.sysNotices.id, id),
            eq(schema.sysNotices.status, NOTICE_STATUSES.PUBLISHED),
          ),
        )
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
          .where(
            and(
              eq(schema.sysNotices.id, id),
              eq(schema.sysNotices.status, NOTICE_STATUSES.PUBLISHED),
            ),
          )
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

        const remainingUnread = await countUnreadPublished(userId, tx);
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
