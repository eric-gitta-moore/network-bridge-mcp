import { describe, expect, it } from "vitest";

import {
  DEFAULT_ARTIFACT_TTL_MS,
  DEFAULT_LOG_FORMAT,
  DEFAULT_LOG_LEVEL,
  DEFAULT_MAX_ARTIFACT_DIR_BYTES,
  DEFAULT_MAX_READ_CHUNK_BYTES,
  DEFAULT_READ_CHUNK_BYTES,
  createConfigCommand,
  loadConfig,
  normalizeEndpoint,
  parseBoolean,
  parseInteger,
  parseLogFormat,
  parseLogLevel,
  resolveProxyUrl
} from "../../src/app/config.js";

describe("config", () => {
  it("解析整数时会回退非法值和低于下限的值", () => {
    expect(parseInteger("42", 1, 1)).toBe(42);
    expect(parseInteger("0", 7, 1)).toBe(7);
    expect(parseInteger("abc", 7, 1)).toBe(7);
  });

  it("解析布尔值时支持常见环境变量写法", () => {
    expect(parseBoolean("true", false)).toBe(true);
    expect(parseBoolean("1", false)).toBe(true);
    expect(parseBoolean("off", true)).toBe(false);
    expect(parseBoolean("bad", true)).toBe(true);
  });

  it("解析日志配置时非法值会回退默认值", () => {
    expect(parseLogLevel("debug")).toBe("debug");
    expect(parseLogLevel("bad")).toBe(DEFAULT_LOG_LEVEL);
    expect(parseLogFormat("json")).toBe("json");
    expect(parseLogFormat("bad")).toBe(DEFAULT_LOG_FORMAT);
  });

  it("规范化 endpoint 时会补充前导斜杠", () => {
    expect(normalizeEndpoint("mcp")).toBe("/mcp");
    expect(normalizeEndpoint("/bridge")).toBe("/bridge");
  });

  it("从 CLI 和环境变量加载配置，并让 CLI 优先", () => {
    const config = loadConfig(["--port", "9999", "--artifact-dir", "/tmp/artifacts"], {
      MCP_BRIDGE_PORT: "8888",
      MCP_BRIDGE_MAX_ARTIFACT_BYTES: "1234",
      MCP_BRIDGE_MAX_ARTIFACT_DIR_BYTES: "5678",
      MCP_BRIDGE_LOG_LEVEL: "debug",
      MCP_BRIDGE_LOG_FORMAT: "json"
    });

    expect(config.port).toBe(9999);
    expect(config.artifactDir).toBe("/tmp/artifacts");
    expect(config.maxArtifactBytes).toBe(1234);
    expect(config.maxArtifactDirBytes).toBe(5678);
    expect(config.logLevel).toBe("debug");
    expect(config.logFormat).toBe("json");
  });

  it("CLI 日志参数优先于环境变量", () => {
    const config = loadConfig(["--log-level", "trace", "--log-format", "pretty", "--log-file", "/tmp/bridge.log", "--log-sensitive"], {
      MCP_BRIDGE_LOG_LEVEL: "error",
      MCP_BRIDGE_LOG_FORMAT: "json",
      MCP_BRIDGE_LOG_FILE: "/tmp/env.log",
      MCP_BRIDGE_LOG_SENSITIVE: "false"
    });

    expect(config.logLevel).toBe("trace");
    expect(config.logFormat).toBe("pretty");
    expect(config.logFile).toBe("/tmp/bridge.log");
    expect(config.logSensitive).toBe(true);
  });

  it("help 文案包含核心启动参数", () => {
    const help = createConfigCommand().helpInformation();
    expect(help).toContain("Usage: network-bridge-mcp [options]");
    expect(help).toContain("--host <host>");
    expect(help).toContain("--artifact-dir <path>");
    expect(help).toContain("--log-level <level>");
  });

  it("默认 artifact 读取分块为 1 MiB，单次读取上限为 10 MiB", () => {
    expect(DEFAULT_READ_CHUNK_BYTES).toBe(1024 * 1024);
    expect(DEFAULT_MAX_READ_CHUNK_BYTES).toBe(10 * 1024 * 1024);
  });

  it("默认 artifact TTL 为一小时，目录容量上限为 5 GiB", () => {
    expect(DEFAULT_ARTIFACT_TTL_MS).toBe(60 * 60 * 1000);
    expect(DEFAULT_MAX_ARTIFACT_DIR_BYTES).toBe(5 * 1024 * 1024 * 1024);
  });

  it("从显式参数和常见环境变量解析代理配置", () => {
    expect(resolveProxyUrl({}, { https_proxy: "http://127.0.0.1:7897" })).toBe("http://127.0.0.1:7897");
    expect(resolveProxyUrl({ proxyUrl: "http://127.0.0.1:8080" }, { https_proxy: "http://127.0.0.1:7897" })).toBe(
      "http://127.0.0.1:8080"
    );

    const config = loadConfig(["--no-proxy", "example.com"], {
      http_proxy: "http://127.0.0.1:7897"
    });
    expect(config.proxyUrl).toBe("http://127.0.0.1:7897");
    expect(config.noProxy).toBe("example.com");
  });
});
