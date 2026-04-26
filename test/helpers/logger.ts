import { Writable } from "node:stream";

/** 测试中用于捕获 Pino JSON 日志的内存流。 */
export class MemoryLogStream extends Writable {
  /** 已写入的原始日志片段。 */
  readonly chunks: string[] = [];

  /** 接收 Pino 写入的日志文本。 */
  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.chunks.push(chunk.toString());
    callback();
  }
}

/** 等待同步测试里的日志写入完成。 */
export async function waitForLogFlush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

/** 将内存流中的 JSON Lines 日志解析为对象数组。 */
export function parseJsonLogs(stream: MemoryLogStream): Array<Record<string, unknown>> {
  return stream.chunks
    .join("")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}
