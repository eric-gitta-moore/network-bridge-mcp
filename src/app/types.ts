/** 日志输出等级，等级越低输出越详细。 */
export type LogLevel = "silent" | "error" | "warn" | "info" | "debug" | "trace";

/** 日志输出格式，json 适合机器采集，pretty 适合本地调试。 */
export type LogFormat = "json" | "pretty";

/** Streamable HTTP MCP bridge 的运行时配置。 */
export interface BridgeConfig {
  /** HTTP 服务监听地址。 */
  host: string;
  /** HTTP 服务监听端口。 */
  port: number;
  /** Streamable HTTP MCP endpoint 路径。 */
  endpoint: string;
  /** 工具默认请求超时时间。 */
  defaultTimeoutMs: number;
  /** 工具允许设置的最大请求超时时间。 */
  maxTimeoutMs: number;
  /** 单个异步下载 artifact 允许保存的最大字节数。 */
  maxArtifactBytes: number;
  /** artifact 临时目录允许占用的最大磁盘字节数。 */
  maxArtifactDirBytes: number;
  /** web_read_artifact 默认读取分块大小。 */
  defaultReadChunkBytes: number;
  /** web_read_artifact 单次读取分块大小上限。 */
  maxReadChunkBytes: number;
  /** artifact 文件保存目录。 */
  artifactDir: string;
  /** artifact 和终态下载任务的保留时间。 */
  artifactTtlMs: number;
  /** 当前进程内保留的 artifact 和下载任务数量上限。 */
  maxArtifacts: number;
  /** 出站 HTTP 请求使用的代理地址。 */
  proxyUrl?: string;
  /** 逗号分隔的代理绕过规则。 */
  noProxy: string;
  /** 结构化日志输出等级。 */
  logLevel: LogLevel;
  /** 结构化日志输出格式。 */
  logFormat: LogFormat;
  /** 日志文件路径；为空时输出到 stderr。 */
  logFile?: string;
  /** 是否允许日志输出敏感字段，默认关闭。 */
  logSensitive: boolean;
}
