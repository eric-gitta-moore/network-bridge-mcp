import { randomUUID } from "node:crypto";

import type { ContentResult } from "fastmcp";
import * as z from "zod/v4";

import { toErrorCode, toErrorMessage } from "../../app/errors.js";
import { sanitizeErrorForLog, sanitizeToolArgumentsForLog, type BridgeLogger } from "../../app/logger.js";
import type { BridgeConfig } from "../../app/types.js";
import type { ArtifactStore } from "../../domain/artifacts/artifactStore.js";
import type { DownloadJobStore } from "../../domain/downloads/downloadJobStore.js";
import { getMimeType, isTextualMimeType, serializeResponseHeaders } from "../../domain/http/httpClient.js";
import type { HttpMethod, WebRequestStructuredResult } from "../../domain/http/types.js";

/** 接受任意 HTTP header 的工具共用的 Zod schema。 */
export const HeaderMapSchema = z.record(z.string(), z.string()).optional();

/** bridge 支持的 HTTP 方法 Zod schema。 */
export const HttpMethodSchema = z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

/** 按调用方选择的编码读取 artifact 分块的 Zod schema。 */
export const ArtifactEncodingSchema = z.enum(["base64", "utf8"]).default("base64");

/** 传给每个 FastMCP 工具注册函数的共享服务依赖。 */
export interface BridgeToolServices {
  config: BridgeConfig;
  artifactStore: ArtifactStore;
  downloadJobStore: DownloadJobStore;
  logger: BridgeLogger;
}

/** 构造以 JSON 文本承载内容的精简 FastMCP 成功工具结果。 */
export function jsonToolResult(payload: Record<string, unknown>): ContentResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2)
      }
    ]
  };
}

/** 构造将预期 bridge 失败标记为工具错误的 FastMCP 结果。 */
export function errorToolResult(error: unknown): ContentResult {
  const payload = {
    ok: false,
    error: {
      code: toErrorCode(error),
      message: toErrorMessage(error)
    }
  };

  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2)
      }
    ]
  };
}

/** 从 FastMCP 工具结果中提取 bridge 错误码，用于日志定位。 */
export function getToolResultErrorCode(result: ContentResult): string | undefined {
  const text = result.content.find((item) => item.type === "text")?.text;
  if (!text) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(text) as { error?: { code?: string } };
    return parsed.error?.code;
  } catch {
    return undefined;
  }
}

/** 包装工具执行过程，统一记录开始、结束、耗时和未处理异常。 */
export async function withToolLogging(
  toolName: string,
  services: BridgeToolServices,
  args: Record<string, unknown>,
  execute: (logger: BridgeLogger, requestId: string) => Promise<ContentResult>
): Promise<ContentResult> {
  const requestId = randomUUID();
  const startedAt = Date.now();
  const logger = services.logger.child({ module: "tool", toolName, requestId });
  logger.info(
    { args: sanitizeToolArgumentsForLog(args, services.config.logSensitive) },
    "MCP 工具调用开始。"
  );

  try {
    const result = await execute(logger, requestId);
    const durationMs = Date.now() - startedAt;
    if (result.isError) {
      logger.warn({ durationMs, errorCode: getToolResultErrorCode(result) }, "MCP 工具调用返回错误。");
    } else {
      logger.info({ durationMs }, "MCP 工具调用完成。");
    }

    return result;
  } catch (error) {
    logger.error({ durationMs: Date.now() - startedAt, error: sanitizeErrorForLog(error) }, "MCP 工具调用发生未处理异常。");
    return errorToolResult(error);
  }
}

/** 将用户提供的超时时间限制在配置范围内。 */
export function normalizeTimeout(timeoutMs: number | undefined, config: BridgeConfig): number {
  return Math.min(timeoutMs ?? config.defaultTimeoutMs, config.maxTimeoutMs);
}

/** 下载默认使用更长的配置上限，避免大文件在默认 60 秒内被中止。 */
export function normalizeDownloadTimeout(timeoutMs: number | undefined, config: BridgeConfig): number {
  return Math.min(timeoutMs ?? config.maxTimeoutMs, config.maxTimeoutMs);
}

/** 将方法入参规范化为 bridge 使用的大写方法联合类型。 */
export function normalizeMethod(method: HttpMethod | undefined): HttpMethod {
  return method ?? "GET";
}

/** 将受限响应体转换为 web_request 返回的结构化载荷。 */
export function buildWebRequestResult(
  response: Response,
  finalUrl: string,
  redirectCount: number,
  bodyBytes: Uint8Array,
  truncated: boolean
): WebRequestStructuredResult {
  const mimeType = getMimeType(response.headers);
  const hasBody = bodyBytes.byteLength > 0;
  const bodyEncoding = hasBody ? (isTextualMimeType(mimeType) ? "utf8" : "base64") : "none";
  const body =
    bodyEncoding === "utf8"
      ? Buffer.from(bodyBytes).toString("utf8")
      : bodyEncoding === "base64"
        ? Buffer.from(bodyBytes).toString("base64")
        : "";

  return {
    status: response.status,
    statusText: response.statusText,
    finalUrl,
    redirectCount,
    headers: serializeResponseHeaders(response.headers),
    mimeType,
    bodyEncoding,
    body,
    size: bodyBytes.byteLength,
    truncated
  };
}
