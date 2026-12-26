import { WEBHOOK_DELIVERY_STATUSES } from "@tenson/shared";

import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  positiveIntFilter,
  stringFilter,
} from "../../../lib/table/table-search";

const TAB_VALUES = ["subscriptions", "deliveries"] as const;

export const webhooksTableSearch = defineTableSearch({
  sortBy: [] as const,
  columnFilters: ["subscriptionId", "status", "eventType"],
  filters: {
    tab: enumFilter(TAB_VALUES),
    keyword: stringFilter,
    subscriptionId: positiveIntFilter,
    eventType: stringFilter,
    createdFrom: isoDateFilter,
    createdTo: isoDateFilter,
    status: enumFilter(WEBHOOK_DELIVERY_STATUSES),
  },
});
