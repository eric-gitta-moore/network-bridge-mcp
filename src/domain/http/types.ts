/** bridge 工具允许使用的 HTTP 方法。 */
export type HttpMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

/** HTTP 请求或响应头的普通对象表示。 */
export type HeaderMap = Record<string, string>;

/** 打开网络响应时使用的选项。 */
export interface OpenResponseOptions {
  url: string;
  method: HttpMethod;
  headers?: HeaderMap;
  body?: BodyInit;
  timeoutMs: number;
  followRedirects: boolean;
  abortSignal?: AbortSignal;
}

/** fetch 打开器返回的响应和清理状态。 */
export interface OpenedResponse {
  response: Response;
  finalUrl: string;
  redirectCount: number;
  cleanup: () => void;
}

/** 按上限读取响应体后返回的结果。 */
export interface BoundedBody {
  bytes: Uint8Array;
  truncated: boolean;
  size: number;
}

/** web_request 响应的最小可序列化结构。 */
export interface WebRequestStructuredResult {
  status: number;
  statusText: string;
  finalUrl: string;
  redirectCount: number;
  headers: HeaderMap;
  mimeType: string;
  bodyEncoding: "utf8" | "base64" | "none";
  body: string;
  size: number;
  truncated: boolean;
}
