import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";

import { BridgeError } from "../../app/errors.js";
import { redactUrlForLog, sanitizeErrorForLog, type BridgeLogger } from "../../app/logger.js";
import type { BridgeConfig } from "../../app/types.js";
import type { ArtifactChunk, ArtifactMetadata, PublicArtifactMetadata } from "./types.js";

/** artifact 保存过程中的进度信息。 */
export interface SaveArtifactProgress {
  size: number;
  totalBytes?: number;
}

/** 将 HTTP 响应体持久化为 artifact 所需的输入结构。 */
export interface SaveResponseArtifactInput {
  response: Response;
  sourceUrl: string;
  finalUrl: string;
  filename?: string;
  maxBytes: number;
  onProgress?: (progress: SaveArtifactProgress) => Promise<void> | void;
}

/** artifact 目录中参与缓存容量计算的文件条目。 */
interface ArtifactDirEntry {
  path: string;
  size: number;
  mtimeMs: number;
  artifactId?: string;
}

/** URL 和响应头都没有提供文件名时使用的默认文件名。 */
export const DEFAULT_ARTIFACT_FILENAME = "download.bin";

/** 后台清理 artifact 缓存的默认时间间隔。 */
export const ARTIFACT_CLEANUP_INTERVAL_MS = 60_000;

/** 用于解析 Content-Disposition header 中 filename 部分的简单解析器。 */
export function filenameFromContentDisposition(contentDisposition: string | null): string | undefined {
  if (!contentDisposition) {
    return undefined;
  }

  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(contentDisposition);
  if (utf8Match?.[1]) {
    return decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ""));
  }

  const asciiMatch = /filename=([^;]+)/i.exec(contentDisposition);
  if (asciiMatch?.[1]) {
    return asciiMatch[1].trim().replace(/^"|"$/g, "");
  }

  return undefined;
}

/** 从 URL path 中推导一个可读文件名。 */
export function filenameFromUrl(url: string): string | undefined {
  const parsed = new URL(url);
  const candidate = basename(parsed.pathname);
  return candidate || undefined;
}

/** 清理文件名，确保 artifact 路径稳定且不会逃逸 artifact 目录。 */
export function sanitizeFilename(filename: string | undefined): string {
  const fallback = filename?.trim() || DEFAULT_ARTIFACT_FILENAME;
  const sanitized = fallback.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(0, 180);
  return sanitized || DEFAULT_ARTIFACT_FILENAME;
}

/** 从显式入参、响应头和 URL 中选择最合适的 artifact 文件名。 */
export function chooseArtifactFilename(input: SaveResponseArtifactInput): string {
  return sanitizeFilename(
    input.filename ??
      filenameFromContentDisposition(input.response.headers.get("content-disposition")) ??
      filenameFromUrl(input.finalUrl)
  );
}

/** 在元数据返回给 MCP 调用方前移除服务端本地字段。 */
export function toPublicArtifactMetadata(metadata: ArtifactMetadata): PublicArtifactMetadata {
  const { path: _path, ...publicMetadata } = metadata;
  return publicMetadata;
}

/** 构造 artifact 目录容量超过上限时返回的错误。 */
export function toArtifactDirLimitError(maxBytes: number): BridgeError {
  return new BridgeError(
    "artifact_dir_limit_exceeded",
    `Artifact directory limit exceeded: ${maxBytes} bytes. Increase --max-artifact-dir-bytes when starting the server if more cache space should be allowed.`
  );
}

/** 将下载文件存储到磁盘，并为 MCP 工具提供分块读取能力。 */
export class ArtifactStore {
  /** 当前进程生命周期内创建的 artifact 内存元数据索引。 */
  private readonly artifacts = new Map<string, ArtifactMetadata>();

  /** 后台缓存清理定时器。 */
  private cleanupTimer: NodeJS.Timeout | undefined;

  /** artifact store 专用子 logger。 */
  private readonly logger: BridgeLogger | undefined;

  /** 创建一个由配置的 artifact 目录承载的 artifact store。 */
  constructor(
    private readonly config: BridgeConfig,
    logger?: BridgeLogger
  ) {
    this.logger = logger?.child({ module: "artifactStore" });
  }

  /** 在工具开始写入文件前确保 artifact 目录存在。 */
  async initialize(): Promise<void> {
    await mkdir(this.config.artifactDir, { recursive: true });
    await this.runCacheCleanup();
    this.startCleanupTimer();
    this.logger?.info(
      {
        artifactDir: this.config.artifactDir,
        artifactTtlMs: this.config.artifactTtlMs,
        maxArtifactBytes: this.config.maxArtifactBytes,
        maxArtifactDirBytes: this.config.maxArtifactDirBytes,
        maxArtifacts: this.config.maxArtifacts
      },
      "artifact store 初始化完成。"
    );
  }

  /** 停止后台缓存清理定时器。 */
  dispose(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
      this.logger?.debug("artifact 后台清理定时器已停止。");
    }
  }

  /** 启动后台缓存清理，确保无人读取时过期 artifact 也会被回收。 */
  private startCleanupTimer(): void {
    if (this.cleanupTimer) {
      return;
    }

    this.cleanupTimer = setInterval(() => {
      this.runCacheCleanup().catch(() => undefined);
    }, ARTIFACT_CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
    this.logger?.debug({ intervalMs: ARTIFACT_CLEANUP_INTERVAL_MS }, "artifact 后台清理定时器已启动。");
  }

  /** 执行一次完整缓存清理。 */
  async runCacheCleanup(): Promise<void> {
    const startedAt = Date.now();
    this.logger?.debug("artifact 缓存清理开始。");
    await this.cleanupExpired();
    await this.enforceArtifactLimit();
    await this.enforceArtifactDirSize();
    this.logger?.debug({ durationMs: Date.now() - startedAt }, "artifact 缓存清理完成。");
  }

  /** 返回 artifact 元数据；不存在时抛出面向用户的 not-found 错误。 */
  getArtifact(id: string): ArtifactMetadata {
    const artifact = this.artifacts.get(id);
    if (!artifact) {
      throw new BridgeError("artifact_not_found", `Artifact was not found: ${id}`);
    }

    if (Date.parse(artifact.expiresAt) <= Date.now()) {
      this.artifacts.delete(id);
      void rm(artifact.path, { force: true }).catch(() => undefined);
      this.logger?.info({ artifactId: id, path: artifact.path }, "artifact 已过期，读取时触发删除。");
      throw new BridgeError("artifact_expired", `Artifact has expired: ${id}`);
    }

    return artifact;
  }

  /** 将 Response body 保存到磁盘，同时执行大小限制并计算 SHA-256。 */
  async saveResponseArtifact(input: SaveResponseArtifactInput): Promise<ArtifactMetadata> {
    if (!input.response.body) {
      throw new BridgeError("empty_response_body", "Response body is empty and cannot be stored as an artifact.");
    }

    const contentLength = input.response.headers.get("content-length");
    const totalBytes = contentLength ? Number.parseInt(contentLength, 10) : undefined;
    if (totalBytes && totalBytes > input.maxBytes) {
      throw new BridgeError("artifact_too_large", `Content-Length exceeds configured limit: ${input.maxBytes} bytes.`);
    }
    if (totalBytes && totalBytes > this.config.maxArtifactDirBytes) {
      throw toArtifactDirLimitError(this.config.maxArtifactDirBytes);
    }

    await this.runCacheCleanup();

    const id = randomUUID();
    const filename = chooseArtifactFilename(input);
    const artifactPath = join(this.config.artifactDir, `${id}-${filename}`);
    const tempPath = `${artifactPath}.tmp`;
    const file = await open(tempPath, "w");
    const hash = createHash("sha256");
    const reader = input.response.body.getReader();
    let size = 0;
    this.logger?.info(
      {
        artifactId: id,
        filename,
        sourceUrl: redactUrlForLog(input.sourceUrl, this.config.logSensitive),
        finalUrl: redactUrlForLog(input.finalUrl, this.config.logSensitive),
        maxBytes: input.maxBytes,
        contentLength: totalBytes
      },
      "开始保存 artifact。"
    );

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }

        if (size + value.byteLength > input.maxBytes) {
          throw new BridgeError("artifact_too_large", `Downloaded artifact exceeded ${input.maxBytes} bytes.`);
        }
        if (size + value.byteLength > this.config.maxArtifactDirBytes) {
          throw toArtifactDirLimitError(this.config.maxArtifactDirBytes);
        }

        const chunk = Buffer.from(value);
        await file.write(chunk);
        hash.update(chunk);
        size += chunk.byteLength;
        await input.onProgress?.({ size, totalBytes });
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      await file.close().catch(() => undefined);
      await rm(tempPath, { force: true }).catch(() => undefined);
      this.logger?.warn(
        {
          artifactId: id,
          filename,
          size,
          error: sanitizeErrorForLog(error)
        },
        "保存 artifact 失败，已清理临时文件。"
      );
      throw error;
    }

    await file.close();
    await rename(tempPath, artifactPath);

    const now = Date.now();
    const metadata: ArtifactMetadata = {
      id,
      filename,
      path: artifactPath,
      sourceUrl: input.sourceUrl,
      finalUrl: input.finalUrl,
      mimeType: input.response.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream",
      size,
      sha256: hash.digest("hex"),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.config.artifactTtlMs).toISOString()
    };
    this.artifacts.set(id, metadata);
    await this.enforceArtifactDirSize(id);
    this.logger?.info(
      {
        artifactId: id,
        filename,
        size,
        mimeType: metadata.mimeType,
        sha256: metadata.sha256,
        expiresAt: metadata.expiresAt
      },
      "artifact 保存完成。"
    );
    return metadata;
  }

  /** 使用 base64 或 UTF-8 编码从 artifact 中读取受限分块。 */
  async readChunk(id: string, offset: number, length: number, encoding: "base64" | "utf8"): Promise<ArtifactChunk> {
    const artifact = this.getArtifact(id);
    const normalizedOffset = Math.max(0, Math.trunc(offset));
    const normalizedLength = Math.min(Math.max(1, Math.trunc(length)), this.config.maxReadChunkBytes);

    if (normalizedOffset >= artifact.size) {
      return {
        artifactId: id,
        offset: normalizedOffset,
        nextOffset: artifact.size,
        length: 0,
        eof: true,
        encoding,
        data: ""
      };
    }

    const bytesToRead = Math.min(normalizedLength, artifact.size - normalizedOffset);
    const buffer = Buffer.alloc(bytesToRead);
    const file = await open(artifact.path, "r");
    try {
      const { bytesRead } = await file.read(buffer, 0, bytesToRead, normalizedOffset);
      const dataBuffer = buffer.subarray(0, bytesRead);
      const nextOffset = normalizedOffset + bytesRead;
      return {
        artifactId: id,
        offset: normalizedOffset,
        nextOffset,
        length: bytesRead,
        eof: nextOffset >= artifact.size,
        encoding,
        data: encoding === "base64" ? dataBuffer.toString("base64") : dataBuffer.toString("utf8")
      };
    } finally {
      await file.close();
    }
  }

  /** 删除 artifact 及其对应的底层文件。 */
  async deleteArtifact(id: string): Promise<PublicArtifactMetadata> {
    const artifact = this.getArtifact(id);
    this.artifacts.delete(id);
    await rm(artifact.path, { force: true });
    this.logger?.info({ artifactId: id, path: artifact.path, size: artifact.size }, "artifact 已删除。");
    return toPublicArtifactMetadata(artifact);
  }

  /** 从 store 和文件系统中移除已过期 artifact。 */
  async cleanupExpired(): Promise<void> {
    const now = Date.now();
    let deletedArtifacts = 0;
    let deletedOrphans = 0;
    for (const [id, artifact] of this.artifacts.entries()) {
      if (Date.parse(artifact.expiresAt) <= now) {
        this.artifacts.delete(id);
        await rm(artifact.path, { force: true }).catch(() => undefined);
        deletedArtifacts += 1;
      }
    }

    for (const entry of await this.listArtifactDirEntries()) {
      if (!entry.artifactId && entry.mtimeMs + this.config.artifactTtlMs <= now) {
        await this.deleteArtifactDirEntry(entry).catch(() => undefined);
        deletedOrphans += 1;
      }
    }

    if (deletedArtifacts > 0 || deletedOrphans > 0) {
      this.logger?.info({ deletedArtifacts, deletedOrphans }, "已清理过期 artifact 缓存。");
    }
  }

  /** 通过优先删除最旧条目来执行配置的 artifact 数量上限。 */
  async enforceArtifactLimit(): Promise<void> {
    if (this.artifacts.size < this.config.maxArtifacts) {
      return;
    }

    const sorted = [...this.artifacts.values()].sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt));
    const deleteCount = this.artifacts.size - this.config.maxArtifacts + 1;
    for (const artifact of sorted.slice(0, deleteCount)) {
      this.artifacts.delete(artifact.id);
      await rm(artifact.path, { force: true }).catch(() => undefined);
    }
    this.logger?.info({ deletedArtifacts: deleteCount, maxArtifacts: this.config.maxArtifacts }, "artifact 数量超过上限，已清理最旧缓存。");
  }

  /** 读取 artifact 目录中的文件条目，用于容量计算和孤儿文件清理。 */
  async listArtifactDirEntries(): Promise<ArtifactDirEntry[]> {
    const dirents = await readdir(this.config.artifactDir, { withFileTypes: true }).catch(() => []);
    const entries: ArtifactDirEntry[] = [];
    for (const dirent of dirents) {
      if (!dirent.isFile()) {
        continue;
      }

      const filePath = join(this.config.artifactDir, dirent.name);
      const fileStat = await stat(filePath).catch(() => undefined);
      if (!fileStat?.isFile()) {
        continue;
      }

      const artifact = [...this.artifacts.values()].find((item) => item.path === filePath);
      entries.push({
        path: filePath,
        size: fileStat.size,
        mtimeMs: artifact ? Date.parse(artifact.createdAt) : fileStat.mtimeMs,
        artifactId: artifact?.id
      });
    }

    return entries;
  }

  /** 删除目录条目，并同步移除当前进程内的 artifact 元数据。 */
  private async deleteArtifactDirEntry(entry: ArtifactDirEntry): Promise<void> {
    if (entry.artifactId) {
      this.artifacts.delete(entry.artifactId);
    }
    await rm(entry.path, { force: true });
    this.logger?.debug({ artifactId: entry.artifactId, path: entry.path, size: entry.size }, "artifact 目录条目已删除。");
  }

  /** 控制 artifact 目录总容量，超过上限时优先删除最旧缓存。 */
  async enforceArtifactDirSize(protectedArtifactId?: string): Promise<void> {
    let entries = await this.listArtifactDirEntries();
    let totalSize = entries.reduce((total, entry) => total + entry.size, 0);
    if (totalSize <= this.config.maxArtifactDirBytes) {
      return;
    }

    const sorted = entries
      .filter((entry) => entry.artifactId !== protectedArtifactId)
      .sort((left, right) => left.mtimeMs - right.mtimeMs);
    for (const entry of sorted) {
      await this.deleteArtifactDirEntry(entry).catch(() => undefined);
      totalSize -= entry.size;
      if (totalSize <= this.config.maxArtifactDirBytes) {
        this.logger?.info(
          { maxArtifactDirBytes: this.config.maxArtifactDirBytes, totalSize },
          "artifact 目录容量超过上限，已清理最旧缓存。"
        );
        return;
      }
    }

    entries = await this.listArtifactDirEntries();
    totalSize = entries.reduce((total, entry) => total + entry.size, 0);
    if (totalSize > this.config.maxArtifactDirBytes) {
      throw toArtifactDirLimitError(this.config.maxArtifactDirBytes);
    }
  }
}
