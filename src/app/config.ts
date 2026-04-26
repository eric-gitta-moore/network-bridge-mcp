import { tmpdir } from "node:os";
import { join } from "node:path";

import { Command, CommanderError } from "commander";

import type { BridgeConfig, LogFormat, LogLevel } from "./types.js";

/** 命令行程序名称，用于 help 和 version 输出。 */
export const CLI_NAME = "network-bridge-mcp";

/** 命令行程序版本，保持和 package.json 版本一致。 */
export const CLI_VERSION = "0.1.0";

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

/** Commander 解析出的原始 CLI 参数。 */
export interface CliOptions {
  /** HTTP 服务监听地址。 */
  host?: string;
  /** HTTP 服务监听端口。 */
  port?: string;
  /** Streamable HTTP MCP endpoint 路径。 */
  endpoint?: string;
  /** 工具默认请求超时时间。 */
  defaultTimeoutMs?: string;
  /** 工具允许设置的最大请求超时时间。 */
  maxTimeoutMs?: string;
  /** 单个异步下载 artifact 允许保存的最大字节数。 */
  maxArtifactBytes?: string;
  /** artifact 临时目录允许占用的最大磁盘字节数。 */
  maxArtifactDirBytes?: string;
  /** web_read_artifact 默认读取分块大小。 */
  defaultReadChunkBytes?: string;
  /** web_read_artifact 单次读取分块大小上限。 */
  maxReadChunkBytes?: string;
  /** artifact 文件保存目录。 */
  artifactDir?: string;
  /** artifact 和终态下载任务的保留时间。 */
  artifactTtlMs?: string;
  /** 当前进程内保留的 artifact 和下载任务数量上限。 */
  maxArtifacts?: string;
  /** 出站 HTTP 请求使用的代理地址。 */
  proxyUrl?: string;
  /** 逗号分隔的代理绕过规则。 */
  noProxy?: string;
  /** Commander 会把 --no-proxy <hosts> 映射为 proxy 字段，这里用于兼容既有参数名。 */
  proxy?: string | boolean;
  /** 结构化日志输出等级。 */
  logLevel?: string;
  /** 结构化日志输出格式。 */
  logFormat?: string;
  /** 日志文件路径。 */
  logFile?: string;
  /** 是否允许日志输出敏感字段。 */
  logSensitive?: boolean;
}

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
export function resolveProxyUrl(values: CliOptions, env: NodeJS.ProcessEnv): string | undefined {
  return firstNonEmpty(
    values.proxyUrl,
    env.MCP_BRIDGE_PROXY_URL,
    env.HTTPS_PROXY,
    env.https_proxy,
    env.HTTP_PROXY,
    env.http_proxy,
    env.ALL_PROXY,
    env.all_proxy
  );
}

/** 创建 CLI 参数解析器，集中维护 help 文案和选项定义。 */
export function createConfigCommand(): Command {
  return new Command()
    .name(CLI_NAME)
    .description("Streamable HTTP MCP 服务，用于通过受控工具桥接网络请求和下载 artifact。")
    .version(CLI_VERSION, "-v, --version", "打印版本号。")
    .helpOption("-h, --help", "打印帮助信息。")
    .allowExcessArguments(false)
    .option("--host <host>", `HTTP 服务监听地址，默认 ${DEFAULT_HOST}。`)
    .option("--port <number>", `HTTP 服务监听端口，默认 ${DEFAULT_PORT}。`)
    .option("--endpoint <path>", `Streamable HTTP MCP endpoint 路径，默认 ${DEFAULT_ENDPOINT}。`)
    .option("--default-timeout-ms <number>", `网络请求默认超时时间，默认 ${DEFAULT_TIMEOUT_MS}。`)
    .option("--max-timeout-ms <number>", `网络请求超时时间上限，默认 ${DEFAULT_MAX_TIMEOUT_MS}。`)
    .option("--max-artifact-bytes <number>", `异步下载单个 artifact 最大字节数，默认 ${DEFAULT_MAX_ARTIFACT_BYTES}。`)
    .option("--max-artifact-dir-bytes <number>", `artifact 缓存目录最大字节数，默认 ${DEFAULT_MAX_ARTIFACT_DIR_BYTES}。`)
    .option("--default-read-chunk-bytes <number>", `web_read_artifact 默认读取分块大小，默认 ${DEFAULT_READ_CHUNK_BYTES}。`)
    .option("--max-read-chunk-bytes <number>", `web_read_artifact 单次读取分块上限，默认 ${DEFAULT_MAX_READ_CHUNK_BYTES}。`)
    .option("--artifact-dir <path>", "artifact 文件保存目录。")
    .option("--artifact-ttl-ms <number>", `artifact 缓存过期时间，默认 ${DEFAULT_ARTIFACT_TTL_MS}。`)
    .option("--max-artifacts <number>", `内存索引保留的 artifact 和下载任务数量上限，默认 ${DEFAULT_MAX_ARTIFACTS}。`)
    .option("--proxy-url <url>", "出站 HTTP(S) 请求使用的代理地址。")
    .option("--no-proxy <hosts>", `不走代理的 host 列表，逗号分隔，默认 ${DEFAULT_NO_PROXY}。`)
    .option("--log-level <level>", `日志等级：${LOG_LEVELS.join("/")}，默认 ${DEFAULT_LOG_LEVEL}。`)
    .option("--log-format <format>", `日志格式：${LOG_FORMATS.join("/")}，默认 ${DEFAULT_LOG_FORMAT}。`)
    .option("--log-file <path>", "日志文件路径；不传时输出到 stderr。")
    .option("--log-sensitive", "允许日志输出敏感字段，仅建议本地调试使用。")
    .exitOverride();
}

/** 解析 CLI 参数；help、version 和用法错误会以 CommanderError 形式抛出。 */
export function parseCliOptions(argv = process.argv.slice(2)): CliOptions {
  const command = createConfigCommand();
  command.parse(argv, { from: "user" });
  return command.opts<CliOptions>();
}

/** 判断错误是否来自 Commander 的主动退出流程。 */
export function isCliExitError(error: unknown): error is CommanderError {
  return error instanceof CommanderError;
}

/** 从 CLI 参数和环境变量加载 bridge 配置。 */
export function loadConfig(argv = process.argv.slice(2), env = process.env): BridgeConfig {
  const values = parseCliOptions(argv);

  const host = values.host ?? env.MCP_BRIDGE_HOST ?? DEFAULT_HOST;
  const port = parseInteger(values.port ?? env.MCP_BRIDGE_PORT, DEFAULT_PORT, 1);
  const endpoint = normalizeEndpoint(values.endpoint ?? env.MCP_BRIDGE_ENDPOINT ?? DEFAULT_ENDPOINT);
  const maxTimeoutMs = parseInteger(values.maxTimeoutMs ?? env.MCP_BRIDGE_MAX_TIMEOUT_MS, DEFAULT_MAX_TIMEOUT_MS, 1);

  return {
    host,
    port,
    endpoint,
    defaultTimeoutMs: Math.min(
      parseInteger(values.defaultTimeoutMs ?? env.MCP_BRIDGE_DEFAULT_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 1),
      maxTimeoutMs
    ),
    maxTimeoutMs,
    maxArtifactBytes: parseInteger(values.maxArtifactBytes ?? env.MCP_BRIDGE_MAX_ARTIFACT_BYTES, DEFAULT_MAX_ARTIFACT_BYTES, 1),
    maxArtifactDirBytes: parseInteger(
      values.maxArtifactDirBytes ?? env.MCP_BRIDGE_MAX_ARTIFACT_DIR_BYTES,
      DEFAULT_MAX_ARTIFACT_DIR_BYTES,
      1
    ),
    defaultReadChunkBytes: parseInteger(
      values.defaultReadChunkBytes ?? env.MCP_BRIDGE_DEFAULT_READ_CHUNK_BYTES,
      DEFAULT_READ_CHUNK_BYTES,
      1
    ),
    maxReadChunkBytes: parseInteger(
      values.maxReadChunkBytes ?? env.MCP_BRIDGE_MAX_READ_CHUNK_BYTES,
      DEFAULT_MAX_READ_CHUNK_BYTES,
      1
    ),
    artifactDir: values.artifactDir ?? env.MCP_BRIDGE_ARTIFACT_DIR ?? join(tmpdir(), "network-bridge-mcp-artifacts"),
    artifactTtlMs: parseInteger(values.artifactTtlMs ?? env.MCP_BRIDGE_ARTIFACT_TTL_MS, DEFAULT_ARTIFACT_TTL_MS, 1),
    maxArtifacts: parseInteger(values.maxArtifacts ?? env.MCP_BRIDGE_MAX_ARTIFACTS, DEFAULT_MAX_ARTIFACTS, 1),
    proxyUrl: resolveProxyUrl(values, env),
    noProxy:
      firstNonEmpty(
        values.noProxy,
        typeof values.proxy === "string" ? values.proxy : undefined,
        env.MCP_BRIDGE_NO_PROXY,
        env.NO_PROXY,
        env.no_proxy
      ) ?? DEFAULT_NO_PROXY,
    logLevel: parseLogLevel(values.logLevel ?? env.MCP_BRIDGE_LOG_LEVEL),
    logFormat: parseLogFormat(values.logFormat ?? env.MCP_BRIDGE_LOG_FORMAT),
    logFile: firstNonEmpty(values.logFile, env.MCP_BRIDGE_LOG_FILE),
    logSensitive: parseBoolean(values.logSensitive ?? env.MCP_BRIDGE_LOG_SENSITIVE, false)
  };
}
