import type { FastMCP } from "fastmcp";
import * as z from "zod/v4";

import { ArtifactEncodingSchema, errorToolResult, jsonToolResult, withToolLogging, type BridgeToolServices } from "./shared.js";

/** 在 FastMCP 服务实例上注册 artifact 读取和删除工具。 */
export function registerArtifactTools(server: FastMCP, services: BridgeToolServices): void {
  const { artifactStore, config } = services;

  server.addTool({
    name: "web_read_artifact",
    description: "Read a downloaded artifact in bounded chunks so callers can reconstruct files locally.",
    annotations: {
      title: "Read Downloaded Artifact",
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true
    },
    parameters: z.object({
      artifactId: z.string().min(1).describe("Artifact ID returned by web_download."),
      offset: z.number().int().nonnegative().default(0).describe("Byte offset to start reading from."),
      length: z.number().int().positive().optional().describe("Maximum bytes to read."),
      encoding: ArtifactEncodingSchema.describe("Chunk encoding.")
    }),
    execute: async (args) => withToolLogging("web_read_artifact", services, args as Record<string, unknown>, async () => {
      try {
        const chunk = await artifactStore.readChunk(
          args.artifactId,
          args.offset,
          args.length ?? config.defaultReadChunkBytes,
          args.encoding
        );
        return jsonToolResult({
          ok: true,
          ...chunk
        });
      } catch (error) {
        return errorToolResult(error);
      }
    })
  });

  server.addTool({
    name: "web_delete_artifact",
    description: "Delete a downloaded artifact from the MCP server artifact store.",
    annotations: {
      title: "Delete Downloaded Artifact",
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      readOnlyHint: false
    },
    parameters: z.object({
      artifactId: z.string().min(1).describe("Artifact ID returned by web_download.")
    }),
    execute: async ({ artifactId }) => withToolLogging("web_delete_artifact", services, { artifactId }, async () => {
      try {
        const artifact = await artifactStore.deleteArtifact(artifactId);
        return jsonToolResult({
          ok: true,
          deleted: artifact
        });
      } catch (error) {
        return errorToolResult(error);
      }
    })
  });
}
