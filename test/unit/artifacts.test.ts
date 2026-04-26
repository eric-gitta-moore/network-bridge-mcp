import { describe, expect, it } from "vitest";

import {
  ArtifactStore,
  chooseArtifactFilename,
  filenameFromContentDisposition,
  filenameFromUrl,
  sanitizeFilename,
  toPublicArtifactMetadata
} from "../../src/domain/artifacts/artifactStore.js";
import { createTestConfig } from "../helpers/config.js";
import { createTempDir } from "../helpers/tempDir.js";

describe("artifacts", () => {
  it("解析和清理 artifact 文件名", () => {
    expect(filenameFromContentDisposition("attachment; filename=report.txt")).toBe("report.txt");
    expect(filenameFromContentDisposition("attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95.txt")).toBe("测试.txt");
    expect(filenameFromUrl("https://example.com/path/file.bin")).toBe("file.bin");
    expect(sanitizeFilename("../bad name.txt")).toBe("_bad_name.txt");
  });

  it("按显式入参、响应头、URL 顺序选择文件名", () => {
    const response = new Response("x", { headers: { "content-disposition": "attachment; filename=header.txt" } });
    expect(chooseArtifactFilename({ response, sourceUrl: "https://source/a.bin", finalUrl: "https://final/a.bin", filename: "input.txt", maxBytes: 10 })).toBe("input.txt");
    expect(chooseArtifactFilename({ response, sourceUrl: "https://source/a.bin", finalUrl: "https://final/a.bin", maxBytes: 10 })).toBe("header.txt");
  });

  it("保存、读取、删除 artifact，并且 public metadata 不泄露 path", async () => {
    const tempDir = await createTempDir();
    try {
      const store = new ArtifactStore(createTestConfig({ artifactDir: tempDir.path }));
      await store.initialize();
      const metadata = await store.saveResponseArtifact({
        response: new Response("hello artifact", { headers: { "content-type": "text/plain" } }),
        sourceUrl: "https://example.com/source.txt",
        finalUrl: "https://example.com/final.txt",
        maxBytes: 1024
      });

      expect(toPublicArtifactMetadata(metadata)).not.toHaveProperty("path");
      const chunk = await store.readChunk(metadata.id, 6, 8, "utf8");
      expect(chunk.data).toBe("artifact");
      expect(chunk.eof).toBe(true);

      const base64 = await store.readChunk(metadata.id, 0, 5, "base64");
      expect(Buffer.from(base64.data, "base64").toString()).toBe("hello");

      const deleted = await store.deleteArtifact(metadata.id);
      expect(deleted.id).toBe(metadata.id);
      expect(() => store.getArtifact(metadata.id)).toThrow("Artifact was not found");
    } finally {
      await tempDir.cleanup();
    }
  });

  it("超过 maxBytes 时拒绝保存 artifact", async () => {
    const tempDir = await createTempDir();
    try {
      const store = new ArtifactStore(createTestConfig({ artifactDir: tempDir.path }));
      await store.initialize();
      await expect(
        store.saveResponseArtifact({
          response: new Response("too large", { headers: { "content-length": "9" } }),
          sourceUrl: "https://example.com/a",
          finalUrl: "https://example.com/a",
          maxBytes: 4
        })
      ).rejects.toThrow("Content-Length exceeds");
    } finally {
      await tempDir.cleanup();
    }
  });

  it("单个 artifact 超过目录容量上限时拒绝保存", async () => {
    const tempDir = await createTempDir();
    try {
      const store = new ArtifactStore(createTestConfig({ artifactDir: tempDir.path, maxArtifactDirBytes: 4 }));
      await store.initialize();
      await expect(
        store.saveResponseArtifact({
          response: new Response("too large", { headers: { "content-length": "9" } }),
          sourceUrl: "https://example.com/a",
          finalUrl: "https://example.com/a",
          maxBytes: 1024
        })
      ).rejects.toThrow("Artifact directory limit exceeded");
      store.dispose();
    } finally {
      await tempDir.cleanup();
    }
  });

  it("artifact 目录超过容量上限时优先清理最旧文件", async () => {
    const tempDir = await createTempDir();
    try {
      const store = new ArtifactStore(createTestConfig({ artifactDir: tempDir.path, maxArtifactDirBytes: 12 }));
      await store.initialize();
      const first = await store.saveResponseArtifact({
        response: new Response("12345678"),
        sourceUrl: "https://example.com/first",
        finalUrl: "https://example.com/first",
        maxBytes: 1024
      });
      const second = await store.saveResponseArtifact({
        response: new Response("abcdefgh"),
        sourceUrl: "https://example.com/second",
        finalUrl: "https://example.com/second",
        maxBytes: 1024
      });

      expect(() => store.getArtifact(first.id)).toThrow("Artifact was not found");
      expect(store.getArtifact(second.id).id).toBe(second.id);
      store.dispose();
    } finally {
      await tempDir.cleanup();
    }
  });

  it("artifact 过期后读取会报错", async () => {
    const tempDir = await createTempDir();
    try {
      const store = new ArtifactStore(createTestConfig({ artifactDir: tempDir.path, artifactTtlMs: 1 }));
      await store.initialize();
      const metadata = await store.saveResponseArtifact({
        response: new Response("short lived"),
        sourceUrl: "https://example.com/a",
        finalUrl: "https://example.com/a",
        maxBytes: 1024
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(() => store.getArtifact(metadata.id)).toThrow("Artifact has expired");
    } finally {
      await tempDir.cleanup();
    }
  });
});
