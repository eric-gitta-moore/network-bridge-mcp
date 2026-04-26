import type { FastMCP } from "fastmcp";
import * as z from "zod/v4";

import { BridgeError, isAbortError, toRequestTimeoutError } from "../../app/errors.js";
import { toPublicArtifactMetadata } from "../../domain/artifacts/artifactStore.js";
import { openResponse } from "../../domain/http/httpClient.js";
import type { HeaderMap } from "../../domain/http/types.js";
import {
  errorToolResult,
  HeaderMapSchema,
  normalizeDownloadTimeout,
  withToolLogging,
  type BridgeToolServices
} from "./shared.js";

/** 同步 web_download 只面向小文件，超过该大小应改用异步下载任务。 */
export const SYNC_DOWNLOAD_MAX_BYTES = 1024 * 1024;

/** 构造同步下载超过大小上限时返回给调用方的错误。 */
export function toSyncDownloadTooLargeError(): BridgeError {
  return new BridgeError(
    "sync_download_too_large",
    "Synchronous web_download is limited to 1 MiB. Use web_download_start, web_download_status, and web_read_artifact for larger files."
  );
}

/** 从 Content-Length 中提前判断同步下载是否会超过 1 MiB。 */
export function assertSyncDownloadContentLength(response: Response): void {
  const contentLength = response.headers.get("content-length");
  if (!contentLength) {
    return;
  }

  const parsed = Number.parseInt(contentLength, 10);
  if (Number.isFinite(parsed) && parsed > SYNC_DOWNLOAD_MAX_BYTES) {
    throw toSyncDownloadTooLargeError();
  }
}

/** 在 FastMCP 服务实例上注册 web_download 工具。 */
export function registerWebDownloadTool(server: FastMCP, services: BridgeToolServices): void {
  const { artifactStore, config } = services;

  server.addTool({
    name: "web_download",
    description: "Download a URL into the server artifact store and return an artifact handle for chunked reads.",
    annotations: {
      title: "Web Download",
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false
    },
    parameters: z.object({
      url: z.string().url().describe("Target URL to download."),
      headers: HeaderMapSchema.describe("Optional request headers."),
      filename: z.string().optional().describe("Optional suggested artifact filename."),
      timeoutMs: z.number().int().positive().optional().describe("Download timeout in milliseconds."),
      followRedirects: z.boolean().default(true).describe("Whether to follow HTTP redirects.")
    }),
    execute: async (args, context) => withToolLogging("web_download", services, args as Record<string, unknown>, async (logger) => {
      let opened: Awaited<ReturnType<typeof openResponse>> | undefined;
      let lastProgressAt = 0;
      const timeoutMs = normalizeDownloadTimeout(args.timeoutMs, config);
      try {
        opened = await openResponse(
          {
            url: args.url,
            method: "GET",
            headers: args.headers as HeaderMap | undefined,
            timeoutMs,
            followRedirects: args.followRedirects
          },
          config,
          logger
        );

        if (opened.response.status < 200 || opened.response.status >= 300) {
          throw new BridgeError(
            "download_http_error",
            `Download failed with HTTP ${opened.response.status} ${opened.response.statusText}.`
          );
        }
        assertSyncDownloadContentLength(opened.response);

        const metadata = await artifactStore.saveResponseArtifact({
          response: opened.response,
          sourceUrl: args.url,
          finalUrl: opened.finalUrl,
          filename: args.filename,
          maxBytes: SYNC_DOWNLOAD_MAX_BYTES,
          onProgress: async ({ size, totalBytes }) => {
            const now = Date.now();
            if (now - lastProgressAt < 1_000 && size !== totalBytes) {
              return;
            }

            lastProgressAt = now;
            await context.reportProgress({ progress: size, total: totalBytes }).catch(() => undefined);
          }
        });
        const payload = {
          ok: true,
          artifact: toPublicArtifactMetadata(metadata),
          readTool: "web_read_artifact"
        };

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(payload, null, 2)
            }
          ]
        };
      } catch (error) {
        if (isAbortError(error)) {
          return errorToolResult(toRequestTimeoutError(timeoutMs));
        }

        if (error instanceof BridgeError && error.code === "artifact_too_large") {
          return errorToolResult(toSyncDownloadTooLargeError());
        }

        return errorToolResult(error);
      } finally {
        opened?.cleanup();
      }
    })
  });
}
