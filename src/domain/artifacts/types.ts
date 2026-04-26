/** 下载 artifact 记录的元数据。 */
export interface ArtifactMetadata {
  id: string;
  filename: string;
  path: string;
  sourceUrl: string;
  finalUrl: string;
  mimeType: string;
  size: number;
  sha256: string;
  createdAt: string;
  expiresAt: string;
}

/** 可以返回给 MCP 调用方、且不会泄露服务端本地路径的元数据。 */
export type PublicArtifactMetadata = Omit<ArtifactMetadata, "path">;

/** artifact 分块读取器返回的结果。 */
export interface ArtifactChunk {
  artifactId: string;
  offset: number;
  nextOffset: number;
  length: number;
  eof: boolean;
  encoding: "base64" | "utf8";
  data: string;
}
