import { createServer, type Server, type ServerResponse } from "node:http";

/** 测试目标 HTTP 服务句柄。 */
export interface TestTargetServer {
  baseUrl: string;
  close: () => Promise<void>;
  server: Server;
}

/** 写入纯文本响应。 */
function sendText(res: ServerResponse, text: string): void {
  res.writeHead(200, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": Buffer.byteLength(text)
  });
  res.end(text);
}

/** 启动一个本地目标服务，用来模拟外部 HTTP 站点。 */
export async function startTargetServer(): Promise<TestTargetServer> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    switch (url.pathname) {
      case "/text":
        sendText(res, "hello from target");
        return;
      case "/json":
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, source: "target" }));
        return;
      case "/binary": {
        const data = Buffer.from([0, 1, 2, 3, 4, 255]);
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": data.byteLength,
          "content-disposition": "attachment; filename=binary.bin"
        });
        res.end(data);
        return;
      }
      case "/large-binary": {
        const data = Buffer.alloc(1024 * 1024 + 1, 7);
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": data.byteLength,
          "content-disposition": "attachment; filename=large.bin"
        });
        res.end(data);
        return;
      }
      case "/large":
        sendText(res, "0123456789".repeat(128));
        return;
      case "/slow-body":
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.flushHeaders();
        setTimeout(() => res.end("slow body"), 100);
        return;
      case "/slow-stream": {
        const interval = setInterval(() => {
          res.write(Buffer.alloc(1024, "a"));
        }, 20);
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.on("close", () => clearInterval(interval));
        return;
      }
      case "/redirect":
        res.writeHead(302, { location: "/text" });
        res.end();
        return;
      case "/echo": {
        const chunks: Buffer[] = [];
        req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        req.on("end", () => {
          res.writeHead(200, { "content-type": req.headers["content-type"] ?? "text/plain" });
          res.end(Buffer.concat(chunks));
        });
        return;
      }
      default:
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("无法启动测试目标服务。");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    server,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  };
}
