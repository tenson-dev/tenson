import { randomBytes } from "node:crypto";

import { GenericContainer, type StartedTestContainer, Wait } from "testcontainers";

import {
  createS3ObjectStorageClient,
  type ObjectStorageClient,
  type ObjectStorageConfig,
} from "../../src/modules/storage";

const RUSTFS_PORT = 9000;
const RUSTFS_ACCESS_KEY = "rustfstestadmin";
const RUSTFS_SECRET_KEY = "rustfstestadmin_secret";

export interface RustFsTestContainer {
  readonly container: StartedTestContainer;
  readonly config: ObjectStorageConfig;
  readonly storage: ObjectStorageClient;
  readonly stop: () => Promise<void>;
}

/**
 * Starts an isolated RustFS S3-compatible container with a fresh private bucket for integration tests.
 */
export async function startRustFsTestContainer(): Promise<RustFsTestContainer> {
  const bucket = `test-uploads-${randomBytes(4).toString("hex")}`;
  const container = await new GenericContainer("rustfs/rustfs:latest")
    .withExposedPorts(RUSTFS_PORT)
    .withEnvironment({
      RUSTFS_VOLUMES: "/data",
      RUSTFS_ADDRESS: `0.0.0.0:${RUSTFS_PORT}`,
      RUSTFS_ACCESS_KEY,
      RUSTFS_SECRET_KEY,
    })
    .withTmpFs({ "/data": "rw,mode=1777" })
    .withWaitStrategy(Wait.forHttp("/health", RUSTFS_PORT).forStatusCode(200))
    .start();

  const endpoint = `http://${container.getHost()}:${container.getMappedPort(RUSTFS_PORT)}`;
  const config: ObjectStorageConfig = {
    endpoint,
    region: "us-east-1",
    bucket,
    accessKey: RUSTFS_ACCESS_KEY,
    secretKey: RUSTFS_SECRET_KEY,
    forcePathStyle: true,
  };
  const storage = createS3ObjectStorageClient(config);

  try {
    await storage.ensureBucketExists();
  } catch (error) {
    storage.close();
    await container.stop().catch(() => undefined);
    throw error;
  }

  return {
    container,
    config,
    storage,
    async stop() {
      storage.close();
      await container.stop().catch(() => undefined);
    },
  };
}
