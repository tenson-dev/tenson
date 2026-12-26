import { createFieldCryptoKeyRing, encryptField } from "@tenson/db";
import { describe, expect, it, vi } from "vitest";

import {
  publicObservabilitySettings,
  resolveEffectiveObservers,
  saveObservabilitySettings,
} from "../../../src/modules/agent/observability/config";
import {
  loadAgentAutomationPolicy,
  loadAgentEvaluationPolicy,
  loadAgentMediaPolicy,
  loadAgentRunPolicy,
  loadMeteringEnforcementMode,
} from "../../../src/modules/agent/policy/settings";
import type { ConfigValues } from "../../../src/modules/configs/values";
import { createSettingsReader } from "../../../src/modules/settings/reader";

const testKeyRing = createFieldCryptoKeyRing({
  primaryKeyHex: "07".repeat(32),
});

function createStubConfigValues(store: Record<string, string>) {
  const toRow = (key: string) =>
    store[key] !== undefined ? { configKey: key, configValue: store[key] } : null;
  const queryValues = vi.fn(async (keys: readonly string[]) => {
    const map = new Map<string, { configKey: string; configValue: string }>();
    for (const key of keys) {
      const row = toRow(key);
      if (row) map.set(key, row);
    }
    return map;
  });
  const getByKey = vi.fn(async (key: string) => toRow(key));
  const configValues = {
    queryValues,
    queryValue: vi.fn(async (key: string) => toRow(key)),
    getByKey,
  } as unknown as ConfigValues;
  return { configValues, queryValues, getByKey };
}

describe("Agent policy batch loading", () => {
  it("loads all run/memory settings in a single batch query and applies overrides", async () => {
    const { configValues, queryValues } = createStubConfigValues({
      "agent.chatEnabled": "false",
      "agent.runDeadlineSeconds": "90",
      "agent.approvalTimeoutMinutes": "15",
      "agent.memory.recallTopK": "12",
      "agent.memory.minScorePercent": "45",
      "agent.memory.maxItemsPerOwner": "150",
    });
    const settings = createSettingsReader(configValues);

    const policy = await loadAgentRunPolicy(settings);

    expect(queryValues).toHaveBeenCalledTimes(1);
    expect(policy.chatEnabled).toBe(false);
    expect(policy.runtime.runDeadlineMs).toBe(90_000);
    expect(policy.runtime.approvalTimeoutMinutes).toBe(15);
    expect(policy.memory.recallTopK).toBe(12);
    expect(policy.memory.minScore).toBe(0.45);
    expect(policy.memory.maxItemsPerOwner).toBe(150);
  });

  it("loads media, automation, evaluation, and metering enforcement policies with defaults and overrides", async () => {
    const { configValues } = createStubConfigValues({
      "agent.attachment.maxFilesPerMessage": "8",
      "agent.dictation.maxSizeMb": "12",
      "agent.automation.maxPerUser": "40",
      "agent.evaluation.passThresholdPercent": "75",
      "agent.evaluation.extraCriteria": "Always cite the record ID.",
      "agent.metering.enforcementMode": "observe",
    });
    const settings = createSettingsReader(configValues);

    const media = await loadAgentMediaPolicy(settings);
    const automation = await loadAgentAutomationPolicy(settings);
    const evaluation = await loadAgentEvaluationPolicy(settings);
    const enforcementMode = await loadMeteringEnforcementMode(settings);

    expect(media.maxFilesPerMessage).toBe(8);
    expect(media.dictationMaxBytes).toBe(12 * 1024 * 1024);
    expect(automation.maxPerUser).toBe(40);
    expect(evaluation.passThreshold).toBe(0.75);
    expect(evaluation.judge.extraCriteria).toBe("Always cite the record ID.");
    expect(enforcementMode).toBe("observe");
  });
});

describe("Agent observability configuration invariants", () => {
  it("falls back to env observers only when no DB row exists and prefers DB once saved", () => {
    const envObservers = {
      phoenix: { url: "https://env-phoenix.example.com", authorization: "Bearer env-px" },
    };

    expect(resolveEffectiveObservers(undefined, testKeyRing, envObservers)).toEqual(envObservers);
    expect(publicObservabilitySettings(undefined, envObservers).envFallback).toEqual({
      phoenix: true,
      langfuse: false,
    });

    const disabledRow = {
      id: 1,
      phoenixEnabled: false,
      phoenixEndpoint: "",
      phoenixApiKeyEncrypted: null,
      langfuseEnabled: false,
      langfuseBaseUrl: "",
      langfusePublicKey: "",
      langfuseSecretKeyEncrypted: null,
      configVersion: 2,
      updatedAt: new Date(),
    };
    expect(resolveEffectiveObservers(disabledRow, testKeyRing, envObservers)).toEqual({});
    expect(publicObservabilitySettings(disabledRow, envObservers).envFallback).toEqual({
      phoenix: false,
      langfuse: false,
    });

    const enabledRow = {
      ...disabledRow,
      phoenixEnabled: true,
      phoenixEndpoint: "https://db-phoenix.example.com/v1/traces",
      phoenixApiKeyEncrypted: encryptField("db-px-key", testKeyRing, {
        table: "agent_observability_config",
        column: "phoenix_api_key_encrypted",
        recordId: "1",
      }),
      langfuseEnabled: true,
      langfuseBaseUrl: "https://db-langfuse.example.com/",
      langfusePublicKey: "pk-db",
      langfuseSecretKeyEncrypted: encryptField("sk-db", testKeyRing, {
        table: "agent_observability_config",
        column: "langfuse_secret_key_encrypted",
        recordId: "1",
      }),
    };
    expect(resolveEffectiveObservers(enabledRow, testKeyRing, envObservers)).toEqual({
      phoenix: {
        url: "https://db-phoenix.example.com",
        authorization: "Bearer db-px-key",
      },
      langfuse: {
        url: "https://db-langfuse.example.com",
        authorization: `Basic ${Buffer.from("pk-db:sk-db").toString("base64")}`,
      },
    });
  });

  it("rejects non-HTTPS collector URLs outside observerAllowedHosts and blocks retained-key redirection", async () => {
    const existingRow = {
      id: 1,
      phoenixEnabled: true,
      phoenixEndpoint: "https://phoenix-a.example.com",
      phoenixApiKeyEncrypted: encryptField("secret-a", testKeyRing, {
        table: "agent_observability_config",
        column: "phoenix_api_key_encrypted",
        recordId: "1",
      }),
      langfuseEnabled: false,
      langfuseBaseUrl: "",
      langfusePublicKey: "",
      langfuseSecretKeyEncrypted: null,
      configVersion: 1,
      updatedAt: new Date(),
    };

    const db = {
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          select: () => ({
            from: () => ({
              where: () => ({
                for: async () => [existingRow],
              }),
            }),
          }),
        }),
      ),
    } as never;

    await expect(
      saveObservabilitySettings(
        { db, fieldCryptoKeyRing: testKeyRing },
        { observerAllowedHosts: [] },
        {
          phoenixEnabled: true,
          phoenixEndpoint: "http://phoenix.internal:6006",
          langfuseEnabled: false,
          langfuseBaseUrl: "",
          langfusePublicKey: "",
        },
      ),
    ).rejects.toThrow();

    await expect(
      saveObservabilitySettings(
        { db, fieldCryptoKeyRing: testKeyRing },
        { observerAllowedHosts: ["phoenix-b.internal"] },
        {
          phoenixEnabled: false,
          phoenixEndpoint: "http://phoenix-b.internal:6006",
          // Omitting phoenixApiKey while changing endpoint with a stored key must fail.
          langfuseEnabled: false,
          langfuseBaseUrl: "",
          langfusePublicKey: "",
        },
      ),
    ).rejects.toThrow();
  });
});
