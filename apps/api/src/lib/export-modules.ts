import { createUserExportDefinition, userExportEndpoint } from "../modules/users/export";

// 静态文档只读取端点，HTTP 和独立 Worker 再用各自的数据库连接装配查询。
export const exportModules = [
  { endpoint: userExportEndpoint, createDefinition: createUserExportDefinition },
];
