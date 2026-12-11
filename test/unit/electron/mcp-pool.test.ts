import { describe, it, expect, vi, beforeEach } from "vitest";

// The SDK client and the utility-process transport are stood in for, so a start can be held mid-connect.
const sdk = vi.hoisted(() => ({
  connect: null as null | ((value?: unknown) => void),
  instances: [] as Array<{ close: ReturnType<typeof import("vitest").vi.fn> }>,
}));

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: class {
    onclose?: () => void;
    close = vi.fn(async () => {});
    constructor() {
      sdk.instances.push(this);
    }
    connect() {
      return new Promise((resolve) => (sdk.connect = resolve));
    }
    async listTools() {
      return { tools: [{ name: "run_soql", description: "", inputSchema: { type: "object" } }] };
    }
  },
}));
vi.mock("../../../src-electron/mcp/utility-transport.js", () => ({ UtilityProcessTransport: class {} }));

import { McpClient } from "../../../src-electron/mcp/client.js";
import { McpPool } from "../../../src-electron/mcp/pool.js";

const org = { username: "admin@example.com", target: "demo" };

beforeEach(() => {
  sdk.connect = null;
  sdk.instances.length = 0;
});

describe("McpPool after stopAll", () => {
  it("starts no server, so a call arriving while the app quits leaves nothing running", async () => {
    const create = vi.fn(() => new McpClient("/srv"));
    const pool = new McpPool(create);
    await pool.stopAll();

    await expect(pool.get(org)).rejects.toThrow(/stopped/);
    await expect(pool.host(org).callTool("run_soql", {})).rejects.toThrow(/stopped/);
    expect(create).not.toHaveBeenCalled();
    expect(pool.running()).toEqual([]);
  });
});

describe("McpClient.stop during a start", () => {
  it("closes the server the start brings up and waits for it", async () => {
    const client = new McpClient("/srv");
    const starting = client.start();
    starting.catch(() => {});
    await vi.waitFor(() => expect(sdk.connect).not.toBeNull());

    let stopped = false;
    const stop = client.stop().then(() => (stopped = true));
    await Promise.resolve();
    expect(stopped).toBe(false); // Still waiting on the start.

    sdk.connect!();
    await stop;
    await expect(starting).rejects.toThrow(/stopped while starting/);
    expect(sdk.instances[0].close).toHaveBeenCalled();
    expect(client.running).toBe(false);
  });

  it("starts again normally after a stop", async () => {
    const client = new McpClient("/srv");
    const first = client.start();
    first.catch(() => {});
    await vi.waitFor(() => expect(sdk.connect).not.toBeNull());
    const stop = client.stop();
    sdk.connect!();
    await stop;

    sdk.connect = null;
    const second = client.start();
    await vi.waitFor(() => expect(sdk.connect).not.toBeNull());
    sdk.connect!();
    await second;
    expect(client.running).toBe(true);
    expect(client.getTools().map((t) => t.name)).toEqual(["run_soql"]);
  });
});
