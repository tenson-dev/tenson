import shared from "@workspace/shared/i18n/messages/zh-CN";

import errors from "./errors";
import excel from "./excel";
import mail from "./mail";
import operations from "./operations";

export default { ...shared, ...operations, errors, excel, mail };
