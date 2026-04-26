import { describe, expect, it } from "vitest";

import {
  addJsonContentType,
  buildRequestBody,
  readBoundedBody,
  serializeResponseHeaders,
  shouldBypassProxy,
  splitNoProxyEntry,
  isTextualMimeType
} from "../../src/domain/http/httpClient.js";

describe("network", () => {
  it("序列化响应头时会保留原始响应头", () => {
    const headers = new Headers({ "content-type": "text/plain", "set-cookie": "a=b" });
    expect(serializeResponseHeaders(headers)).toEqual({ "content-type": "text/plain", "set-cookie": "a=b" });
  });

  it("构造请求体时要求 bodyText、bodyBase64、json 互斥", () => {
    expect(buildRequestBody({ bodyText: "hello" })).toBe("hello");
    expect(Buffer.from(buildRequestBody({ bodyBase64: Buffer.from("hi").toString("base64") }) as Buffer).toString()).toBe("hi");
    expect(buildRequestBody({ json: { ok: true } })).toBe(JSON.stringify({ ok: true }));
    expect(() => buildRequestBody({ bodyText: "hello", json: {} })).toThrow("Provide only one");
  });

  it("json 请求会在缺失 content-type 时补充 JSON header", () => {
    expect(addJsonContentType(undefined, true)).toEqual({ "content-type": "application/json" });
    expect(addJsonContentType({ "Content-Type": "application/custom" }, true)).toEqual({ "Content-Type": "application/custom" });
    expect(addJsonContentType({ accept: "application/json" }, false)).toEqual({ accept: "application/json" });
  });

  it("识别可以按 UTF-8 文本读取的 MIME type", () => {
    expect(isTextualMimeType("text/plain")).toBe(true);
    expect(isTextualMimeType("application/json")).toBe(true);
    expect(isTextualMimeType("application/octet-stream")).toBe(false);
  });

  it("按字节上限读取响应体并标记截断", async () => {
    const result = await readBoundedBody(new Response("abcdef"), 3);
    expect(Buffer.from(result.bytes).toString()).toBe("abc");
    expect(result.truncated).toBe(true);
  });

  it("按 no_proxy 规则判断是否绕过代理", () => {
    expect(splitNoProxyEntry("[::1]:8080")).toEqual({ host: "::1", port: "8080" });
    expect(shouldBypassProxy("http://127.0.0.1:3000/path", "localhost,127.0.0.1,::1")).toBe(true);
    expect(shouldBypassProxy("https://api.github.com/", ".github.com")).toBe(true);
    expect(shouldBypassProxy("https://example.com/", ".github.com")).toBe(false);
  });
});
