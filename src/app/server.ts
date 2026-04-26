import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  RequestListener,
  Server as HttpServer,
  ServerResponse
} from "node:http";
import type { Server as HttpsServer } from "node:https";

import { FastMCP } from "fastmcp";

import type { ArtifactStore } from "../domain/artifacts/artifactStore.js";
import { DownloadJobStore } from "../domain/downloads/downloadJobStore.js";
import { registerArtifactTools } from "../mcp/tools/artifactTools.js";
import { registerDownloadJobTools } from "../mcp/tools/downloadJobTools.js";
import { registerWebDownloadTool } from "../mcp/tools/webDownloadTool.js";
import { registerWebRequestTool } from "../mcp/tools/webRequestTool.js";
import { createSilentLogger, redactHeadersForLog, sanitizeErrorForLog, type BridgeLogger } from "./logger.js";
import type { BridgeConfig } from "./types.js";

/** 暴露给客户端的稳定 MCP 服务名称。 */
export const SERVER_NAME = "network-bridge-mcp";

/** 暴露在 MCP initialize 元数据中的包版本。 */
export const SERVER_VERSION = "0.1.0";

/** FastMCP HTTP Stream transport 暴露的健康检查端点。 */
export const HEALTH_ENDPOINT = "/healthz";

/** 用于修改 Node 内置 HTTP 模块导出的 CommonJS require。 */
const requireNodeModule = createRequire(import.meta.url);

/** Node HTTP/HTTPS createServer 返回的服务实例。 */
type NodeHttpServer = HttpServer | HttpsServer;

/** Node 请求监听器的异步兼容签名，mcp-proxy 内部监听器实际会返回 Promise。 */
type MaybeAsyncRequestListener = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

/** Node HTTP/HTTPS createServer 的宽松函数签名，用于临时包装第三方库内部监听器。 */
type NodeCreateServer = (...args: unknown[]) => NodeHttpServer;

/** 把 Node 入站 header 转成可以写入 JSON 日志的字符串 map。 */
export function incomingHeadersToLogMap(headers: IncomingHttpHeaders): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }

    result[name] = Array.isArray(value) ? value.join(", ") : value;
  }

  return result;
}

/** 从 Node 请求 URL 中提取不含 query 的路径，异常格式会原样回退。 */
export function pathnameFromIncomingUrl(url: string | undefined): string {
  if (!url) {
    return "/";
  }

  try {
    return new URL(url, "http://localhost").pathname;
  } catch {
    return url;
  }
}

/** 包装 Node HTTP 请求监听器，为所有入站请求记录开始、完成和失败日志。 */
export function createHttpRequestLoggingListener(
  listener: MaybeAsyncRequestListener,
  config: BridgeConfig,
  logger: BridgeLogger
): RequestListener {
  return (req: IncomingMessage, res: ServerResponse) => {
    const requestId = randomUUID();
    const requestLogger = logger.child({ module: "httpServer", requestId });
    const startedAt = Date.now();
    const method = req.method ?? "UNKNOWN";
    const path = pathnameFromIncomingUrl(req.url);
    const headers = redactHeadersForLog(incomingHeadersToLogMap(req.headers), config.logSensitive);
    let completionLogged = false;

    const logCompletion = (event: "close" | "finish") => {
      if (completionLogged) {
        return;
      }

      completionLogged = true;
      requestLogger.debug(
        {
          method,
          path,
          status: res.statusCode,
          durationMs: Date.now() - startedAt,
          event
        },
        "HTTP 入站请求完成。"
      );
    };

    const logFailure = (error: unknown) => {
      requestLogger.warn(
        {
          method,
          path,
          durationMs: Date.now() - startedAt,
          error: sanitizeErrorForLog(error)
        },
        "HTTP 入站请求失败。"
      );
    };

    requestLogger.debug({ method, path, headers }, "HTTP 入站请求开始。");
    res.once("finish", () => logCompletion("finish"));
    res.once("close", () => logCompletion("close"));

    try {
      const result = listener(req, res);
      if (result && typeof (result as Promise<void>).catch === "function") {
        void (result as Promise<void>).catch((error: unknown) => {
          logFailure(error);
          if (!res.headersSent && !res.writableEnded) {
            res.writeHead(500).end();
          }
        });
      }
    } catch (error) {
      logFailure(error);
      throw error;
    }
  };
}

/** 在 FastMCP 启动期间临时包装 Node HTTP/HTTPS server，让 MCP endpoint 也能打入站日志。 */
export function installHttpServerRequestLogger(config: BridgeConfig, logger: BridgeLogger): () => void {
  const httpModule = requireNodeModule("node:http") as { createServer: NodeCreateServer };
  const httpsModule = requireNodeModule("node:https") as { createServer: NodeCreateServer };
  const originalHttpCreateServer = httpModule.createServer;
  const originalHttpsCreateServer = httpsModule.createServer;

  const wrapCreateServer =
    (originalCreateServer: NodeCreateServer): NodeCreateServer =>
    (...args: unknown[]) => {
      const listenerIndex = args.findIndex((arg) => typeof arg === "function");
      const nextArgs = [...args];
      if (listenerIndex >= 0) {
        nextArgs[listenerIndex] = createHttpRequestLoggingListener(
          nextArgs[listenerIndex] as MaybeAsyncRequestListener,
          config,
          logger
        );
      }

      return originalCreateServer(...nextArgs);
    };

  httpModule.createServer = wrapCreateServer(originalHttpCreateServer);
  httpsModule.createServer = wrapCreateServer(originalHttpsCreateServer);

  return () => {
    httpModule.createServer = originalHttpCreateServer;
    httpsModule.createServer = originalHttpsCreateServer;
  };
}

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
  const restoreHttpServerRequestLogger = installHttpServerRequestLogger(config, logger);
  try {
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
  } finally {
    restoreHttpServerRequestLogger();
  }
  serverLogger.info({ host: config.host, port: config.port, endpoint: config.endpoint }, "Streamable HTTP MCP 服务已启动。");

  return server;
}
