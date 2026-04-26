import { FastMCP } from "fastmcp";

import type { ArtifactStore } from "../domain/artifacts/artifactStore.js";
import { DownloadJobStore } from "../domain/downloads/downloadJobStore.js";
import { registerArtifactTools } from "../mcp/tools/artifactTools.js";
import { registerDownloadJobTools } from "../mcp/tools/downloadJobTools.js";
import { registerWebDownloadTool } from "../mcp/tools/webDownloadTool.js";
import { registerWebRequestTool } from "../mcp/tools/webRequestTool.js";
import { createSilentLogger, type BridgeLogger } from "./logger.js";
import type { BridgeConfig } from "./types.js";

/** 暴露给客户端的稳定 MCP 服务名称。 */
export const SERVER_NAME = "mcp-network-bridge";

/** 暴露在 MCP initialize 元数据中的包版本。 */
export const SERVER_VERSION = "0.1.0";

/** FastMCP HTTP Stream transport 暴露的健康检查端点。 */
export const HEALTH_ENDPOINT = "/healthz";

/** 创建 FastMCP 服务并注册 bridge 的工具。 */
export function createBridgeServer(config: BridgeConfig, artifactStore: ArtifactStore, logger: BridgeLogger = createSilentLogger()): FastMCP {
  const server = new FastMCP({
    name: SERVER_NAME,
    version: SERVER_VERSION,
    health: {
      enabled: true,
      path: HEALTH_ENDPOINT,
      message: "ok",
      status: 200
    }
  });
  const downloadJobStore = new DownloadJobStore(config, artifactStore, logger);
  const services = { config, artifactStore, downloadJobStore, logger };

  registerWebRequestTool(server, services);
  registerWebDownloadTool(server, services);
  registerDownloadJobTools(server, services);
  registerArtifactTools(server, services);

  return server;
}

/** 使用 FastMCP 的 Streamable HTTP transport 启动 bridge。 */
export async function startFastMcpServer(
  config: BridgeConfig,
  artifactStore: ArtifactStore,
  logger: BridgeLogger = createSilentLogger()
): Promise<FastMCP> {
  const server = createBridgeServer(config, artifactStore, logger);
  const serverLogger = logger.child({ module: "server" });
  serverLogger.info({ host: config.host, port: config.port, endpoint: config.endpoint }, "正在启动 Streamable HTTP MCP 服务。");
  await server.start({
    transportType: "httpStream",
    httpStream: {
      host: config.host,
      port: config.port,
      endpoint: config.endpoint as `/${string}`,
      enableJsonResponse: true,
      stateless: false
    }
  });
  serverLogger.info({ host: config.host, port: config.port, endpoint: config.endpoint }, "Streamable HTTP MCP 服务已启动。");

  return server;
}
