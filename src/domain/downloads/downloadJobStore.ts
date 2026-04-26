import { randomUUID } from "node:crypto";

import { BridgeError, isAbortError, toErrorCode, toErrorMessage, toRequestTimeoutError } from "../../app/errors.js";
import { redactUrlForLog, sanitizeErrorForLog, type BridgeLogger } from "../../app/logger.js";
import type { BridgeConfig } from "../../app/types.js";
import { ArtifactStore, toPublicArtifactMetadata } from "../artifacts/artifactStore.js";
import type { ArtifactMetadata } from "../artifacts/types.js";
import { openResponse } from "../http/httpClient.js";
import type { DownloadJobError, DownloadJobRequest, DownloadJobSnapshot, DownloadJobStatus } from "./types.js";

/** 内部保存的下载任务记录，包含取消控制器等服务端状态。 */
interface DownloadJobRecord {
  id: string;
  request: DownloadJobRequest;
  status: DownloadJobStatus;
  createdAtMs: number;
  startedAtMs?: number;
  finishedAtMs?: number;
  updatedAtMs: number;
  bytesReceived: number;
  totalBytes?: number;
  finalUrl?: string;
  filename?: string;
  artifact?: ArtifactMetadata;
  error?: DownloadJobError;
  abortController: AbortController;
}

/** 下载任务被用户主动取消时使用的稳定错误码。 */
export const DOWNLOAD_CANCELED_ERROR = new BridgeError("download_canceled", "Download job was canceled.");

/** 构造异步下载超过服务端配置上限时的错误。 */
export function toAsyncDownloadTooLargeError(maxBytes: number): BridgeError {
  return new BridgeError(
    "async_download_too_large",
    `Asynchronous download exceeded the configured limit of ${maxBytes} bytes. Increase --max-artifact-bytes when starting the server if larger downloads should be allowed.`
  );
}

/** 管理后台下载任务，并把完成后的文件交给 ArtifactStore。 */
export class DownloadJobStore {
  /** 当前进程生命周期内的下载任务索引。 */
  private readonly jobs = new Map<string, DownloadJobRecord>();

  /** 下载任务管理器专用子 logger。 */
  private readonly logger: BridgeLogger | undefined;

  /** 创建一个复用现有 artifact store 的下载任务管理器。 */
  constructor(
    private readonly config: BridgeConfig,
    private readonly artifactStore: ArtifactStore,
    logger?: BridgeLogger
  ) {
    this.logger = logger?.child({ module: "downloadJobStore" });
  }

  /** 创建下载任务并在后台开始执行。 */
  startDownload(request: DownloadJobRequest): DownloadJobSnapshot {
    this.cleanupExpiredJobs();
    this.enforceJobLimit();

    const now = Date.now();
    const job: DownloadJobRecord = {
      id: randomUUID(),
      request,
      status: "queued",
      createdAtMs: now,
      updatedAtMs: now,
      bytesReceived: 0,
      filename: request.filename,
      abortController: new AbortController()
    };
    this.jobs.set(job.id, job);
    this.logger?.info(
      {
        jobId: job.id,
        url: redactUrlForLog(request.url, this.config.logSensitive),
        filename: request.filename,
        timeoutMs: request.timeoutMs,
        maxBytes: request.maxBytes,
        followRedirects: request.followRedirects
      },
      "异步下载任务已创建。"
    );
    setTimeout(() => {
      void this.runDownload(job);
    }, 0);

    return this.toSnapshot(job);
  }

  /** 获取下载任务的当前状态快照。 */
  getJob(id: string): DownloadJobSnapshot {
    const job = this.getJobRecord(id);
    this.markExpiredIfNeeded(job);
    return this.toSnapshot(job);
  }

  /** 取消仍在排队或执行中的下载任务。 */
  cancelJob(id: string): DownloadJobSnapshot {
    const job = this.getJobRecord(id);
    if (job.status === "queued" || job.status === "running") {
      this.finishJob(job, "canceled");
      job.error = {
        code: DOWNLOAD_CANCELED_ERROR.code,
        message: DOWNLOAD_CANCELED_ERROR.message
      };
      job.abortController.abort(DOWNLOAD_CANCELED_ERROR);
      this.logger?.info({ jobId: job.id }, "异步下载任务已取消。");
    }

    return this.toSnapshot(job);
  }

  /** 执行实际下载，并把结果写回任务状态。 */
  private async runDownload(job: DownloadJobRecord): Promise<void> {
    if (job.status !== "queued") {
      return;
    }

    this.startJob(job);
    const jobLogger = this.logger?.child({ jobId: job.id });
    jobLogger?.info({ url: redactUrlForLog(job.request.url, this.config.logSensitive) }, "异步下载任务开始执行。");
    let opened: Awaited<ReturnType<typeof openResponse>> | undefined;
    try {
      opened = await openResponse(
        {
          url: job.request.url,
          method: "GET",
          headers: job.request.headers,
          timeoutMs: job.request.timeoutMs,
          followRedirects: job.request.followRedirects,
          abortSignal: job.abortController.signal
        },
        this.config,
        jobLogger
      );
      job.finalUrl = opened.finalUrl;
      job.totalBytes = this.parseContentLength(opened.response.headers);
      job.updatedAtMs = Date.now();

      if (opened.response.status < 200 || opened.response.status >= 300) {
        throw new BridgeError(
          "download_http_error",
          `Download failed with HTTP ${opened.response.status} ${opened.response.statusText}.`
        );
      }

      const artifact = await this.artifactStore.saveResponseArtifact({
        response: opened.response,
        sourceUrl: job.request.url,
        finalUrl: opened.finalUrl,
        filename: job.request.filename,
        maxBytes: job.request.maxBytes,
        onProgress: ({ size, totalBytes }) => {
          job.bytesReceived = size;
          job.totalBytes = totalBytes;
          job.updatedAtMs = Date.now();
        }
      });

      if (this.isCanceled(job)) {
        await this.artifactStore.deleteArtifact(artifact.id).catch(() => undefined);
        return;
      }

      job.artifact = artifact;
      job.filename = artifact.filename;
      job.bytesReceived = artifact.size;
      job.totalBytes = artifact.size;
      this.finishJob(job, "succeeded");
      jobLogger?.info(
        {
          artifactId: artifact.id,
          filename: artifact.filename,
          size: artifact.size,
          durationMs: job.finishedAtMs && job.startedAtMs ? job.finishedAtMs - job.startedAtMs : undefined
        },
        "异步下载任务完成。"
      );
    } catch (error) {
      this.failJob(job, error);
    } finally {
      opened?.cleanup();
    }
  }

  /** 将任务标记为开始执行。 */
  private startJob(job: DownloadJobRecord): void {
    const now = Date.now();
    job.status = "running";
    job.startedAtMs = now;
    job.updatedAtMs = now;
  }

  /** 将任务标记为一个终态。 */
  private finishJob(job: DownloadJobRecord, status: "succeeded" | "failed" | "canceled"): void {
    const now = Date.now();
    job.status = status;
    job.finishedAtMs = now;
    job.updatedAtMs = now;
  }

  /** 将未知失败转换成任务错误信息。 */
  private failJob(job: DownloadJobRecord, error: unknown): void {
    if (this.isCanceled(job)) {
      return;
    }

    const normalizedError =
      error instanceof BridgeError && error.code === "artifact_too_large"
        ? toAsyncDownloadTooLargeError(job.request.maxBytes)
        : isAbortError(error)
          ? toRequestTimeoutError(job.request.timeoutMs)
          : error;
    this.finishJob(job, "failed");
    job.error = {
      code: toErrorCode(normalizedError),
      message: toErrorMessage(normalizedError)
    };
    this.logger?.warn(
      {
        jobId: job.id,
        error: job.error,
        rawError: sanitizeErrorForLog(error)
      },
      "异步下载任务失败。"
    );
  }

  /** 判断任务是否已经被调用方取消。 */
  private isCanceled(job: DownloadJobRecord): boolean {
    return job.status === "canceled";
  }

  /** 获取任务记录，不存在时抛出稳定错误。 */
  private getJobRecord(id: string): DownloadJobRecord {
    const job = this.jobs.get(id);
    if (!job) {
      throw new BridgeError("download_job_not_found", `Download job was not found: ${id}`);
    }

    return job;
  }

  /** 从响应头解析 Content-Length。 */
  private parseContentLength(headers: Headers): number | undefined {
    const value = headers.get("content-length");
    if (!value) {
      return undefined;
    }

    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  /** 对已过期的终态任务进行标记。 */
  private markExpiredIfNeeded(job: DownloadJobRecord): void {
    if (!job.finishedAtMs || job.status === "expired") {
      return;
    }

    if (job.finishedAtMs + this.config.artifactTtlMs <= Date.now()) {
      job.status = "expired";
      job.updatedAtMs = Date.now();
    }
  }

  /** 清理已经超过保留时间的终态任务。 */
  private cleanupExpiredJobs(): void {
    const now = Date.now();
    for (const [id, job] of this.jobs.entries()) {
      if (job.finishedAtMs && job.finishedAtMs + this.config.artifactTtlMs <= now) {
        this.jobs.delete(id);
      }
    }
  }

  /** 任务数量过多时优先移除最旧的终态任务。 */
  private enforceJobLimit(): void {
    if (this.jobs.size < this.config.maxArtifacts) {
      return;
    }

    const removableJobs = [...this.jobs.values()]
      .filter((job) => job.status !== "queued" && job.status !== "running")
      .sort((left, right) => left.updatedAtMs - right.updatedAtMs);
    const deleteCount = this.jobs.size - this.config.maxArtifacts + 1;
    for (const job of removableJobs.slice(0, deleteCount)) {
      this.jobs.delete(job.id);
    }
    if (deleteCount > 0) {
      this.logger?.info({ deletedJobs: deleteCount, maxArtifacts: this.config.maxArtifacts }, "下载任务数量超过上限，已清理最旧终态任务。");
    }
  }

  /** 将内部任务记录转换成调用方可见的 JSON 结构。 */
  private toSnapshot(job: DownloadJobRecord): DownloadJobSnapshot {
    const artifact = job.artifact ? toPublicArtifactMetadata(job.artifact) : undefined;
    return {
      id: job.id,
      status: job.status,
      url: job.request.url,
      finalUrl: job.finalUrl,
      filename: job.filename,
      createdAt: new Date(job.createdAtMs).toISOString(),
      startedAt: job.startedAtMs ? new Date(job.startedAtMs).toISOString() : undefined,
      finishedAt: job.finishedAtMs ? new Date(job.finishedAtMs).toISOString() : undefined,
      updatedAt: new Date(job.updatedAtMs).toISOString(),
      bytesReceived: job.bytesReceived,
      totalBytes: job.totalBytes,
      artifact,
      readTool: artifact ? "web_read_artifact" : undefined,
      error: job.error
    };
  }
}
