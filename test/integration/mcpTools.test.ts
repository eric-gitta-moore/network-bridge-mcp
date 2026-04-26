import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBridgeLogger } from "../../src/app/logger.js";
import { createTestConfig } from "../helpers/config.js";
import { MemoryLogStream, parseJsonLogs, waitForLogFlush } from "../helpers/logger.js";
import { startBridgeWithClient, type TestBridge, parseToolJson } from "../helpers/mcp.js";
import { getAvailablePort } from "../helpers/ports.js";
import { createTempDir, type TestTempDir } from "../helpers/tempDir.js";
import { startTargetServer, type TestTargetServer } from "../helpers/targetServer.js";

/** 集成测试里需要断言的下载任务最小结构。 */
interface TestDownloadJob {
  id: string;
  status: string;
  bytesReceived: number;
  artifact?: {
    id: string;
    filename: string;
    size: number;
  };
  error?: {
    code: string;
    message: string;
  };
}

/** 从工具 JSON 结果中取出下载任务结构。 */
function getDownloadJob(payload: Record<string, unknown>): TestDownloadJob {
  return payload.job as TestDownloadJob;
}

/** 等待异步下载任务进入指定状态。 */
async function waitForDownloadJobStatus(testBridge: TestBridge, jobId: string, statuses: string[]): Promise<TestDownloadJob> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const status = await testBridge.client.callTool({
      name: "web_download_status",
      arguments: { jobId }
    });
    const job = getDownloadJob(parseToolJson(status));
    if (statuses.includes(job.status)) {
      return job;
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error(`下载任务没有进入预期状态: ${statuses.join(", ")}`);
}

describe("MCP tools integration", () => {
  let bridge: TestBridge | undefined;
  let logStream: MemoryLogStream | undefined;
  let target: TestTargetServer | undefined;
  let tempDir: TestTempDir | undefined;

  beforeEach(async () => {
    target = await startTargetServer();
    tempDir = await createTempDir();
    const config = createTestConfig({
      port: await getAvailablePort(),
      artifactDir: tempDir.path,
      maxArtifactBytes: 1024 * 1024,
      logFormat: "json",
      logLevel: "debug"
    });
    logStream = new MemoryLogStream();
    bridge = await startBridgeWithClient(config, createBridgeLogger(config, { destination: logStream }));
  });

  afterEach(async () => {
    await bridge?.close();
    await target?.close();
    await tempDir?.cleanup();
  });

  it("web_request 可以请求文本并跟随重定向", async () => {
    const direct = await bridge!.client.callTool({
      name: "web_request",
      arguments: { url: `${target!.baseUrl}/text` }
    });
    const directPayload = parseToolJson(direct);
    expect(directPayload.ok).toBe(true);
    expect(directPayload.status).toBe(200);
    expect(directPayload.body).toBe("hello from target");

    const redirected = await bridge!.client.callTool({
      name: "web_request",
      arguments: { url: `${target!.baseUrl}/redirect` }
    });
    const redirectedPayload = parseToolJson(redirected);
    expect(redirectedPayload.ok).toBe(true);
    expect(redirectedPayload.redirectCount).toBe(1);
    expect(redirectedPayload.finalUrl).toBe(`${target!.baseUrl}/text`);
  });

  it("工具调用会记录开始和完成日志", async () => {
    const direct = await bridge!.client.callTool({
      name: "web_request",
      arguments: { url: `${target!.baseUrl}/text?token=abc`, headers: { authorization: "Bearer token" } }
    });
    expect(parseToolJson(direct).ok).toBe(true);
    await waitForLogFlush();

    const logs = parseJsonLogs(logStream!);
    expect(
      logs.some(
        (log) =>
          log.module === "tool" &&
          log.toolName === "web_request" &&
          log.msg === "MCP 工具调用开始。" &&
          (log.args as { url?: string; headers?: { authorization?: string } }).url === `${target!.baseUrl}/text` &&
          (log.args as { headers?: { authorization?: string } }).headers?.authorization === "[已隐藏]"
      )
    ).toBe(true);
    expect(
      logs.some((log) => log.module === "tool" && log.toolName === "web_request" && log.msg === "MCP 工具调用完成。")
    ).toBe(true);
  });

  it("直接 HTTP 访问会记录入站请求 debug 日志", async () => {
    const rootResponse = await fetch(`${new URL(bridge!.url).origin}/`, {
      headers: { authorization: "Bearer token" }
    });
    expect(rootResponse.status).toBe(404);

    const mcpResponse = await fetch(bridge!.url, {
      headers: {
        authorization: "Bearer token",
        "x-test-request": "direct-mcp"
      }
    });
    await mcpResponse.body?.cancel();
    await waitForLogFlush();

    const logs = parseJsonLogs(logStream!);
    expect(
      logs.some(
        (log) =>
          log.module === "httpServer" &&
          log.msg === "HTTP 入站请求完成。" &&
          log.method === "GET" &&
          log.path === "/" &&
          log.status === 404
      )
    ).toBe(true);
    expect(
      logs.some(
        (log) =>
          log.module === "httpServer" &&
          log.msg === "HTTP 入站请求开始。" &&
          log.method === "GET" &&
          log.path === "/mcp" &&
          (log.headers as { authorization?: string; "x-test-request"?: string }).authorization === "[已隐藏]" &&
          (log.headers as { "x-test-request"?: string })["x-test-request"] === "direct-mcp"
      )
    ).toBe(true);
  });

  it("web_request 超过 inline 上限时提示改用下载工具", async () => {
    const result = await bridge!.client.callTool({
      name: "web_request",
      arguments: { url: `${target!.baseUrl}/large-binary` }
    });
    const payload = parseToolJson(result);
    expect(result.isError).toBe(true);
    expect(payload.error).toMatchObject({ code: "web_request_response_too_large" });
    expect((payload.error as { message: string }).message).toContain("web_download_start");
  });

  it("web_download、web_read_artifact、web_delete_artifact 可以完成下载生命周期", async () => {
    const download = await bridge!.client.callTool({
      name: "web_download",
      arguments: { url: `${target!.baseUrl}/binary` }
    });
    const downloadPayload = parseToolJson(download);
    const artifact = downloadPayload.artifact as { id: string; filename: string; size: number };
    expect(download.isError).not.toBe(true);
    expect(artifact.filename).toBe("binary.bin");
    expect(artifact.size).toBe(6);

    const chunk = await bridge!.client.callTool({
      name: "web_read_artifact",
      arguments: { artifactId: artifact.id, offset: 0, length: 6, encoding: "base64" }
    });
    const chunkPayload = parseToolJson(chunk);
    expect(Buffer.from(chunkPayload.data as string, "base64")).toEqual(Buffer.from([0, 1, 2, 3, 4, 255]));
    expect(chunkPayload.eof).toBe(true);

    const deleted = await bridge!.client.callTool({
      name: "web_delete_artifact",
      arguments: { artifactId: artifact.id }
    });
    expect(parseToolJson(deleted).ok).toBe(true);

    const readAfterDelete = await bridge!.client.callTool({
      name: "web_read_artifact",
      arguments: { artifactId: artifact.id, offset: 0, length: 1, encoding: "base64" }
    });
    expect(readAfterDelete.isError).toBe(true);
    expect(parseToolJson(readAfterDelete).error).toMatchObject({ code: "artifact_not_found" });
  });

  it("web_download 在读取响应体期间超时时返回 request_timeout", async () => {
    const result = await bridge!.client.callTool({
      name: "web_download",
      arguments: { url: `${target!.baseUrl}/slow-body`, timeoutMs: 20 }
    });
    const payload = parseToolJson(result);

    expect(result.isError).toBe(true);
    expect(payload.error).toMatchObject({ code: "request_timeout" });
  });

  it("web_download 超过 1 MiB 时提示改用异步下载工具", async () => {
    const result = await bridge!.client.callTool({
      name: "web_download",
      arguments: { url: `${target!.baseUrl}/large-binary` }
    });
    const payload = parseToolJson(result);

    expect(result.isError).toBe(true);
    expect(payload.error).toMatchObject({ code: "sync_download_too_large" });
    expect((payload.error as { message: string }).message).toContain("web_download_start");
  });

  it("web_download_start 可以后台下载并通过状态查询拿到 artifact", async () => {
    const started = await bridge!.client.callTool({
      name: "web_download_start",
      arguments: { url: `${target!.baseUrl}/binary` }
    });
    const startedJob = getDownloadJob(parseToolJson(started));
    expect(started.isError).not.toBe(true);
    expect(startedJob.id).toBeTruthy();

    const succeededJob = await waitForDownloadJobStatus(bridge!, startedJob.id, ["succeeded"]);
    expect(succeededJob.artifact).toMatchObject({
      filename: "binary.bin",
      size: 6
    });

    const chunk = await bridge!.client.callTool({
      name: "web_read_artifact",
      arguments: { artifactId: succeededJob.artifact!.id, offset: 0, length: 6, encoding: "base64" }
    });
    const chunkPayload = parseToolJson(chunk);
    expect(Buffer.from(chunkPayload.data as string, "base64")).toEqual(Buffer.from([0, 1, 2, 3, 4, 255]));
  });

  it("web_download_start 在后台下载超时时可以通过状态查询看到 request_timeout", async () => {
    const started = await bridge!.client.callTool({
      name: "web_download_start",
      arguments: { url: `${target!.baseUrl}/slow-body`, timeoutMs: 20 }
    });
    const startedJob = getDownloadJob(parseToolJson(started));

    const failedJob = await waitForDownloadJobStatus(bridge!, startedJob.id, ["failed"]);
    expect(failedJob.error).toMatchObject({ code: "request_timeout" });
  });

  it("web_download_start 超过服务端上限时可以通过状态查询看到 async_download_too_large", async () => {
    const started = await bridge!.client.callTool({
      name: "web_download_start",
      arguments: { url: `${target!.baseUrl}/large-binary` }
    });
    const startedJob = getDownloadJob(parseToolJson(started));

    const failedJob = await waitForDownloadJobStatus(bridge!, startedJob.id, ["failed"]);
    expect(failedJob.error).toMatchObject({ code: "async_download_too_large" });
    expect(failedJob.error?.message).toContain("--max-artifact-bytes");
  });

  it("web_download_cancel 可以取消后台下载任务", async () => {
    const started = await bridge!.client.callTool({
      name: "web_download_start",
      arguments: { url: `${target!.baseUrl}/slow-stream` }
    });
    const startedJob = getDownloadJob(parseToolJson(started));
    await waitForDownloadJobStatus(bridge!, startedJob.id, ["running"]);

    const canceled = await bridge!.client.callTool({
      name: "web_download_cancel",
      arguments: { jobId: startedJob.id }
    });
    const canceledJob = getDownloadJob(parseToolJson(canceled));

    expect(canceledJob.status).toBe("canceled");
    expect(canceledJob.error).toMatchObject({ code: "download_canceled" });
  });
});
