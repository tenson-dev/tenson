import { USER_STATUS_VALUES } from "@tenson/shared";

import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  positiveIntFilter,
  stringFilter,
} from "../table/table-search";

export const usersTableSearch = defineTableSearch({
  sortBy: ["name", "username", "createdAt"],
  defaultSortBy: "createdAt",
  columnFilters: ["status"],
  filters: {
    keyword: stringFilter,
    phone: stringFilter,
    deptId: positiveIntFilter,
    status: enumFilter(USER_STATUS_VALUES),
    startAt: isoDateFilter,
    endAt: isoDateFilter,
    endBefore: isoDateFilter,
  },
});
