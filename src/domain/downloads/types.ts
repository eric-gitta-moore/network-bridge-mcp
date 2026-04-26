import type { PublicArtifactMetadata } from "../artifacts/types.js";
import type { HeaderMap } from "../http/types.js";

/** 异步下载任务的生命周期状态。 */
export type DownloadJobStatus = "queued" | "running" | "succeeded" | "failed" | "canceled" | "expired";

/** 发起异步下载任务时需要保存的请求参数。 */
export interface DownloadJobRequest {
  url: string;
  headers?: HeaderMap;
  filename?: string;
  timeoutMs: number;
  maxBytes: number;
  followRedirects: boolean;
}

/** 下载任务失败时返回给调用方的稳定错误结构。 */
export interface DownloadJobError {
  code: string;
  message: string;
}

/** 可以安全返回给 MCP 调用方的下载任务快照。 */
export interface DownloadJobSnapshot {
  id: string;
  status: DownloadJobStatus;
  url: string;
  finalUrl?: string;
  filename?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  updatedAt: string;
  bytesReceived: number;
  totalBytes?: number;
  artifact?: PublicArtifactMetadata;
  readTool?: string;
  error?: DownloadJobError;
}
