import { describe, it, expect, vi, beforeEach } from "vitest";

const spawned = vi.hoisted(() => ({ connects: 0, closes: 0 }));

vi.mock("../../src-electron/mcp/utility-transport.js", () => ({ UtilityProcessTransport: class {} }));
vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: class {
    onclose?: () => void;
    async connect() {
      spawned.connects++;
    }
    async listTools() {
      return { tools: [{ name: "t", description: "", inputSchema: {} }] };
    }
    async callTool() {
      return { content: [] };
    }
    async close() {
      spawned.closes++;
      this.onclose?.();
    }
  },
}));

import { McpClient } from "../../src-electron/mcp/client.js";
import { McpPool } from "../../src-electron/mcp/pool.js";

beforeEach(() => {
  spawned.connects = 0;
  spawned.closes = 0;
});

describe("McpClient.start", () => {
  it("spawns one server however often it is asked, including concurrently", async () => {
    const client = new McpClient();
    await Promise.all([client.start(), client.start()]);
    await client.start();
    await client.start();
    expect(spawned.connects).toBe(1);
  });

  it("spawns again after a stop", async () => {
    const client = new McpClient();
    await client.start();
    await client.stop();
    await client.start();
    expect(spawned.connects).toBe(2);
  });

  it("keeps one server per org across pool gets", async () => {
    const pool = new McpPool(() => new McpClient());
    const org = { username: "Admin@Example.com", target: "admin" };
    const a = await pool.get(org);
    const b = await pool.get({ ...org, username: "admin@example.com" });
    expect(b).toBe(a);
    expect(spawned.connects).toBe(1);
  });

  it("stops a server whose start-up step failed, so none runs half set up, and starts again next time", async () => {
    let fail = true;
    const client = new McpClient(undefined, async () => {
      if (fail) throw new Error("Couldn't connect to admin: Org 'admin' not found.");
    });
    await expect(client.start()).rejects.toThrow("Org 'admin' not found.");
    expect(client.running).toBe(false);
    expect(spawned.closes).toBe(1);

    fail = false;
    await client.start();
    expect(client.running).toBe(true);
    expect(spawned.connects).toBe(2);
  });

  it("drops a pool server that failed to start, so the next get starts a new one", async () => {
    let fail = true;
    const pool = new McpPool(
      () =>
        new McpClient(undefined, async () => {
          if (fail) throw new Error("Couldn't connect to admin");
        })
    );
    const org = { username: "admin@example.com", target: "admin" };
    await expect(pool.get(org)).rejects.toThrow("Couldn't connect to admin");
    expect(pool.running()).toHaveLength(0);
    expect(pool.getTools()).toEqual([]);

    fail = false;
    const client = await pool.get(org);
    expect(client.running).toBe(true);
    expect(pool.running()).toEqual([client]);
  });
});
