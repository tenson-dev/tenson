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
import { and, asc, count, desc, eq, ilike, isNull, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff, recordCommittedAuditDiff } from "../../middlewares/audit";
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

function toNoticeAuditSnapshot(row: schema.NoticeRow) {
  return {
    id: row.id,
    title: row.title,
    noticeType: row.noticeType,
    status: row.status,
    publicationNumber: row.publicationNumber,
    excerpt: buildExcerpt(row.content),
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
  };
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
  function selectInbox(userId: string) {
    return db
      .select({
        id: schema.sysNotices.id,
        title: schema.sysNotices.title,
        noticeType: schema.sysNotices.noticeType,
        content: schema.sysNotices.content,
        publicationNumber: schema.sysNotices.publicationNumber,
        publishedAt: schema.sysNotices.publishedAt,
        createdByName: schema.sysUsers.name,
        readAt: schema.sysNoticeReads.readAt,
      })
      .from(schema.sysNotices)
      .leftJoin(schema.sysUsers, eq(schema.sysNotices.createdBy, schema.sysUsers.id))
      .leftJoin(schema.sysNoticeReads, noticeReadBy(userId));
  }

  async function countUnreadPublished(
    userId: string,
    executor: Pick<Database, "select"> = db,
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

  async function hydrateNotice(row: schema.NoticeRow): Promise<NoticeItemDto> {
    const [authorRows, readCount] = await Promise.all([
      row.createdBy
        ? db
            .select({ name: schema.sysUsers.name })
            .from(schema.sysUsers)
            .where(eq(schema.sysUsers.id, row.createdBy))
            .limit(1)
        : Promise.resolve([]),
      row.status === NOTICE_STATUSES.PUBLISHED
        ? db.$count(schema.sysNoticeReads, readsForPublication(row))
        : null,
    ]);

    return {
      id: row.id,
      title: row.title,
      noticeType: row.noticeType,
      content: row.content,
      status: row.status,
      publicationNumber: row.publicationNumber,
      publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
      createdBy: row.createdBy,
      createdByName: authorRows[0]?.name ?? null,
      readCount,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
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
            id: schema.sysNotices.id,
            title: schema.sysNotices.title,
            noticeType: schema.sysNotices.noticeType,
            content: schema.sysNotices.content,
            status: schema.sysNotices.status,
            readCount: db.$count(schema.sysNoticeReads, readsForPublication(schema.sysNotices)),
            publicationNumber: schema.sysNotices.publicationNumber,
            publishedAt: schema.sysNotices.publishedAt,
            createdBy: schema.sysNotices.createdBy,
            createdByName: schema.sysUsers.name,
            createdAt: schema.sysNotices.createdAt,
            updatedAt: schema.sysNotices.updatedAt,
          })
          .from(schema.sysNotices)
          .leftJoin(schema.sysUsers, eq(schema.sysNotices.createdBy, schema.sysUsers.id))
          .where(whereClause)
          .orderBy(orderExpr, desc(schema.sysNotices.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: rows.map((row) => ({
          id: row.id,
          title: row.title,
          noticeType: row.noticeType,
          content: row.content,
          status: row.status,
          publicationNumber: row.publicationNumber,
          publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
          createdBy: row.createdBy,
          createdByName: row.createdByName ?? null,
          readCount: row.status === NOTICE_STATUSES.PUBLISHED ? row.readCount : null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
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

    async update(id: number, input: UpdateNoticeInput): Promise<NoticeItemDto> {
      const sanitizedContent =
        input.content !== undefined ? sanitizeRichTextOrThrow(input.content) : undefined;

      let beforeSnapshot: ReturnType<typeof toNoticeAuditSnapshot> | null = null;
      const updated = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysNotices)
          .where(eq(schema.sysNotices.id, id))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("errors.noticeNotFound");
        }

        if (
          locked.status === NOTICE_STATUSES.PUBLISHED &&
          sanitizedContent !== undefined &&
          !hasMeaningfulRichTextContent(sanitizedContent)
        ) {
          throw DomainError.badRequest("errors.publishedNoticeContentRequired");
        }

        beforeSnapshot = toNoticeAuditSnapshot(locked);

        const [saved] = await tx
          .update(schema.sysNotices)
          .set({
            ...(input.title !== undefined ? { title: input.title.trim() } : {}),
            ...(input.noticeType !== undefined ? { noticeType: input.noticeType } : {}),
            ...(sanitizedContent !== undefined ? { content: sanitizedContent } : {}),
            updatedAt: new Date(),
          })
          .where(eq(schema.sysNotices.id, locked.id))
          .returning();

        if (!saved) {
          throw DomainError.notFound("errors.noticeNotFound");
        }
        return saved;
      });

      recordAuditDiff({ before: beforeSnapshot, after: toNoticeAuditSnapshot(updated) });
      return hydrateNotice(updated);
    },

    async publish(id: number): Promise<NoticeItemDto> {
      let beforeSnapshot: ReturnType<typeof toNoticeAuditSnapshot> | null = null;
      const { saved: published, newlyPublished } = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysNotices)
          .where(eq(schema.sysNotices.id, id))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("errors.noticeNotFound");
        }

        if (!hasMeaningfulRichTextContent(locked.content)) {
          throw DomainError.badRequest("errors.publishNoticeContentRequired");
        }

        beforeSnapshot = toNoticeAuditSnapshot(locked);

        if (locked.status === NOTICE_STATUSES.PUBLISHED) {
          return { saved: locked, newlyPublished: false };
        }

        const now = new Date();
        const [saved] = await tx
          .update(schema.sysNotices)
          .set({
            status: NOTICE_STATUSES.PUBLISHED,
            publicationNumber: locked.publicationNumber + 1,
            publishedAt: now,
            updatedAt: now,
          })
          .where(eq(schema.sysNotices.id, locked.id))
          .returning();

        if (!saved) {
          throw DomainError.notFound("errors.noticeNotFound");
        }
        return { saved, newlyPublished: true };
      });

      recordAuditDiff({ before: beforeSnapshot, after: toNoticeAuditSnapshot(published) });

      if (newlyPublished && published.publishedAt) {
        await eventHub?.publishBroadcast({
          type: REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
          payload: {
            noticeId: published.id,
            title: published.title,
            noticeType: published.noticeType,
            publishedAt: published.publishedAt.toISOString(),
          },
        });
      }

      return hydrateNotice(published);
    },

    async revoke(id: number): Promise<NoticeItemDto> {
      let beforeSnapshot: ReturnType<typeof toNoticeAuditSnapshot> | null = null;
      const { revoked, newlyRevoked } = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysNotices)
          .where(eq(schema.sysNotices.id, id))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("errors.noticeNotFound");
        }

        beforeSnapshot = toNoticeAuditSnapshot(locked);

        if (locked.status === NOTICE_STATUSES.DRAFT) {
          return { revoked: locked, newlyRevoked: false };
        }

        const [saved] = await tx
          .update(schema.sysNotices)
          .set({
            status: NOTICE_STATUSES.DRAFT,
            publishedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(schema.sysNotices.id, locked.id))
          .returning();

        if (!saved) {
          throw DomainError.notFound("errors.noticeNotFound");
        }
        return { revoked: saved, newlyRevoked: true };
      });

      await recordCommittedAuditDiff({
        before: beforeSnapshot,
        after: toNoticeAuditSnapshot(revoked),
      });
      if (newlyRevoked) {
        await eventHub?.publishBroadcast({
          type: REALTIME_EVENT_TYPES.NOTICE_REVOKED,
          payload: { noticeId: revoked.id },
        });
      }
      return hydrateNotice(revoked);
    },

    async remove(id: number): Promise<{ deleted: true; id: number }> {
      const [deleted] = await db
        .delete(schema.sysNotices)
        .where(eq(schema.sysNotices.id, id))
        .returning();

      if (!deleted) {
        throw DomainError.notFound("errors.noticeNotFound");
      }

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

      const [totalResult, unreadCount, rows] = await Promise.all([
        db
          .select({ total: count() })
          .from(schema.sysNotices)
          .leftJoin(schema.sysNoticeReads, noticeReadBy(userId))
          .where(whereClause),
        countUnreadPublished(userId),
        selectInbox(userId)
          .where(whereClause)
          .orderBy(desc(schema.sysNotices.publishedAt), desc(schema.sysNotices.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      const items: NoticeInboxItemDto[] = rows.map((row) => ({
        id: row.id,
        title: row.title,
        noticeType: row.noticeType,
        excerpt: buildExcerpt(row.content),
        publicationNumber: row.publicationNumber,
        publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
        createdByName: row.createdByName ?? null,
        isRead: row.readAt !== null,
        readAt: row.readAt ? row.readAt.toISOString() : null,
      }));

      return {
        items,
        total: Number(totalResult[0]?.total ?? 0),
        unreadCount,
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async getInboxById(userId: string, id: number): Promise<NoticeInboxDetailDto> {
      const [row] = await selectInbox(userId)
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

      return {
        id: row.id,
        title: row.title,
        noticeType: row.noticeType,
        content: row.content,
        publicationNumber: row.publicationNumber,
        publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
        createdByName: row.createdByName ?? null,
        isRead: row.readAt !== null,
        readAt: row.readAt ? row.readAt.toISOString() : null,
      };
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
