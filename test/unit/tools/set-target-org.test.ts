import { beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_ORG, MOCK_ORG_DEFAULT } from "../../helpers/fixtures.js";
import type { SfOrg } from "../../../src/salesforce/cli.js";

// set_target_org with the real org checks (auth.ts) over a mocked sf CLI. A client that can't
// tell whether the org was set would work on in no org, or in the sf CLI's default one.
const cli = vi.hoisted(() => ({
  isSfCliInstalled: vi.fn(),
  getSfCliVersion: vi.fn(),
  listOrgs: vi.fn(),
}));
vi.mock("../../../src/salesforce/cli.js", () => cli);

import { register } from "../../../src/tools/salesforce-org.js";
import {
  clearTargetOrg,
  getTargetOrg,
  invalidateSetupStatus,
  setTargetOrg,
} from "../../../src/salesforce/auth.js";

type Result = { content: { text: string }[]; isError?: boolean };
type Handler = (args: Record<string, unknown>) => Promise<Result>;
const tools = new Map<string, Handler>();
register({
  tool: (name: string, _d: string, _s: unknown, fn: Handler) => tools.set(name, fn),
} as never);

const setTarget = (org: string) => tools.get("set_target_org")!({ org });
const loggedIn = (orgs: SfOrg[]) =>
  cli.listOrgs.mockResolvedValue({
    success: true,
    data: { nonScratchOrgs: orgs, scratchOrgs: [] },
  });

beforeEach(() => {
  clearTargetOrg();
  invalidateSetupStatus();
  cli.isSfCliInstalled.mockResolvedValue(true);
  cli.getSfCliVersion.mockResolvedValue({ success: true, data: "2.30.0" });
});

describe("set_target_org", () => {
  it("sets an org named by any of its aliases, not only the newest", async () => {
    loggedIn([{ ...MOCK_ORG, alias: "newer", aliases: ["older", "newer"] }, MOCK_ORG_DEFAULT]);

    const res = await setTarget("older");
    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toContain("Target org set to: **older**");
    expect(getTargetOrg()).toBe("older");
  });

  it("is an error, and keeps the org already set, when the org isn't logged in", async () => {
    setTargetOrg("my-lsc-org");
    loggedIn([MOCK_ORG, MOCK_ORG_DEFAULT]);

    const res = await setTarget("nobody");
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("Org 'nobody' not found.");
    expect(getTargetOrg()).toBe("my-lsc-org");
  });

  it("is an error that says why when the logins can't be read", async () => {
    cli.listOrgs.mockResolvedValue({ success: false, error: "The sf command was stopped" });

    const res = await setTarget("my-lsc-org");
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("The sf command was stopped");
    expect(getTargetOrg()).toBeUndefined();
  });

  it("is an error when there are no logins", async () => {
    loggedIn([]);

    const res = await setTarget("my-lsc-org");
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("no authenticated orgs found");
  });

  it("is an error when the sf CLI isn't installed", async () => {
    cli.isSfCliInstalled.mockResolvedValue(false);

    const res = await setTarget("my-lsc-org");
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("Salesforce CLI is not installed");
  });
});
