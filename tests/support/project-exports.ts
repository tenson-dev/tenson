// The test HTTP host and the Admin projection test share the same wire example.
// Neither production application depends on the other application's implementation.
export const projectJob = {
  bizType: "projects",
  status: "completed",
  totalRows: 201,
  errorCode: null,
  errorMessage: null,
} as const;

export const projectNames = {
  "zh-CN": "项目列表",
  "en-US": "Project list",
  "ja-JP": "プロジェクト一覧",
};
