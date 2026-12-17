import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const cliPath = path.join(rootDir, "dist", "cli.js");

interface JsonRpcMessage {
  jsonrpc: string;
  id?: number;
  result?: unknown;
  error?: unknown;
}

describe("MCP stdio server integration", () => {
  let child: ChildProcessWithoutNullStreams | null = null;
  const stdoutLines: string[] = [];
  const stderrChunks: string[] = [];
  let buffer = "";

  beforeAll(() => {
    if (!existsSync(cliPath)) {
      throw new Error(`Missing built CLI at ${cliPath}. Run "npm run build" before tests.`);
    }
  });

  afterAll(() => {
    if (child && !child.killed) {
      child.kill();
    }
  });

  function waitForResponse(id: number, timeoutMs = 8000): Promise<JsonRpcMessage> {
    return new Promise((resolve, reject) => {
      const deadline = setTimeout(() => {
        reject(
          new Error(
            `Timed out waiting for JSON-RPC response id=${id}. stdoutLines=${JSON.stringify(stdoutLines)} stderr=${stderrChunks.join("")}`,
          ),
        );
      }, timeoutMs);

      const check = () => {
        for (const line of stdoutLines) {
          try {
            const msg = JSON.parse(line) as JsonRpcMessage;
            if (msg.id === id) {
              clearTimeout(deadline);
              resolve(msg);
              return true;
            }
          } catch {
            // Non-JSON line will be caught by strict stdout assertion below.
          }
        }
        return false;
      };

      if (check()) return;
      const interval = setInterval(() => {
        if (check()) clearInterval(interval);
      }, 25);
    });
  }

  it("initializes over stdio and lists all 3 tools with zero stray stdout output", async () => {
    child = spawn(process.execPath, [cliPath, "mcp"], {
      cwd: rootDir,
      stdio: ["pipe", "pipe", "pipe"],
    });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim().length > 0) {
          stdoutLines.push(line);
        }
      }
    });

    child.stderr.on("data", (chunk: string) => {
      stderrChunks.push(chunk);
    });

    const initReq = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "jank-killer-test", version: "0.1.0" },
      },
    };
    child.stdin.write(`${JSON.stringify(initReq)}\n`);

    const initRes = await waitForResponse(1);
    expect(initRes.error).toBeUndefined();
    expect(initRes.result).toBeDefined();

    const initializedNotif = {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    };
    child.stdin.write(`${JSON.stringify(initializedNotif)}\n`);

    const listReq = {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    };
    child.stdin.write(`${JSON.stringify(listReq)}\n`);

    const listRes = await waitForResponse(2);
    expect(listRes.error).toBeUndefined();

    const result = listRes.result as { tools?: Array<{ name: string }> };
    const toolNames = (result.tools ?? []).map((t) => t.name).sort();
    expect(toolNames).toEqual([
      "audit_scroll_jank",
      "compare_perf",
      "inspect_render_hazards",
    ]);

    // Every single line emitted on stdout MUST be valid JSON-RPC.
    expect(stdoutLines.length).toBeGreaterThanOrEqual(2);
    for (const line of stdoutLines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});
