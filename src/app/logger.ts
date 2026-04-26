import pino, { type DestinationStream, type Logger, type LoggerOptions } from "pino";

import type { BridgeConfig } from "./types.js";

/** bridge 内部统一使用的 Pino logger 类型。 */
export type BridgeLogger = Logger;

/** 日志中用于替换敏感字段的固定占位符。 */
export const REDACTED_LOG_VALUE = "[已隐藏]";

/** 写入日志 base 字段的服务名。 */
export const LOGGER_SERVICE_NAME = "network-bridge-mcp";

/** 写入日志 base 字段的服务版本。 */
export const LOGGER_SERVICE_VERSION = "0.1.0";

/** 默认不直接记录到日志的请求体相关工具入参。 */
export const BODY_ARGUMENT_KEYS = new Set(["bodyText", "bodyBase64", "json"]);

/** 默认需要脱敏的 header 名称，比较时统一使用小写。 */
export const SENSITIVE_HEADER_NAMES = new Set(["authorization", "cookie", "set-cookie", "proxy-authorization"]);

/** 创建 logger 时可传入的测试替代输出目标。 */
export interface CreateBridgeLoggerOptions {
  /** 测试或嵌入场景提供的 Pino 输出流。 */
  destination?: DestinationStream;
}

/** 启动阶段打印的核心运行配置字段。 */
export interface RuntimeConfigLogFields {
  /** MCP HTTP 服务监听地址。 */
  endpointUrl: string;
  /** artifact 临时目录。 */
  artifactDir: string;
  /** artifact 存活时间。 */
  artifactTtlMs: number;
  /** 单个异步下载 artifact 最大字节数。 */
  maxArtifactBytes: number;
  /** artifact 目录最大占用字节数。 */
  maxArtifactDirBytes: number;
  /** 默认 artifact 读取分块字节数。 */
  defaultReadChunkBytes: number;
  /** artifact 读取分块最大字节数。 */
  maxReadChunkBytes: number;
  /** 是否配置了出站代理。 */
  proxyEnabled: boolean;
  /** 脱敏后的代理地址。 */
  proxyUrl?: string;
  /** 代理绕过规则。 */
  noProxy: string;
  /** 当前日志等级。 */
  logLevel: BridgeConfig["logLevel"];
  /** 当前日志格式。 */
  logFormat: BridgeConfig["logFormat"];
  /** 日志文件路径。 */
  logFile?: string;
  /** 是否允许日志输出敏感字段。 */
  logSensitive: boolean;
}

/** 判断日志入参是否是普通对象。 */
export function isPlainLogObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 获取 URL 对应的协议类型，无法解析时返回 unknown。 */
export function protocolTypeFromUrl(url: string | undefined): string {
  if (!url) {
    return "direct";
  }

  try {
    return new URL(url).protocol.replace(":", "") || "unknown";
  } catch {
    return "unknown";
  }
}

/** 对日志中的普通 URL 做脱敏，默认移除 query、hash 和账号密码。 */
export function redactUrlForLog(url: string, logSensitive: boolean): string {
  if (logSensitive) {
    return url;
  }

  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url;
  }
}

/** 对日志中的代理地址做脱敏，默认隐藏账号密码、query 和 hash。 */
export function redactProxyUrlForLog(proxyUrl: string | undefined, logSensitive: boolean): string | undefined {
  if (!proxyUrl) {
    return undefined;
  }

  return redactUrlForLog(proxyUrl, logSensitive);
}

/** 对日志中的 header 做脱敏，默认隐藏认证和 Cookie 类 header。 */
export function redactHeadersForLog(
  headers: Record<string, string> | undefined,
  logSensitive: boolean
): Record<string, string> | undefined {
  if (!headers) {
    return undefined;
  }

  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    result[name] = !logSensitive && SENSITIVE_HEADER_NAMES.has(name.toLowerCase()) ? REDACTED_LOG_VALUE : value;
  }

  return result;
}

/** 对工具调用参数做日志脱敏，避免默认输出请求体和敏感 header。 */
export function sanitizeToolArgumentsForLog(
  args: Record<string, unknown>,
  logSensitive: boolean
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (!logSensitive && BODY_ARGUMENT_KEYS.has(key)) {
      result[key] = REDACTED_LOG_VALUE;
      continue;
    }

    if (key === "url" && typeof value === "string") {
      result[key] = redactUrlForLog(value, logSensitive);
      continue;
    }

    if (key === "headers" && isPlainLogObject(value)) {
      result[key] = redactHeadersForLog(value as Record<string, string>, logSensitive);
      continue;
    }

    result[key] = value;
  }

  return result;
}

/** 把未知错误转换成适合写入日志的精简结构。 */
export function sanitizeErrorForLog(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      code: "code" in error ? error.code : undefined
    };
  }

  return {
    message: String(error)
  };
}

/** 构造启动阶段用于日志输出的配置摘要。 */
export function buildRuntimeConfigLogFields(config: BridgeConfig, endpointUrl: string): RuntimeConfigLogFields {
  return {
    endpointUrl,
    artifactDir: config.artifactDir,
    artifactTtlMs: config.artifactTtlMs,
    maxArtifactBytes: config.maxArtifactBytes,
    maxArtifactDirBytes: config.maxArtifactDirBytes,
    defaultReadChunkBytes: config.defaultReadChunkBytes,
    maxReadChunkBytes: config.maxReadChunkBytes,
    proxyEnabled: Boolean(config.proxyUrl),
    proxyUrl: redactProxyUrlForLog(config.proxyUrl, config.logSensitive),
    noProxy: config.noProxy,
    logLevel: config.logLevel,
    logFormat: config.logFormat,
    logFile: config.logFile,
    logSensitive: config.logSensitive
  };
}

/** 创建 Pino 配置，统一服务名、版本和兜底脱敏规则。 */
export function createLoggerOptions(config: BridgeConfig): LoggerOptions {
  return {
    level: config.logLevel,
    base: {
      service: LOGGER_SERVICE_NAME,
      version: LOGGER_SERVICE_VERSION
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: config.logSensitive
      ? undefined
      : {
          paths: [
            "headers.authorization",
            "headers.cookie",
            "headers.set-cookie",
            "headers.proxy-authorization",
            "requestHeaders.authorization",
            "requestHeaders.cookie",
            "requestHeaders.set-cookie",
            "requestHeaders.proxy-authorization",
            "proxyUrl"
          ],
          censor: REDACTED_LOG_VALUE
        }
  };
}

/** 创建默认静默 logger，方便单测和未显式注入 logger 的对象保持无输出。 */
export function createSilentLogger(): BridgeLogger {
  return pino({ enabled: false });
}

/** 创建 bridge 运行时 logger，默认写 stderr，必要时写文件。 */
export function createBridgeLogger(config: BridgeConfig, options: CreateBridgeLoggerOptions = {}): BridgeLogger {
  const loggerOptions = createLoggerOptions(config);
  if (options.destination) {
    return pino(loggerOptions, options.destination);
  }

  if (config.logFormat === "pretty") {
    return pino(
      loggerOptions,
      pino.transport({
        target: "pino-pretty",
        options: {
          colorize: !config.logFile && process.stderr.isTTY,
          destination: config.logFile ?? 2,
          ignore: "pid,hostname",
          translateTime: "SYS:standard"
        }
      })
    );
  }

  return pino(
    loggerOptions,
    pino.destination({
      dest: config.logFile ?? 2,
      mkdir: Boolean(config.logFile),
      sync: false
    })
  );
}
