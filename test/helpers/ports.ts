import { createServer } from "node:net";

/** 从操作系统获取一个当前可用的本地 TCP 端口。 */
export async function getAvailablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("无法获取可用端口。");
  }

  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
