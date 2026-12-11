import { describe, expect, it, vi } from "vitest";
import { targetServer } from "../../../src-electron/mcp/org-target.js";

type Answer = { content: { type: string; text: string }[]; isError?: boolean };
const serverAnswering = (answer: (name: string) => Promise<Answer>) => ({
  callTool: vi.fn((name: string, _args: Record<string, unknown>) => answer(name)),
});
const ok: Answer = { content: [{ type: "text", text: "Target org set to: **admin**" }] };
const org = { username: "admin@example.com", target: "admin" };

describe("targetServer", () => {
  it("points the server at its org, then pins the org's API version", async () => {
    const server = serverAnswering(async () => ok);
    await targetServer(server, org, "64.0");
    expect(server.callTool.mock.calls).toEqual([
      ["set_target_org", { org: "admin" }],
      ["studio_set_api_version", { version: "64.0" }],
    ]);
  });

  it("throws the server's reason when it can't set the org, without the list of other orgs", async () => {
    const server = serverAnswering(async () => ({
      isError: true,
      content: [
        {
          type: "text",
          text: "Org 'admin' not found.\n\nAvailable orgs:\n- **other** (other@example.com)",
        },
      ],
    }));
    await expect(targetServer(server, org, "64.0")).rejects.toThrow(
      /^Couldn't connect to admin: Org 'admin' not found\.$/
    );
    expect(server.callTool).toHaveBeenCalledTimes(1);
  });

  it("throws when the server doesn't answer", async () => {
    const server = serverAnswering(async () => {
      throw new Error("Request timed out");
    });
    await expect(targetServer(server, org)).rejects.toThrow(
      "Couldn't connect to admin: Request timed out"
    );
  });

  it("still says something when the server gives no reason", async () => {
    const server = serverAnswering(async () => ({ isError: true, content: [] }));
    await expect(targetServer(server, org)).rejects.toThrow(/^Couldn't connect to admin: .+/);
  });

  it("works on when only the API version can't be pinned", async () => {
    const server = serverAnswering(async (name) =>
      name === "studio_set_api_version" ? { isError: true, content: [] } : ok
    );
    await expect(targetServer(server, org, "64.0")).resolves.toBeUndefined();
  });

  it("leaves a server with no org alone", async () => {
    const server = serverAnswering(async () => ok);
    await targetServer(server, { username: "", target: "" }, "64.0");
    expect(server.callTool).not.toHaveBeenCalled();
  });
});
