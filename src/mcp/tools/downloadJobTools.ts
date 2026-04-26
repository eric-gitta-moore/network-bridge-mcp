import type { FastMCP } from "fastmcp";
import * as z from "zod/v4";

import type { DownloadJobSnapshot } from "../../domain/downloads/types.js";
import type { HeaderMap } from "../../domain/http/types.js";
import {
  errorToolResult,
  HeaderMapSchema,
  jsonToolResult,
  normalizeDownloadTimeout,
  withToolLogging,
  type BridgeToolServices
} from "./shared.js";

/** 构造异步下载任务工具通用的 JSON 返回体。 */
function downloadJobPayload(job: DownloadJobSnapshot): Record<string, unknown> {
  return {
    ok: true,
    job,
    statusTool: "web_download_status",
    cancelTool: "web_download_cancel",
    readTool: job.readTool ?? "web_read_artifact"
  };
}

/** 在 FastMCP 服务实例上注册异步下载任务工具。 */
export function registerDownloadJobTools(server: FastMCP, services: BridgeToolServices): void {
  const { config, downloadJobStore } = services;

  server.addTool({
    name: "web_download_start",
    description: "Start a background URL download and return a job ID immediately.",
    annotations: {
      title: "Start Web Download",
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
    execute: async (args) => withToolLogging("web_download_start", services, args as Record<string, unknown>, async () => {
      try {
        const job = downloadJobStore.startDownload({
          url: args.url,
          headers: args.headers as HeaderMap | undefined,
          filename: args.filename,
          timeoutMs: normalizeDownloadTimeout(args.timeoutMs, config),
          maxBytes: config.maxArtifactBytes,
          followRedirects: args.followRedirects
        });
        return jsonToolResult(downloadJobPayload(job));
      } catch (error) {
        return errorToolResult(error);
      }
    })
  });

  server.addTool({
    name: "web_download_status",
    description: "Get the current status and progress of a background download job.",
    annotations: {
      title: "Get Download Status",
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true
    },
    parameters: z.object({
      jobId: z.string().min(1).describe("Download job ID returned by web_download_start.")
    }),
    execute: async ({ jobId }) => withToolLogging("web_download_status", services, { jobId }, async () => {
      try {
        const job = downloadJobStore.getJob(jobId);
        return jsonToolResult(downloadJobPayload(job));
      } catch (error) {
        return errorToolResult(error);
      }
    })
  });

  server.addTool({
    name: "web_download_cancel",
    description: "Cancel a queued or running background download job.",
    annotations: {
      title: "Cancel Download",
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      readOnlyHint: false
    },
    parameters: z.object({
      jobId: z.string().min(1).describe("Download job ID returned by web_download_start.")
    }),
    execute: async ({ jobId }) => withToolLogging("web_download_cancel", services, { jobId }, async () => {
      try {
        const job = downloadJobStore.cancelJob(jobId);
        return jsonToolResult(downloadJobPayload(job));
      } catch (error) {
        return errorToolResult(error);
      }
    })
  });
}
