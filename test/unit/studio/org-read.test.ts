import { afterEach, describe, it, expect, vi } from "vitest";
import {
  ORG_READ_MAX_BYTES,
  orgRead,
  parseReadPath,
  type OrgReadDeps,
} from "../../../src/studio/org-read.js";
import { register } from "../../../src/tools/studio.js";

const path = (input: string, params?: Record<string, string>) => {
  const r = parseReadPath(input, params);
  if (!r.ok) throw new Error(r.error);
  return r.path;
};
const refused = (input: string, params?: Record<string, string>) => {
  const r = parseReadPath(input, params);
  if (r.ok) throw new Error(`expected a refusal, got ${r.path}`);
  return r.error;
};

describe("parseReadPath", () => {
  it("takes the paths the setup's reads use", () => {
    expect(path("headless/metadata?type=QuoteSettings&fullName=Quote")).toBe(
      "headless/metadata?type=QuoteSettings&fullName=Quote"
    );
    expect(path("setup/org/preferences/InventoryCountEnabled")).toBe(
      "setup/org/preferences/InventoryCountEnabled"
    );
    expect(path("/sobjects/Account/describe")).toBe("sobjects/Account/describe");
    expect(path("tooling/query", { q: "SELECT Metadata FROM CurrencySettings" })).toBe(
      "tooling/query?q=SELECT%20Metadata%20FROM%20CurrencySettings"
    );
    expect(path("tooling/sobjects/LifeSciConfigAssignment/describe")).toBe(
      "tooling/sobjects/LifeSciConfigAssignment/describe"
    );
    expect(path("connect/organization")).toBe("connect/organization");
    expect(path("ui-api/list-info/Visit/All_Visit")).toBe("ui-api/list-info/Visit/All_Visit");
    expect(path("tabs/")).toBe("tabs");
    expect(path("metadata/deployRequest/0AfXX0000000001")).toBe(
      "metadata/deployRequest/0AfXX0000000001"
    );
    expect(path("queryAll", { q: "SELECT Id FROM Quote" })).toBe(
      "queryAll?q=SELECT%20Id%20FROM%20Quote"
    );
  });

  it("drops the version of a full path, such as a query's next page", () => {
    expect(path("/services/data/v70.0/query/01gXX0000000001-2000")).toBe(
      "query/01gXX0000000001-2000"
    );
    expect(path("/services/data/v58.0/tooling/query/01gXX0000000001-2000")).toBe(
      "tooling/query/01gXX0000000001-2000"
    );
  });

  it("encodes params and spaces, and keeps an already encoded query", () => {
    expect(path("query", { q: "SELECT Id FROM Account WHERE Name LIKE '%Acme & Co%'" })).toBe(
      "query?q=SELECT%20Id%20FROM%20Account%20WHERE%20Name%20LIKE%20'%25Acme%20%26%20Co%25'"
    );
    expect(path("query?q=SELECT Id FROM Account")).toBe("query?q=SELECT%20Id%20FROM%20Account");
    expect(path("query?q=SELECT+Id+FROM+Account")).toBe("query?q=SELECT+Id+FROM+Account");
    expect(path("headless/metadata?type=QuoteSettings", { fullName: "Quote" })).toBe(
      "headless/metadata?type=QuoteSettings&fullName=Quote"
    );
  });

  it("refuses paths that aren't on the list, including ones that act", () => {
    for (const p of [
      "tooling/executeAnonymous?anonymousBody=delete [SELECT Id FROM Account];",
      "tooling/runTestsAsynchronous",
      "composite/sobjects",
      "actions/standard/emailSimple",
      "process/rules",
      "limits",
      "Query?q=SELECT Id FROM Account",
      "toolingX/query",
      "queryX",
    ]) {
      expect(refused(p)).toMatch(/isn't a path this tool reads/);
    }
  });

  it("refuses full URLs, other services and path tricks", () => {
    expect(refused("https://example.com/services/data/v70.0/query")).toMatch(/not a full URL/);
    expect(refused("//example.com/query")).toMatch(/not a full URL/);
    expect(refused("/services/oauth2/userinfo")).toMatch(/Only paths under/);
    expect(refused("/services/apexrest/anything")).toMatch(/Only paths under/);
    expect(refused("sobjects/../tooling/executeAnonymous")).toMatch(/"\.\."/);
    expect(refused("sobjects/%2e%2e/tooling/executeAnonymous")).toMatch(/"\.\."/);
    expect(refused("sobjects/Account%2F..%2Fx")).toMatch(/character/);
    expect(refused("sobjects//Account")).toMatch(/empty/);
    expect(refused("sobjects/%E0%A4%A")).toMatch(/valid URL encoding/);
    expect(refused("query?q=SELECT Id FROM Account#x")).toMatch(/can't be sent/);
    expect(refused("   ")).toMatch(/Give a path/);
  });

  it("refuses SOQL that locks records or marks them viewed", () => {
    expect(refused("query", { q: "SELECT Id FROM Account LIMIT 1 FOR UPDATE" })).toMatch(
      /FOR UPDATE/
    );
    expect(refused("query?q=SELECT+Id+FROM+Account+FOR+VIEW")).toMatch(/FOR VIEW/);
    expect(refused("tooling/query", { q: "SELECT Id FROM ApexClass for reference" })).toMatch(
      /FOR REFERENCE/
    );
    expect(path("query", { q: "SELECT Id FROM Account WHERE Name = 'Ready for view'" })).toContain(
      "query?q="
    );
    expect(
      path("query", { q: "SELECT Id FROM Account WHERE Name = 'It\\'s for update'" })
    ).toContain("query?q=");
    expect(refused("query", { q: "SELECT Id FROM Account WHERE Name = 'x' FOR UPDATE" })).toMatch(
      /FOR UPDATE/
    );
  });

  it("refuses a second q, so a locking one can't follow a plain one", () => {
    expect(
      refused("query?q=SELECT+Id+FROM+Account", { q: "SELECT Id FROM Account FOR VIEW" })
    ).toMatch(/one q/);
    expect(refused("tooling/query?q=SELECT+Id+FROM+ApexClass&q=SELECT+Id+FROM+ApexClass")).toMatch(
      /one q/
    );
  });
});

describe("orgRead", () => {
  const deps = (get: OrgReadDeps["get"]): OrgReadDeps => ({
    versionedPath: async (_org, rest) => `/services/data/v70.0${rest}`,
    get,
  });

  it("reads at the org's version and returns the answer", async () => {
    const get = vi.fn(async () => ({ success: true, data: { isPreferenceEnabled: true } }));
    const r = await orgRead("my-org", "setup/org/preferences/InventoryCountEnabled", deps(get));
    expect(get).toHaveBeenCalledWith(
      "/services/data/v70.0/setup/org/preferences/InventoryCountEnabled",
      "my-org"
    );
    expect(r).toEqual({
      ok: true,
      version: "70.0",
      path: "/services/data/v70.0/setup/org/preferences/InventoryCountEnabled",
      bytes: 28,
      data: { isPreferenceEnabled: true },
    });
  });

  it("passes Salesforce's error back as an answer", async () => {
    const r = await orgRead(
      "my-org",
      "query?q=SELECT+IsoCode+FROM+CurrencyType",
      deps(async () => ({
        success: false,
        error: "INVALID_TYPE: sObject type 'CurrencyType' is not supported.",
      }))
    );
    expect(r).toMatchObject({
      ok: false,
      version: "70.0",
      error: "INVALID_TYPE: sObject type 'CurrencyType' is not supported.",
    });
  });

  it("treats an error list the sf CLI handed back as success as an error", async () => {
    const r = await orgRead(
      "my-org",
      "headless/metadata?type=QuoteSettings",
      deps(async () => ({
        success: true,
        data: [
          {
            errorCode: "INVALID_INPUT",
            message: "Query parameters 'type' and 'fullName' are required",
          },
        ],
      }))
    );
    expect(r).toMatchObject({
      ok: false,
      error: "INVALID_INPUT: Query parameters 'type' and 'fullName' are required",
    });
  });

  it("keeps a plain array answer", async () => {
    const r = await orgRead(
      "my-org",
      "tabs",
      deps(async () => ({ success: true, data: [{ name: "standard-Account" }] }))
    );
    expect(r).toMatchObject({ ok: true, data: [{ name: "standard-Account" }] });
  });

  it("says when a read timed out", async () => {
    const r = await orgRead(
      "my-org",
      "sobjects/Account/describe",
      deps(async () => ({ success: false, error: "Request timed out after 60s", timedOut: true }))
    );
    expect(r).toMatchObject({ ok: false, timedOut: true });
  });

  it("refuses an answer that isn't JSON", async () => {
    const r = await orgRead(
      "my-org",
      "sobjects/ContentVersion/068XX0000000001/VersionData",
      deps(async () => ({ success: true, data: "%PDF-1.7 …" }))
    );
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/JSON only/) });
  });

  it("refuses an answer over the size limit whole, never cut short", async () => {
    const big = { fields: ["x".repeat(ORG_READ_MAX_BYTES)] };
    const r = await orgRead(
      "my-org",
      "sobjects/Account/describe",
      deps(async () => ({ success: true, data: big }))
    );
    expect(r.ok).toBe(false);
    expect(r).not.toHaveProperty("data");
    expect(r).toMatchObject({ error: expect.stringMatching(/over the 5 MB limit/) });
  });
});

describe("studio_org_read registration", () => {
  const saved = process.env.LSC_STUDIO_FIXES;
  afterEach(() => {
    if (saved === undefined) delete process.env.LSC_STUDIO_FIXES;
    else process.env.LSC_STUDIO_FIXES = saved;
  });
  const toolNames = () => {
    const names: string[] = [];
    register({ tool: (name: string) => names.push(name) } as never);
    return names;
  };

  it("is registered only when the Electron app starts the server", () => {
    delete process.env.LSC_STUDIO_FIXES;
    expect(toolNames()).not.toContain("studio_org_read");
    process.env.LSC_STUDIO_FIXES = "1";
    expect(toolNames()).toContain("studio_org_read");
  });
});
