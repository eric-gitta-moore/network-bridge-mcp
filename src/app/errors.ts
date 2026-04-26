/** 用于预期内、可展示给用户的 MCP 工具失败。 */
export class BridgeError extends Error {
  /** 稳定、机器可读的错误码。 */
  readonly code: string;

  /** 创建带稳定错误码的预期 bridge 错误。 */
  constructor(code: string, message: string) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
  }
}

/** 将未知抛出值转换成可读的错误信息。 */
export function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

/** 将未知抛出值转换成稳定的 bridge 错误码。 */
export function toErrorCode(error: unknown): string {
  if (error instanceof BridgeError) {
    return error.code;
  }

  return "internal_error";
}

/** 判断错误是否来自 AbortController 中止操作。 */
export function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.message.toLowerCase().includes("aborted"));
}

/** 将 AbortController 中止操作转换为明确的请求超时错误。 */
export function toRequestTimeoutError(timeoutMs: number): BridgeError {
  return new BridgeError("request_timeout", `Request timed out after ${timeoutMs}ms.`);
}
