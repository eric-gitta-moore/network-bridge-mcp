#!/usr/bin/env node
import { isCliExitError, loadConfig } from "./app/config.js";
import { buildRuntimeConfigLogFields, createBridgeLogger } from "./app/logger.js";
import { startFastMcpServer } from "./app/server.js";
import { ArtifactStore } from "./domain/artifacts/artifactStore.js";

/** 格式化启动时打印的 MCP endpoint URL。 */
export function endpointUrl(host: string, port: number, endpoint: string): string {
  const displayHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  return `http://${displayHost}:${port}${endpoint}`;
}

/** 注册进程信号处理器，用于干净关闭 HTTP 服务。 */
export function registerShutdownHandlers(close: () => Promise<void>): void {
  let closing = false;
  const shutdown = async () => {
    if (closing) {
      return;
    }

    closing = true;
    await close();
  };

  process.on("SIGINT", () => {
    shutdown().catch((error) => {
      console.error("Error during SIGINT shutdown:", error);
      process.exitCode = 1;
    });
  });
  process.on("SIGTERM", () => {
    shutdown().catch((error) => {
      console.error("Error during SIGTERM shutdown:", error);
      process.exitCode = 1;
    });
  });
}

/** 根据进程 CLI 参数和环境变量启动 MCP network bridge。 */
export async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createBridgeLogger(config);
  const url = endpointUrl(config.host, config.port, config.endpoint);
  logger.info(buildRuntimeConfigLogFields(config, url), "已加载 network-bridge-mcp 运行配置。");

  const artifactStore = new ArtifactStore(config, logger);
  await artifactStore.initialize();
  const server = await startFastMcpServer(config, artifactStore, logger);
  logger.info({ endpointUrl: url, artifactDir: config.artifactDir }, "network-bridge-mcp 已开始监听。");

  registerShutdownHandlers(async () => {
    logger.info("正在关闭 network-bridge-mcp。");
    await server.stop();
    artifactStore.dispose();
    logger.info("network-bridge-mcp 已关闭。");
  });
}

main().catch((error) => {
  if (isCliExitError(error)) {
    process.exitCode = error.exitCode;
    return;
  }

  console.error("Failed to start network-bridge-mcp:", error);
  process.exitCode = 1;
});
