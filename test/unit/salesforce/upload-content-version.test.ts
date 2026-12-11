import { afterEach, describe, it, expect, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createMockChildProcess, simulateSfSuccess } from "../../helpers/mock-spawn.js";

vi.mock("child_process", () => ({ spawn: vi.fn(), exec: vi.fn() }));
process.env.LSC_SF_DIRECT = "0";

const { spawn } = await import("child_process");
const { uploadContentVersion } = await import("../../../src/salesforce/cli.js");

/** Every sf call (org display, show-access-token, the ContentDocumentId query) gets one login. */
function stubSf(): void {
  vi.mocked(spawn).mockImplementation(() => {
    const proc = createMockChildProcess();
    simulateSfSuccess(proc, {
      instanceUrl: "https://example.my.salesforce.com",
      accessToken: "00Dxx!token",
      apiVersion: "62.0",
      records: [],
    });
    return proc;
  });
}

describe("uploadContentVersion", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.LSC_CLIENT;
  });

  it("names our client on the upload", async () => {
    stubSf();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upload-"));
    const file = path.join(dir, "deck.pdf");
    fs.writeFileSync(file, "%PDF-1.4");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "068xx" })));
    vi.stubGlobal("fetch", fetchMock);
    process.env.LSC_CLIENT = "roz";

    const result = await uploadContentVersion(file, "Deck", "my-org");

    expect(result.success).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      "https://example.my.salesforce.com/services/data/v62.0/sobjects/ContentVersion"
    );
    expect((init.headers as Record<string, string>)["Sforce-Call-Options"]).toBe(
      "client=RozForLSC"
    );
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
