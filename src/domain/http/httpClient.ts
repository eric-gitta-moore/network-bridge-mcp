import { fetch as undiciFetch, ProxyAgent, Socks5ProxyAgent, type Dispatcher } from "undici";

import { BridgeError, toRequestTimeoutError } from "../../app/errors.js";
import {
  protocolTypeFromUrl,
  redactProxyUrlForLog,
  redactUrlForLog,
  sanitizeErrorForLog,
  type BridgeLogger
} from "../../app/logger.js";
import type { BridgeConfig } from "../../app/types.js";
import type { BoundedBody, HeaderMap, OpenResponseOptions, OpenedResponse } from "./types.js";

/** fetch 支持 Undici dispatcher 的内部 RequestInit 类型。 */
interface FetchInitWithDispatcher extends RequestInit {
  dispatcher?: Dispatcher;
}

/** 当前请求选择代理后的日志字段。 */
export interface ProxySelectionLogFields {
  /** 是否配置了代理地址。 */
  proxyConfigured: boolean;
  /** 当前目标是否命中 no_proxy 绕过规则。 */
  proxyBypassed: boolean;
  /** 最终是否会使用代理。 */
  proxyEnabled: boolean;
  /** 代理协议类型。 */
  proxyType: string;
  /** 脱敏后的代理地址。 */
  proxyUrl?: string;
}

/** 按代理地址复用 Undici dispatcher，避免每个请求重复创建连接池。 */
const proxyDispatchers = new Map<string, Dispatcher>();

/** 默认可以按 UTF-8 文本暴露的 Content-Type 片段。 */
export const TEXTUAL_MIME_HINTS = [
  "application/json",
  "application/ld+json",
  "application/problem+json",
  "application/x-www-form-urlencoded",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/yaml",
  "application/x-yaml",
  "image/svg+xml",
  "text/"
];

/** 将响应头转换为可序列化的 header map。 */
export function serializeResponseHeaders(headers: Headers): HeaderMap {
  const result: HeaderMap = {};
  for (const [name, value] of headers.entries()) {
    result[name] = value;
  }

  return result;
}

/** 从 Headers 对象中提取不带参数的 MIME type。 */
export function getMimeType(headers: Headers): string {
  return headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";
}

/** 判断 MIME type 是否应按 UTF-8 文本解码。 */
export function isTextualMimeType(mimeType: string): boolean {
  const normalized = mimeType.toLowerCase();
  return TEXTUAL_MIME_HINTS.some((hint) => normalized === hint || normalized.startsWith(hint));
}

/** 将 no_proxy 条目拆成主机和可选端口，保留 IPv6 地址。 */
export function splitNoProxyEntry(entry: string): { host: string; port?: string } {
  const bracketMatch = /^\[([^\]]+)\](?::(\d+))?$/.exec(entry);
  if (bracketMatch) {
    return { host: bracketMatch[1], port: bracketMatch[2] };
  }

  const colonIndex = entry.lastIndexOf(":");
  if (colonIndex > 0 && entry.indexOf(":") === colonIndex) {
    const host = entry.slice(0, colonIndex);
    const port = entry.slice(colonIndex + 1);
    if (/^\d+$/.test(port)) {
      return { host, port };
    }
  }

  return { host: entry };
}

/** 判断目标 URL 是否应该绕过代理。 */
export function shouldBypassProxy(targetUrl: string, noProxy: string): boolean {
  if (!noProxy.trim()) {
    return false;
  }

  const target = new URL(targetUrl);
  const hostname = target.hostname.toLowerCase();
  const port = target.port;
  return noProxy
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) => {
      if (entry === "*") {
        return true;
      }

      const { host: entryHost, port: entryPort } = splitNoProxyEntry(entry);
      if (entryPort && entryPort !== port) {
        return false;
      }

      if (entryHost.startsWith(".")) {
        const suffix = entryHost.slice(1);
        return hostname === suffix || hostname.endsWith(entryHost);
      }

      return hostname === entryHost;
    });
}

/** 根据代理协议创建 Undici dispatcher。 */
export function createProxyDispatcher(proxyUrl: string): Dispatcher {
  const protocol = new URL(proxyUrl).protocol.toLowerCase();
  if (protocol === "socks5:" || protocol === "socks5h:") {
    return new Socks5ProxyAgent(proxyUrl);
  }

  return new ProxyAgent(proxyUrl);
}

/** 为目标 URL 选择可用的代理 dispatcher。 */
export function getProxyDispatcher(targetUrl: string, config: BridgeConfig): Dispatcher | undefined {
  if (!config.proxyUrl || shouldBypassProxy(targetUrl, config.noProxy)) {
    return undefined;
  }

  const cached = proxyDispatchers.get(config.proxyUrl);
  if (cached) {
    return cached;
  }

  const dispatcher = createProxyDispatcher(config.proxyUrl);
  proxyDispatchers.set(config.proxyUrl, dispatcher);
  return dispatcher;
}

/** 计算 HTTP 请求的代理选择信息，用于日志排查网络问题。 */
export function getProxySelectionLogFields(targetUrl: string, config: BridgeConfig): ProxySelectionLogFields {
  const proxyConfigured = Boolean(config.proxyUrl);
  const proxyBypassed = proxyConfigured ? shouldBypassProxy(targetUrl, config.noProxy) : false;
  return {
    proxyConfigured,
    proxyBypassed,
    proxyEnabled: proxyConfigured && !proxyBypassed,
    proxyType: proxyConfigured && !proxyBypassed ? protocolTypeFromUrl(config.proxyUrl) : "direct",
    proxyUrl: proxyConfigured && !proxyBypassed ? redactProxyUrlForLog(config.proxyUrl, config.logSensitive) : undefined
  };
}

/** 将底层 fetch 失败整理成面向 MCP 调用方的错误信息。 */
export function toNetworkFailureError(error: unknown): BridgeError {
  const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
  return new BridgeError("network_error", `Network request failed${cause}.`);
}

/** 打开 fetch Response，并记录最终 URL 和是否发生过重定向。 */
export async function openResponse(
  options: OpenResponseOptions,
  config: BridgeConfig,
  logger?: BridgeLogger
): Promise<OpenedResponse> {
  const abortController = new AbortController();
  const timeoutError = toRequestTimeoutError(options.timeoutMs);
  const timeout = setTimeout(() => abortController.abort(timeoutError), options.timeoutMs);
  const abortFromCaller = () => abortController.abort(options.abortSignal?.reason);
  const startedAt = Date.now();
  const requestLogger = logger?.child({ module: "httpClient" });
  const logFields = {
    url: redactUrlForLog(options.url, config.logSensitive),
    method: options.method,
    followRedirects: options.followRedirects,
    timeoutMs: options.timeoutMs,
    ...getProxySelectionLogFields(options.url, config)
  };
  requestLogger?.debug(logFields, "HTTP 请求开始。");

  if (options.abortSignal?.aborted) {
    abortFromCaller();
  } else {
    options.abortSignal?.addEventListener("abort", abortFromCaller, { once: true });
  }
  const cleanup = () => {
    clearTimeout(timeout);
    options.abortSignal?.removeEventListener("abort", abortFromCaller);
  };

  try {
    const fetchInit: FetchInitWithDispatcher = {
      method: options.method,
      headers: options.headers,
      body: options.body,
      redirect: options.followRedirects ? "follow" : "manual",
      signal: abortController.signal
    };
    const dispatcher = getProxyDispatcher(options.url, config);
    if (dispatcher) {
      fetchInit.dispatcher = dispatcher;
    }

    const response = (await undiciFetch(options.url, fetchInit as Parameters<typeof undiciFetch>[1])) as unknown as Response;
    const finalUrl = response.url || options.url;
    requestLogger?.debug(
      {
        ...logFields,
        status: response.status,
        statusText: response.statusText,
        finalUrl: redactUrlForLog(finalUrl, config.logSensitive),
        redirectCount: finalUrl === options.url ? 0 : 1,
        durationMs: Date.now() - startedAt
      },
      "HTTP 响应头已返回。"
    );

    return {
      response,
      finalUrl,
      redirectCount: finalUrl === options.url ? 0 : 1,
      cleanup
    };
  } catch (error) {
    cleanup();
    if (abortController.signal.aborted) {
      const reason = abortController.signal.reason;
      if (reason instanceof BridgeError) {
        requestLogger?.warn({ ...logFields, durationMs: Date.now() - startedAt, error: sanitizeErrorForLog(reason) }, "HTTP 请求被中止。");
        throw reason;
      }

      requestLogger?.warn({ ...logFields, durationMs: Date.now() - startedAt, error: sanitizeErrorForLog(timeoutError) }, "HTTP 请求超时。");
      throw timeoutError;
    }

    requestLogger?.warn({ ...logFields, durationMs: Date.now() - startedAt, error: sanitizeErrorForLog(error) }, "HTTP 请求失败。");
    throw toNetworkFailureError(error);
  }
}

/** 按配置的字节上限读取响应体。 */
export async function readBoundedBody(response: Response, maxBytes: number): Promise<BoundedBody> {
  if (!response.body) {
    return { bytes: new Uint8Array(), truncated: false, size: 0 };
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    const remainingBytes = maxBytes - size;
    if (value.byteLength > remainingBytes) {
      if (remainingBytes > 0) {
        chunks.push(Buffer.from(value.subarray(0, remainingBytes)));
        size += remainingBytes;
      }
      truncated = true;
      await reader.cancel();
      break;
    }

    chunks.push(Buffer.from(value));
    size += value.byteLength;
  }

  return {
    bytes: Buffer.concat(chunks, size),
    truncated,
    size
  };
}

/** 从互斥的文本、base64 或 JSON 入参构造请求体。 */
export function buildRequestBody(input: { bodyText?: string; bodyBase64?: string; json?: unknown }): BodyInit | undefined {
  const bodyKinds = [input.bodyText !== undefined, input.bodyBase64 !== undefined, input.json !== undefined].filter(Boolean);
  if (bodyKinds.length > 1) {
    throw new BridgeError("ambiguous_body", "Provide only one of bodyText, bodyBase64, or json.");
  }

  if (input.bodyText !== undefined) {
    return input.bodyText;
  }

  if (input.bodyBase64 !== undefined) {
    return Buffer.from(input.bodyBase64, "base64");
  }

  if (input.json !== undefined) {
    return JSON.stringify(input.json);
  }

  return undefined;
}

/** 当请求使用 json 入参时补充 JSON content-type 请求头。 */
export function addJsonContentType(headers: HeaderMap | undefined, hasJsonBody: boolean): HeaderMap | undefined {
  if (!hasJsonBody) {
    return headers;
  }

  const nextHeaders = { ...(headers ?? {}) };
  const hasContentType = Object.keys(nextHeaders).some((name) => name.toLowerCase() === "content-type");
  if (!hasContentType) {
    nextHeaders["content-type"] = "application/json";
  }

  return nextHeaders;
}
