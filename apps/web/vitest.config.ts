import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    // 文档与搜索用例分别启动 Fumadocs，串行执行以免同时写入同一份 MDX 索引。
    fileParallelism: false,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/{architecture,docs,search}/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "build",
          include: ["tests/build/**/*.test.ts"],
        },
      },
    ],
  },
});
