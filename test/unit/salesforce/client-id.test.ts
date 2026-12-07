import { describe, it, expect } from "vitest";
import { callOptionsHeader, clientName, soapCallOptions } from "../../../src/salesforce/client-id.js";

describe("client id", () => {
  it("names the Claude Code plugin by default and Roz when the app starts the server", () => {
    expect(clientName({})).toBe("LSCforClaude");
    expect(clientName({ LSC_STUDIO_FIXES: "1" })).toBe("RozForLSC");
  });

  it("builds the REST header and the SOAP CallOptions element", () => {
    expect(callOptionsHeader({ LSC_STUDIO_FIXES: "1" })).toEqual({ "Sforce-Call-Options": "client=RozForLSC" });
    expect(soapCallOptions({})).toBe("<CallOptions><client>LSCforClaude</client></CallOptions>");
  });
});
