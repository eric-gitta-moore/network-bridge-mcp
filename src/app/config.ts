import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { BridgeConfig, LogFormat, LogLevel } from "./types.js";

/** 默认本地监听地址，用于避免意外暴露到局域网。 */
export const DEFAULT_HOST = "127.0.0.1";

/** MCP endpoint 默认使用的 Streamable HTTP 端口。 */
export const DEFAULT_PORT = 8765;

/** 默认 MCP endpoint 路径。 */
export const DEFAULT_ENDPOINT = "/mcp";

/** 异步下载任务默认允许保存的最大 artifact 字节数。 */
export const DEFAULT_MAX_ARTIFACT_BYTES = 1024 * 1024 * 1024;

/** artifact 目录默认允许占用的最大磁盘字节数。 */
export const DEFAULT_MAX_ARTIFACT_DIR_BYTES = 5 * 1024 * 1024 * 1024;

/** web_read_artifact 默认返回的分块字节数。 */
export const DEFAULT_READ_CHUNK_BYTES = 1024 * 1024;

/** web_read_artifact 返回分块的默认硬上限字节数。 */
export const DEFAULT_MAX_READ_CHUNK_BYTES = 10 * 1024 * 1024;

/** 出站请求默认超时时间。 */
export const DEFAULT_TIMEOUT_MS = 60_000;

/** 出站请求默认超时时间硬上限。 */
export const DEFAULT_MAX_TIMEOUT_MS = 300_000;

/** artifact 默认存活时间。 */
export const DEFAULT_ARTIFACT_TTL_MS = 60 * 60 * 1000;

/** 本地 artifact store 默认保留的 artifact 数量上限。 */
export const DEFAULT_MAX_ARTIFACTS = 128;

/** 默认不走代理的本机地址，避免本地测试服务被转发给外部代理。 */
export const DEFAULT_NO_PROXY = "localhost,127.0.0.1,::1";

/** 默认日志等级，本地启动时能看到关键生命周期事件。 */
export const DEFAULT_LOG_LEVEL: LogLevel = "info";

/** 默认日志格式，便于本地终端直接阅读。 */
export const DEFAULT_LOG_FORMAT: LogFormat = "pretty";

/** 支持的日志等级集合。 */
export const LOG_LEVELS = ["silent", "error", "warn", "info", "debug", "trace"] as const;

/** 支持的日志格式集合。 */
export const LOG_FORMATS = ["json", "pretty"] as const;

/** 解析带最小值约束的整数配置。 */
export function parseInteger(value: string | undefined, defaultValue: number, minimum: number): number {
  if (!value) {
    return defaultValue;
  }

  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < minimum) {
    return defaultValue;
  }

  return parsed;
}

/** 解析布尔配置，允许常见的 CLI 和环境变量写法。 */
export function parseBoolean(value: string | boolean | undefined, defaultValue: boolean): boolean {
  if (value === undefined) {
    return defaultValue;
  }

  if (typeof value === "boolean") {
    return value;
  }

  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "n", "off"].includes(normalized)) {
    return false;
  }

  return defaultValue;
}

/** 解析日志等级，非法值回退到默认等级。 */
export function parseLogLevel(value: string | undefined, defaultValue: LogLevel = DEFAULT_LOG_LEVEL): LogLevel {
  if (!value) {
    return defaultValue;
  }

  return LOG_LEVELS.includes(value as LogLevel) ? (value as LogLevel) : defaultValue;
}

/** 解析日志格式，非法值回退到默认格式。 */
export function parseLogFormat(value: string | undefined, defaultValue: LogFormat = DEFAULT_LOG_FORMAT): LogFormat {
  if (!value) {
    return defaultValue;
  }

  return LOG_FORMATS.includes(value as LogFormat) ? (value as LogFormat) : defaultValue;
}

/** 规范化 endpoint 路径，让 HTTP 路由匹配保持可预期。 */
export function normalizeEndpoint(endpoint: string): string {
  if (!endpoint.startsWith("/")) {
    return `/${endpoint}`;
  }

  return endpoint;
}

/** 返回第一个非空字符串配置值。 */
export function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  return values.find((value) => value !== undefined && value.trim() !== "");
}

/** 从 bridge 显式配置和常见代理环境变量中解析代理地址。 */
export function resolveProxyUrl(values: Record<string, string | boolean | undefined>, env: NodeJS.ProcessEnv): string | undefined {
  return firstNonEmpty(
    values["proxy-url"] as string | undefined,
    env.MCP_BRIDGE_PROXY_URL,
    env.HTTPS_PROXY,
    env.https_proxy,
    env.HTTP_PROXY,
    env.http_proxy,
    env.ALL_PROXY,
    env.all_proxy
  );
}

/** 从 CLI 参数和环境变量加载 bridge 配置。 */
export function loadConfig(argv = process.argv.slice(2), env = process.env): BridgeConfig {
  const { values } = parseArgs({
    args: argv,
    options: {
      host: { type: "string" },
      port: { type: "string" },
      endpoint: { type: "string" },
      "default-timeout-ms": { type: "string" },
      "max-timeout-ms": { type: "string" },
      "max-artifact-bytes": { type: "string" },
      "max-artifact-dir-bytes": { type: "string" },
      "default-read-chunk-bytes": { type: "string" },
      "max-read-chunk-bytes": { type: "string" },
      "artifact-dir": { type: "string" },
      "artifact-ttl-ms": { type: "string" },
      "max-artifacts": { type: "string" },
      "proxy-url": { type: "string" },
      "no-proxy": { type: "string" },
      "log-level": { type: "string" },
      "log-format": { type: "string" },
      "log-file": { type: "string" },
      "log-sensitive": { type: "boolean" }
    },
    strict: true
  });

  const host = values.host ?? env.MCP_BRIDGE_HOST ?? DEFAULT_HOST;
  const port = parseInteger(values.port ?? env.MCP_BRIDGE_PORT, DEFAULT_PORT, 1);
  const endpoint = normalizeEndpoint(values.endpoint ?? env.MCP_BRIDGE_ENDPOINT ?? DEFAULT_ENDPOINT);
  const maxTimeoutMs = parseInteger(values["max-timeout-ms"] ?? env.MCP_BRIDGE_MAX_TIMEOUT_MS, DEFAULT_MAX_TIMEOUT_MS, 1);

  return {
    host,
    port,
    endpoint,
    defaultTimeoutMs: Math.min(
      parseInteger(values["default-timeout-ms"] ?? env.MCP_BRIDGE_DEFAULT_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 1),
      maxTimeoutMs
    ),
    maxTimeoutMs,
    maxArtifactBytes: parseInteger(
      values["max-artifact-bytes"] ?? env.MCP_BRIDGE_MAX_ARTIFACT_BYTES,
      DEFAULT_MAX_ARTIFACT_BYTES,
      1
    ),
    maxArtifactDirBytes: parseInteger(
      values["max-artifact-dir-bytes"] ?? env.MCP_BRIDGE_MAX_ARTIFACT_DIR_BYTES,
      DEFAULT_MAX_ARTIFACT_DIR_BYTES,
      1
    ),
    defaultReadChunkBytes: parseInteger(
      values["default-read-chunk-bytes"] ?? env.MCP_BRIDGE_DEFAULT_READ_CHUNK_BYTES,
      DEFAULT_READ_CHUNK_BYTES,
      1
    ),
    maxReadChunkBytes: parseInteger(
      values["max-read-chunk-bytes"] ?? env.MCP_BRIDGE_MAX_READ_CHUNK_BYTES,
      DEFAULT_MAX_READ_CHUNK_BYTES,
      1
    ),
    artifactDir: values["artifact-dir"] ?? env.MCP_BRIDGE_ARTIFACT_DIR ?? join(tmpdir(), "mcp-network-bridge-artifacts"),
    artifactTtlMs: parseInteger(values["artifact-ttl-ms"] ?? env.MCP_BRIDGE_ARTIFACT_TTL_MS, DEFAULT_ARTIFACT_TTL_MS, 1),
    maxArtifacts: parseInteger(values["max-artifacts"] ?? env.MCP_BRIDGE_MAX_ARTIFACTS, DEFAULT_MAX_ARTIFACTS, 1),
    proxyUrl: resolveProxyUrl(values, env),
    noProxy: firstNonEmpty(values["no-proxy"], env.MCP_BRIDGE_NO_PROXY, env.NO_PROXY, env.no_proxy) ?? DEFAULT_NO_PROXY,
    logLevel: parseLogLevel(values["log-level"] ?? env.MCP_BRIDGE_LOG_LEVEL),
    logFormat: parseLogFormat(values["log-format"] ?? env.MCP_BRIDGE_LOG_FORMAT),
    logFile: firstNonEmpty(values["log-file"], env.MCP_BRIDGE_LOG_FILE),
    logSensitive: parseBoolean(values["log-sensitive"] ?? env.MCP_BRIDGE_LOG_SENSITIVE, false)
  };
}
