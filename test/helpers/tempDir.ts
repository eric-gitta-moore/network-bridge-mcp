import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 测试用临时目录及其清理函数。 */
export interface TestTempDir {
  path: string;
  cleanup: () => Promise<void>;
}

/** 创建测试专用临时目录，并返回幂等清理函数。 */
export async function createTempDir(prefix = "mcp-network-bridge-test-"): Promise<TestTempDir> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  return {
    path,
    cleanup: () => rm(path, { recursive: true, force: true })
  };
}
