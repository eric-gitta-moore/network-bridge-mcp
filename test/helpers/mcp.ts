import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FastMCP } from "fastmcp";

import { createSilentLogger, type BridgeLogger } from "../../src/app/logger.js";
import { startFastMcpServer } from "../../src/app/server.js";
import type { BridgeConfig } from "../../src/app/types.js";
import { ArtifactStore } from "../../src/domain/artifacts/artifactStore.js";

/** 测试 bridge 服务与 MCP client 的组合句柄。 */
export interface TestBridge {
  artifactStore: ArtifactStore;
  client: Client;
  close: () => Promise<void>;
  server: FastMCP;
  url: string;
}

/** 启动真实 FastMCP bridge，并创建已连接的 MCP client。 */
export async function startBridgeWithClient(config: BridgeConfig, logger: BridgeLogger = createSilentLogger()): Promise<TestBridge> {
  const artifactStore = new ArtifactStore(config, logger);
  await artifactStore.initialize();
  const server = await startFastMcpServer(config, artifactStore, logger);
  const transport = new StreamableHTTPClientTransport(new URL(`http://${config.host}:${config.port}${config.endpoint}`));
  const client = new Client({ name: "network-bridge-mcp-test", version: "0.0.1" });
  await client.connect(transport);

  return {
    artifactStore,
    client,
    server,
    url: `http://${config.host}:${config.port}${config.endpoint}`,
    close: async () => {
      await client.close().catch(() => undefined);
      await server.stop().catch(() => undefined);
      artifactStore.dispose();
    }
  };
}

/** 解析工具返回的第一段文本 JSON。 */
export function parseToolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const text = result.content.find((item) => item.type === "text")?.text;
  if (!text) {
    throw new Error("工具结果中没有文本 JSON。");
  }

  return JSON.parse(text) as Record<string, unknown>;
}
