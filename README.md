# network-bridge-mcp

`network-bridge-mcp` 是一个基于 Streamable HTTP 的 MCP 服务，用来让运行在 networkless sandbox 里的 Agent 通过 MCP 工具访问网络。

它刻意不暴露 shell，也不做原始 TCP/SOCKS 代理。所有网络访问都通过 MCP tool 显式发起，下载结果通过 artifact 句柄分块传回调用方。

## 技术方案

### 技术栈

- Node.js 22 + TypeScript
- `fastmcp`：负责 MCP Server、Streamable HTTP transport、tool 注册和健康检查
- `@modelcontextprotocol/sdk`：作为 FastMCP 的底层协议实现依赖
- `zod`：定义和校验 MCP tool 入参
- `undici`：执行 HTTP(S) 请求，并支持 HTTP/SOCKS 代理
- `pino` / `pino-pretty`：输出结构化日志和本地可读日志
- Node 文件系统 API：保存和读取 artifact

当前服务使用 FastMCP 的 `httpStream` transport 暴露 MCP endpoint，由 FastMCP 管理 Streamable HTTP session。代码按应用装配层、领域层和 MCP 适配层拆分，领域层不依赖 MCP 协议细节。

### 目录结构

```text
src
├── index.ts
├── app
│   ├── config.ts
│   ├── errors.ts
│   ├── logger.ts
│   ├── server.ts
│   └── types.ts
├── domain
│   ├── artifacts
│   │   ├── artifactStore.ts
│   │   └── types.ts
│   ├── downloads
│   │   ├── downloadJobStore.ts
│   │   └── types.ts
│   └── http
│       ├── httpClient.ts
│       └── types.ts
└── mcp
    └── tools
        ├── artifactTools.ts
        ├── downloadJobTools.ts
        ├── shared.ts
        ├── webDownloadTool.ts
        └── webRequestTool.ts
```

- `app`：配置解析、错误模型、日志基础设施、FastMCP 服务装配和启动参数。
- `domain/http`：HTTP 请求、超时、取消、响应体读取和请求体构造。
- `domain/artifacts`：artifact 文件保存、分块读取、删除和过期清理。
- `domain/downloads`：异步下载任务状态、进度、取消和结果管理。
- `mcp/tools`：MCP tool 参数校验、领域能力调用和 JSON 结果包装。

### MCP 工具

- `web_request`：执行 HTTP(S) 请求，并把小响应体内联返回。该工具硬限制 1 MiB，超过后会提示改用下载 artifact 链路。
- `web_download`：同步把小文件下载到 MCP 服务端 artifact store，并返回 `artifactId`。该工具硬限制 1 MiB，超过后会提示改用异步下载。
- `web_download_start`：后台启动下载任务，立即返回 `jobId`，适合大文件或慢网络。默认最大 1 GiB，可在服务启动时通过 `--max-artifact-bytes` 调整。
- `web_download_status`：查询后台下载任务状态、进度和完成后的 artifact 信息。
- `web_download_cancel`：取消仍在排队或执行中的后台下载任务。
- `web_read_artifact`：按 `offset` 和 `length` 分块读取 artifact，支持 `base64` 和 `utf8`。
- `web_delete_artifact`：删除服务端 artifact store 中的 artifact。

### 日志模型

服务使用 `pino` 输出结构化日志，默认写入 `stderr`，避免污染 MCP 协议输出。默认日志格式是 `pretty`，适合本地开发；如果需要接入日志采集，可以使用 `--log-format json`。

日志会覆盖这些关键路径：

- 服务启动、关闭和运行配置摘要。
- 入站 HTTP 请求开始、完成、失败、状态码和耗时，包括 `/mcp` 这类 MCP 协议 endpoint。
- MCP tool 调用开始、完成、失败和耗时。
- HTTP 请求开始、响应头返回、网络失败、超时和代理选择。
- 异步下载任务创建、执行、完成、失败和取消。
- artifact 保存、读取触发过期删除、显式删除、TTL 清理和目录容量清理。

默认会隐藏 `Authorization`、`Cookie`、`Proxy-Authorization`、URL query/hash、代理账号密码，以及 `bodyText`、`bodyBase64`、`json` 等请求体入参。只有在本地排查问题时才建议开启 `--log-sensitive`。

### 异步下载模型

对于 GitHub archive、模型权重、压缩包这类可能耗时较长或超过 1 MiB 的文件，建议优先使用异步下载：

```text
web_download_start -> web_download_status -> web_read_artifact
```

`web_download_start` 会立即返回任务句柄：

```json
{
  "job": {
    "id": "...",
    "status": "queued",
    "url": "https://example.com/archive.zip",
    "bytesReceived": 0
  },
  "statusTool": "web_download_status",
  "cancelTool": "web_download_cancel"
}
```

调用方轮询 `web_download_status`。任务成功后，状态会变成 `succeeded`，并返回 artifact 信息：

```json
{
  "job": {
    "id": "...",
    "status": "succeeded",
    "bytesReceived": 12345,
    "totalBytes": 12345,
    "artifact": {
      "id": "...",
      "filename": "archive.zip",
      "size": 12345,
      "sha256": "...",
      "expiresAt": "..."
    },
    "readTool": "web_read_artifact"
  }
}
```

如果任务仍在执行，可以继续轮询；如果不再需要，可以调用 `web_download_cancel` 取消。

## Artifact 传输模型

`web_download` 和异步下载任务不会把 MCP 服务端的本地路径返回给调用方，因为 Streamable HTTP 场景下调用方通常无法访问服务端文件系统。服务端也不会注册 MCP resource，下载内容统一通过 `web_read_artifact` 工具分块获取。

下载完成后返回的是一个 artifact 句柄：

```json
{
  "artifact": {
    "id": "...",
    "filename": "archive.tgz",
    "size": 12345,
    "sha256": "...",
    "expiresAt": "..."
  },
  "readTool": "web_read_artifact"
}
```

调用方需要循环调用 `web_read_artifact`，直到返回的 `eof` 为 `true`，再在自己的环境中重建文件。

## 使用方式

安装依赖：

```bash
npm install
```

开发模式启动：

```bash
npm run dev -- --port 8765
```

查看命令行帮助：

```bash
npm run dev -- --help
```

构建并启动：

```bash
npm run build
npm start -- --port 8765
```

运行测试：

```bash
npm run test
npm run test:unit
npm run test:integration
```

默认 MCP endpoint：

```text
http://127.0.0.1:8765/mcp
```

健康检查 endpoint：

```text
http://127.0.0.1:8765/healthz
```

## 常用配置

CLI 参数也可以通过对应的 `MCP_BRIDGE_*` 环境变量传入。

示例：

```bash
npm run dev -- \
  --host 127.0.0.1 \
  --port 8765 \
  --artifact-dir ./.cache/artifacts
```

常用参数：

- `--host`：MCP HTTP 服务监听地址。
- `--port`：MCP HTTP 服务监听端口。
- `--endpoint`：MCP endpoint 路径。
- `--max-artifact-bytes`：异步下载任务可保存 artifact 的最大字节数，默认 1 GiB。同步 `web_download` 固定限制为 1 MiB。
- `--max-artifact-dir-bytes`：artifact 缓存目录允许占用的最大磁盘字节数，默认 5 GiB；超过后会优先清理过期和最旧缓存。
- `--default-timeout-ms`：网络请求默认超时时间。
- `--max-timeout-ms`：网络请求超时时间上限。
- `--default-read-chunk-bytes`：`web_read_artifact` 默认读取分块大小，默认 1 MiB。
- `--max-read-chunk-bytes`：`web_read_artifact` 单次读取分块上限，默认 10 MiB。
- `--artifact-dir`：服务端 artifact 存储目录。如果希望保存在仓库目录内，建议使用 `./.cache/artifacts`，避免和源码目录 `src/domain/artifacts` 混淆。
- `--artifact-ttl-ms`：artifact 缓存过期时间，默认 1 小时；后台清理会定期删除过期文件。
- `--max-artifacts`：本地 artifact store 保留的 artifact 数量上限。
- `--proxy-url`：出站 HTTP(S) 请求使用的代理地址。未显式传入时会自动读取 `MCP_BRIDGE_PROXY_URL`、`HTTPS_PROXY`、`https_proxy`、`HTTP_PROXY`、`http_proxy`、`ALL_PROXY`、`all_proxy`。
- `--no-proxy`：不走代理的 host 列表，逗号分隔。默认是 `localhost,127.0.0.1,::1`。
- `--log-level`：日志等级，可选 `silent`、`error`、`warn`、`info`、`debug`、`trace`，默认 `info`。
- `--log-format`：日志格式，可选 `pretty`、`json`，默认 `pretty`。
- `--log-file`：日志文件路径；不传时输出到 `stderr`。
- `--log-sensitive`：允许日志输出敏感字段，默认关闭，仅建议本地调试使用。

日志配置也支持环境变量：

```text
MCP_BRIDGE_LOG_LEVEL
MCP_BRIDGE_LOG_FORMAT
MCP_BRIDGE_LOG_FILE
MCP_BRIDGE_LOG_SENSITIVE
```
