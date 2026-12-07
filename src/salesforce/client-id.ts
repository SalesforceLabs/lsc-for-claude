/**
 * The client name Salesforce records for our direct API calls, so an admin can
 * find them in API Total Usage and Event Monitoring logs (`CLIENT_NAME`).
 *
 * REST and Tooling calls send it as `Sforce-Call-Options: client=<name>`;
 * Metadata API SOAP calls send it in the `CallOptions` header. The Electron app
 * starts the MCP server with `LSC_STUDIO_FIXES=1`, which tells the two apart.
 *
 * Calls made through the sf CLI carry the CLI's own client name, and test-user
 * logins (`src/perf/device/`) deliberately look like the LSC mobile app.
 */

export function clientName(env: NodeJS.ProcessEnv = process.env): string {
  return env.LSC_STUDIO_FIXES === "1" ? "RozForLSC" : "LSCforClaude";
}

/** The REST / Tooling header naming our client. */
export function callOptionsHeader(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return { "Sforce-Call-Options": `client=${clientName(env)}` };
}

/** The Metadata API SOAP header element naming our client (metadata namespace). */
export function soapCallOptions(env: NodeJS.ProcessEnv = process.env): string {
  return `<CallOptions><client>${clientName(env)}</client></CallOptions>`;
}
