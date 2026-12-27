import { createFileRoute, notFound } from "@tanstack/react-router";
import { attachmentExampleRecordNoSchema, PERMISSIONS } from "@tenson/shared";

import { AttachmentExample } from "../../../components/attachments/attachment-example";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";
import { isDemoModulesEnabled } from "../../../lib/runtime/demo-modules";

export const Route = createFileRoute("/_dashboard/examples/attachments")({
  validateSearch: (search: Record<string, unknown>): { recordNo?: string } => {
    const number = attachmentExampleRecordNoSchema.safeParse(search.recordNo);
    return number.success ? { recordNo: number.data } : {};
  },
  beforeLoad: ({ context, search }) => {
    if (!isDemoModulesEnabled()) {
      notFound({ throw: true });
    }
    return requirePermission(
      search.recordNo
        ? PERMISSIONS.EXAMPLE_ATTACHMENT_READ
        : [PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE],
      "ANY",
    )({ context });
  },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "showcase.attachmentExample.title") }],
  }),
  component: AttachmentExamplePage,
});

function AttachmentExamplePage() {
  const { recordNo } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AttachmentExample
      recordNo={recordNo}
      onOpen={(next) => void navigate({ search: { recordNo: next } })}
    />
  );
}
