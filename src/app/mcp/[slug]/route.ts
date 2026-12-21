import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { buildMcpServer } from "@/lib/server/mcp";
import { loadTenant } from "@/lib/server/tenant";

/**
 * Per-tenant MCP connector: https://<host>/mcp/<tenant-slug>
 * Stateless Streamable HTTP: a fresh server + transport per request, so it
 * runs on serverless (Vercel) with no session store.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ slug: string }> };

async function handle(req: Request, ctx: Ctx): Promise<Response> {
  const { slug } = await ctx.params;
  const tenant = await loadTenant(slug);
  if (!tenant) {
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32001, message: "Unknown or inactive connector" }, id: null },
      { status: 404 },
    );
  }
  const server = buildMcpServer(tenant);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    // JSON responses are fully buffered by now; release the per-request server.
    void server.close();
  }
}

export { handle as GET, handle as POST, handle as DELETE };
