import { describe, expect, it } from "vitest";

import {
  REDACTED_LOG_VALUE,
  createBridgeLogger,
  redactHeadersForLog,
  redactProxyUrlForLog,
  redactUrlForLog,
  sanitizeToolArgumentsForLog
} from "../../src/app/logger.js";
import { createTestConfig } from "../helpers/config.js";
import { MemoryLogStream, parseJsonLogs, waitForLogFlush } from "../helpers/logger.js";

describe("logger", () => {
  it("默认会隐藏 URL query、hash 和账号密码", () => {
    expect(redactUrlForLog("https://user:pass@example.com/path?a=1#token", false)).toBe("https://example.com/path");
    expect(redactUrlForLog("https://example.com/path?a=1#token", true)).toBe("https://example.com/path?a=1#token");
  });

  it("默认会隐藏代理地址中的敏感部分", () => {
    expect(redactProxyUrlForLog("http://user:pass@127.0.0.1:7897?token=abc", false)).toBe("http://127.0.0.1:7897/");
  });

  it("默认会隐藏敏感 header 和请求体工具入参", () => {
    expect(
      redactHeadersForLog(
        {
          authorization: "Bearer token",
          cookie: "sid=1",
          accept: "application/json"
        },
        false
      )
    ).toEqual({
      authorization: REDACTED_LOG_VALUE,
      cookie: REDACTED_LOG_VALUE,
      accept: "application/json"
    });

    expect(
      sanitizeToolArgumentsForLog(
        {
          url: "https://example.com/api?token=abc",
          headers: { authorization: "Bearer token" },
          bodyText: "secret"
        },
        false
      )
    ).toEqual({
      url: "https://example.com/api",
      headers: { authorization: REDACTED_LOG_VALUE },
      bodyText: REDACTED_LOG_VALUE
    });
  });

  it("logSensitive 开启时保留调试字段", () => {
    expect(
      sanitizeToolArgumentsForLog(
        {
          url: "https://example.com/api?token=abc",
          headers: { authorization: "Bearer token" },
          bodyText: "secret"
        },
        true
      )
    ).toEqual({
      url: "https://example.com/api?token=abc",
      headers: { authorization: "Bearer token" },
      bodyText: "secret"
    });
  });

  it("创建 JSON logger 时会写入服务基础字段并执行兜底脱敏", async () => {
    const stream = new MemoryLogStream();
    const logger = createBridgeLogger(createTestConfig({ logFormat: "json" }), { destination: stream });
    logger.info(
      {
        headers: { authorization: "Bearer token" },
        proxyUrl: "http://user:pass@127.0.0.1:7897"
      },
      "测试日志"
    );
    await waitForLogFlush();

    const logs = parseJsonLogs(stream);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      service: "mcp-network-bridge",
      version: "0.1.0",
      msg: "测试日志",
      headers: { authorization: REDACTED_LOG_VALUE },
      proxyUrl: REDACTED_LOG_VALUE
    });
  });
});
