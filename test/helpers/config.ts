import { join } from "node:path";

import {
  DEFAULT_ARTIFACT_TTL_MS,
  DEFAULT_LOG_FORMAT,
  DEFAULT_LOG_LEVEL,
  DEFAULT_MAX_ARTIFACTS,
  DEFAULT_MAX_ARTIFACT_BYTES,
  DEFAULT_MAX_ARTIFACT_DIR_BYTES,
  DEFAULT_MAX_READ_CHUNK_BYTES,
  DEFAULT_MAX_TIMEOUT_MS,
  DEFAULT_NO_PROXY,
  DEFAULT_READ_CHUNK_BYTES,
  DEFAULT_TIMEOUT_MS
} from "../../src/app/config.js";
import type { BridgeConfig } from "../../src/app/types.js";

/** 构造测试用 bridge 配置，允许按需覆盖单个字段。 */
export function createTestConfig(overrides: Partial<BridgeConfig> = {}): BridgeConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    endpoint: "/mcp",
    defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
    maxTimeoutMs: DEFAULT_MAX_TIMEOUT_MS,
    maxArtifactBytes: DEFAULT_MAX_ARTIFACT_BYTES,
    maxArtifactDirBytes: DEFAULT_MAX_ARTIFACT_DIR_BYTES,
    defaultReadChunkBytes: DEFAULT_READ_CHUNK_BYTES,
    maxReadChunkBytes: DEFAULT_MAX_READ_CHUNK_BYTES,
    artifactDir: join(process.cwd(), ".test-artifacts"),
    artifactTtlMs: DEFAULT_ARTIFACT_TTL_MS,
    maxArtifacts: DEFAULT_MAX_ARTIFACTS,
    noProxy: DEFAULT_NO_PROXY,
    logLevel: DEFAULT_LOG_LEVEL,
    logFormat: DEFAULT_LOG_FORMAT,
    logSensitive: false,
    ...overrides
  };
}
