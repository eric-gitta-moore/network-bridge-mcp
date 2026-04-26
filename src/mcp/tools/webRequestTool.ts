import type { FastMCP } from "fastmcp";
import * as z from "zod/v4";

import { BridgeError, isAbortError, toRequestTimeoutError } from "../../app/errors.js";
import { addJsonContentType, buildRequestBody, openResponse, readBoundedBody } from "../../domain/http/httpClient.js";
import type { HeaderMap } from "../../domain/http/types.js";
import {
  buildWebRequestResult,
  errorToolResult,
  HeaderMapSchema,
  HttpMethodSchema,
  jsonToolResult,
  normalizeMethod,
  normalizeTimeout,
  withToolLogging,
  type BridgeToolServices
} from "./shared.js";

/** web_request 内联响应体的硬上限，超过后应改用 artifact 下载链路。 */
export const WEB_REQUEST_MAX_INLINE_BYTES = 1024 * 1024;

/** 构造 web_request 响应体超过内联上限时返回给调用方的错误。 */
export function toWebRequestTooLargeError(): BridgeError {
  return new BridgeError(
    "web_request_response_too_large",
    "web_request inline response is limited to 1 MiB. Use web_download_start, web_download_status, and web_read_artifact for larger responses."
  );
}

/** 从 Content-Length 中提前判断 web_request 是否会超过内联上限。 */
export function assertWebRequestContentLength(response: Response, maxBytes: number): void {
  const contentLength = response.headers.get("content-length");
  if (!contentLength) {
    return;
  }

  const parsed = Number.parseInt(contentLength, 10);
  if (Number.isFinite(parsed) && parsed > maxBytes) {
    throw toWebRequestTooLargeError();
  }
}

/** 在 FastMCP 服务实例上注册 web_request 工具。 */
export function registerWebRequestTool(server: FastMCP, services: BridgeToolServices): void {
  const { config } = services;

  server.addTool({
    name: "web_request",
    description: "Perform a bounded HTTP(S) request and return the response body inline.",
    annotations: {
      title: "Web Request",
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: true
    },
    parameters: z.object({
      url: z.string().url().describe("Target URL to request."),
      method: HttpMethodSchema.default("GET").describe("HTTP method to use."),
      headers: HeaderMapSchema.describe("Optional request headers."),
      bodyText: z.string().optional().describe("Optional UTF-8 request body."),
      bodyBase64: z.string().optional().describe("Optional base64 request body."),
      json: z.unknown().optional().describe("Optional JSON request body. Adds application/json if content-type is absent."),
      timeoutMs: z.number().int().positive().optional().describe("Request timeout in milliseconds."),
      followRedirects: z.boolean().default(true).describe("Whether to follow HTTP redirects.")
    }),
    execute: async (args) => withToolLogging("web_request", services, args as Record<string, unknown>, async (logger) => {
      let opened: Awaited<ReturnType<typeof openResponse>> | undefined;
      const timeoutMs = normalizeTimeout(args.timeoutMs, config);
      try {
        const method = normalizeMethod(args.method);
        const body = buildRequestBody(args);
        if ((method === "GET" || method === "HEAD") && body !== undefined) {
          throw new BridgeError("body_not_allowed", "GET and HEAD requests cannot include a request body.");
        }

        opened = await openResponse(
          {
            url: args.url,
            method,
            headers: addJsonContentType(args.headers as HeaderMap | undefined, args.json !== undefined),
            body,
            timeoutMs,
            followRedirects: args.followRedirects
          },
          config,
          logger
        );

        assertWebRequestContentLength(opened.response, WEB_REQUEST_MAX_INLINE_BYTES);
        const bodyResult =
          method === "HEAD" ? { bytes: new Uint8Array(), truncated: false } : await readBoundedBody(opened.response, WEB_REQUEST_MAX_INLINE_BYTES);
        if (bodyResult.truncated) {
          throw toWebRequestTooLargeError();
        }

        const result = buildWebRequestResult(
          opened.response,
          opened.finalUrl,
          opened.redirectCount,
          bodyResult.bytes,
          bodyResult.truncated
        );

        return jsonToolResult({
          ok: true,
          ...result
        });
      } catch (error) {
        if (isAbortError(error)) {
          return errorToolResult(toRequestTimeoutError(timeoutMs));
        }

        return errorToolResult(error);
      } finally {
        opened?.cleanup();
      }
    })
  });
}
