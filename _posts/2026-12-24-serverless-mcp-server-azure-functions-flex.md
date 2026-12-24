---
title: "A serverless MCP server on Azure Functions Flex Consumption"
date: 2026-12-24 10:00:00 +0530
description: How we built a Model Context Protocol server with FastMCP and run it serverless on Azure Functions Flex Consumption, using the public-preview support for MCP servers built with the official SDKs. Covers the architecture, hosting configuration, Terraform, security, observability and the gotchas we hit.
tags: [AI, MCP, Azure Functions, Serverless, Terraform]
---

The [Model Context Protocol](https://modelcontextprotocol.io/) (MCP) is the open standard that lets AI assistants call tools and read data from outside the model. We built an MCP server that gives Claude, VS Code and our own agents direct access to our platform's Terraform module catalog and documentation search. Instead of guessing at module names and inputs, the assistant looks them up.

The server has shipped more than 100 releases. It's published in our enterprise MCP registry and installed organisation-wide in Claude desktop. It runs **serverless on Azure Functions Flex Consumption**, using a feature that's still in public preview: hosting MCP servers built with the official MCP SDKs on Azure Functions. The Flex Consumption plan itself is generally available. The preview is MCP hosting on top of it, which runs only on Flex. This post covers how we built it, the architecture, and what we learned getting a preview feature into production.

* TOC
{:toc}

## What the server exposes

MCP gives a server three ways to help a model: **tools** (functions it can call), **resources** (data it can read by URI) and **prompts**. Ours exposes six tools:

| Tool | What it does |
| --- | --- |
| `list_modules` | Paged list of catalog modules, filterable by cloud and name |
| `docs_search` | Free-text search over modules and profiles: `vector` (default), `fuzzy` or `hybrid` |
| `get_modules` | The full record for one module |
| `get_profiles` | The full record for one module profile |
| `get_changelog` | A module's release changelog |
| `get_upgrade_guide` | Upgrade-guide entries for a module, newest first |

Four **resource templates** (for example `catalog://modules/{module_id}`) expose the same records by URI. We also publish a small set of **skills**, Markdown playbooks that teach the assistant a workflow, as `skill://` resources.

{: .callout}
**Why the overlap?** The `get_*` tools duplicate the resource templates on purpose. Resource templates are the cleaner design, but not every MCP client can read them yet, while every client can call tools. Shipping both meant the server worked everywhere from day one.

`docs_search` calls our search and RAG API, which I wrote about in [*Semantic search on MongoDB Atlas, with a semantic cache that cuts LLM cost*]({{ site.baseurl }}{% post_url 2026-12-24-semantic-search-mongodb-semantic-cache %}). The catalog tools read MongoDB Atlas directly.

## Architecture

<figure class="diagram">
{% include diagrams/mcp-flex-architecture.svg %}
<figcaption>Clients reach the server only through the AI gateway. Inside Azure, the Functions host forwards each request to a FastMCP app running as a custom handler.</figcaption>
</figure>

- **Clients** (Claude desktop, VS Code, custom agents) never call the function app directly. They go through an **enterprise AI gateway**, which authenticates them with OAuth and routes the request.
- The **function app** runs on the Flex Consumption plan with a private endpoint, deny-by-default IP restrictions and VNet integration for outbound traffic.
- Inside it, the **Functions host** owns scaling, health and platform integration, and forwards every HTTP request to our **FastMCP server**, a normal Python ASGI app running under uvicorn as a [custom handler](https://learn.microsoft.com/azure/azure-functions/functions-custom-handlers).
- The server reads the catalog from **MongoDB Atlas** and calls the **search API** with OAuth client credentials. It gets its secrets from **Key Vault** through its managed identity, and emits one audit event per tool call to **Application Insights**, from where it's exported through **Event Hub** to **Splunk**.

## How we got to Flex Consumption

The server didn't start here:

1. **A regular Azure Functions app.** The first version handled MCP inside ordinary HTTP-triggered functions. Because the Functions runtime sat between the client and [FastMCP](https://gofastmcp.com/), the framework couldn't reach the transport layer, so we kept our own JSON-RPC envelope handling alongside it.
2. **FastMCP as a custom handler.** We switched to the Functions custom handler, so FastMCP serves HTTP itself. It now owns the transport and JSON-RPC handling natively, our middleware runs consistently on every request, and we deleted the duplicate protocol code. The SDK owns the protocol; Functions owns hosting.
3. **A container detour.** We also built a Container Apps deployment behind Application Gateway on a branch. In the end we stayed on Functions.
4. **Flex Consumption.** Azure Functions' preview support for MCP servers built with the official SDKs requires the Flex Consumption plan (in Microsoft's words, "Servers must be hosted as Flex Consumption plan apps"), so we moved the app to it.

Here's how the options compare for a small, interactive, enterprise-networked service like this one:

| | App Service (dedicated) | Container Apps | Functions Flex Consumption |
| --- | --- | --- | --- |
| Billing | Instances 24/7 | Per use; can scale to zero | Per use, plus any always-ready instances |
| Cold starts | None | When scaled to zero | Avoidable with always-ready instances |
| Scaling | Autoscale rules | KEDA rules | Automatic, per-instance concurrency |
| Private networking | Yes | Yes, plus ingress to manage | VNet integration and private endpoints |
| MCP SDK hosting | Bring your own | Bring your own | Built-in support (preview) |

Flex gave us scale-out without managing rules, private networking, managed identity everywhere, and pay-per-use pricing with just a small warm pool always on. The price was some new-platform friction, which you'll see below.

## Building the server with FastMCP

### Tools

A tool is a decorated Python function. FastMCP builds the JSON schema from the type hints:

```python
from fastmcp import FastMCP

mcp = FastMCP("platform-catalog")

@mcp.tool(
    name="docs_search",
    title="Search the platform documentation",
    description=(
        "Search modules and module profiles with one free-text query. "
        "Returns relevance-ranked excerpts (not full pages), each with url, "
        "title, snippet and score. Set response_format='full' with a url from "
        "a previous result to fetch that one page in full; use sparingly, as "
        "pages can be large. type='vector' (default), 'fuzzy' or 'hybrid'. "
        "limit defaults to 10, maximum 50."
    ),
)
def docs_search(query: str, type: str | None = None, cloud: str | None = None,
                limit: int = 10, cursor: str | None = None) -> dict:
    return handle_tool_call("docs_search", query=query, type=type,
                            cloud=cloud, limit=limit, cursor=cursor)
```

**The description is a prompt.** The model decides when and how to call a tool by reading it, so ours spell out what comes back, the limits, and which options are expensive. Every call then goes through the same pipeline (sanitise, validate, dispatch), so the tools stay thin.

### Stateless streamable HTTP

The single most important line in the server is the transport:

```python
mcp_app = mcp.http_app(
    path="/api/mcp",
    transport="streamable-http",
    stateless_http=True,
)
```

[Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) is MCP's remote transport: the client POSTs JSON-RPC messages to one endpoint. In **stateless** mode the server keeps no session between requests, so any instance can serve any request. That is what makes a scale-out, scale-to-zero platform viable: no sticky sessions, and no session lost when an instance recycles. It's also a requirement of the Functions preview. (The trade-off is no server-initiated streams, so `GET /api/mcp` returns `405` by design.)

### The ASGI app

The MCP endpoint is mounted next to a health check in a small Starlette app, and started on the port the Functions host provides:

```python
import os
import uvicorn
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Mount, Route

async def health_check(request):
    return JSONResponse({"status": "healthy"})

app = Starlette(
    routes=[
        Route("/api/healthcheck", health_check, methods=["GET"]),
        Mount("/", app=mcp_app),
    ],
    lifespan=mcp_app.lifespan,  # FastMCP needs its lifespan to start its session manager
)

if __name__ == "__main__":
    # The Functions host tells a custom handler which port to listen on.
    port = int(os.environ.get("FUNCTIONS_CUSTOMHANDLER_PORT", "8000"))
    uvicorn.run(app, host="0.0.0.0", port=port)
```

The real app adds ASGI middleware for CORS, request logging and inbound authentication, but the shape is the same: **it's an ordinary web app.** It runs locally with `python server.py`, and any MCP client can talk to it, before Azure is involved at all.

## Hosting it on Azure Functions

### Custom handler configuration

A [custom handler](https://learn.microsoft.com/azure/azure-functions/functions-custom-handlers) lets the Functions host run any web server process. The host starts it, and forwards requests to it. Our `host.json`:

```json
{
  "version": "2.0",
  "customHandler": {
    "description": {
      "defaultExecutablePath": "python3",
      "arguments": ["server.py"]
    },
    "enableForwardingHttpRequest": true,
    "http": { "defaultAuthorizationLevel": "anonymous" }
  },
  "extensions": {
    "http": { "routePrefix": "api", "maxConcurrentRequests": 100 }
  }
}
```

A catch-all HTTP trigger routes every path to the handler:

```json
{
  "bindings": [
    {
      "type": "httpTrigger", "direction": "in", "name": "req",
      "authLevel": "anonymous", "methods": ["get", "post"], "route": "{*route}"
    },
    { "type": "http", "direction": "out", "name": "res" }
  ]
}
```

With `enableForwardingHttpRequest`, the host passes the original HTTP request straight through and returns our response unchanged, which is exactly what an MCP server needs. The function-level auth level is `anonymous` because authentication happens at the gateway and in the app (see [Security](#security)), not with function keys.

### The public preview

Azure Functions now has two ways to host a remote MCP server, and it's worth knowing which one you're using:

| | MCP extension | Self-hosted MCP server |
| --- | --- | --- |
| Status | Generally available | Public preview (announced November 2025) |
| Programming model | A Functions trigger per tool, resource and prompt | Your existing server, built with an official MCP SDK, unchanged |
| Endpoint | `/runtime/webhooks/mcp` | Whatever your server serves |
| Transport | Streamable HTTP, plus SSE; can be stateful | Stateless streamable HTTP only, on Flex Consumption |

We use the self-hosted option because we already had a FastMCP server and wanted the SDK, not a trigger binding, to own the protocol. The preview is switched on with an app setting, which Microsoft's tutorial lists as required (note the plural `Flags`):

```text
AzureWebJobsFeatureFlags = EnableMcpCustomHandlerPreview
```

{: .callout .callout-warning}
**Starting fresh?** Microsoft's [current guidance for self-hosted MCP servers](https://learn.microsoft.com/azure/azure-functions/self-hosted-mcp-servers) uses a shorter `host.json` with `"configurationProfile": "mcp-custom-handler"`. That profile turns on HTTP proxying, adds a catch-all `{*route}` route and sets an empty route prefix, so you need neither the `function.json` nor the forwarding settings above. For Python, the tutorial also sets `PYTHONPATH` to the app's `.python_packages` folder. Our configuration is the classic forwarding form shown above, which also keeps our routes under `/api`. Preview details change, so check the docs for the latest shape.

## Infrastructure as code

Everything is Terraform. Here's a trimmed version of the function app, written against the `azurerm` provider (we wrap it in a shared module):

```hcl
resource "azurerm_service_plan" "mcp" {
  name                = "plan-mcp-<env>"
  resource_group_name = var.resource_group_name
  location            = var.location
  os_type             = "Linux"
  sku_name            = "FC1" # Flex Consumption
}

resource "azurerm_function_app_flex_consumption" "mcp" {
  name                = "func-mcp-<env>"
  resource_group_name = var.resource_group_name
  location            = var.location
  service_plan_id     = azurerm_service_plan.mcp.id

  runtime_name          = "python"
  runtime_version       = "3.12"
  instance_memory_in_mb = 4096
  http_concurrency      = 400

  # The deployment package lives in a blob container, read with managed identity.
  storage_container_type      = "blobContainer"
  storage_container_endpoint  = "${azurerm_storage_account.mcp.primary_blob_endpoint}${azurerm_storage_container.package.name}"
  storage_authentication_type = "SystemAssignedIdentity"

  # Keep warm instances so interactive calls never wait for a cold start.
  always_ready {
    name           = "http"
    instance_count = var.always_ready_instances # 2 in dev and QA, 4 in production
  }

  identity {
    type = "SystemAssigned"
  }

  virtual_network_subnet_id = azurerm_subnet.function_integration.id

  app_settings = {
    AzureWebJobsFeatureFlags = "EnableMcpCustomHandlerPreview"
    SEARCH_API_CLIENT_SECRET = "@Microsoft.KeyVault(SecretUri=${azurerm_key_vault_secret.search_api.versionless_id})"
  }

  site_config {
    health_check_path             = "/api/healthcheck"
    ip_restriction_default_action = "Deny"
  }
}
```

A few decisions worth calling out:

- **Always-ready instances** are the answer to cold starts. Flex can scale to zero, but an assistant waiting on a cold start feels broken, so a small pool of warm instances absorbs everyday traffic, and bursts scale out from there.
- **Managed identity everywhere.** The app reads its deployment package, host storage and Key Vault secrets with its own identity, and secrets reach app settings only as Key Vault references.
- **One provider quirk:** at the time of writing, the `azurerm` provider adds a connection-string `AzureWebJobsStorage` setting even when you configure identity-based storage ([hashicorp/terraform-provider-azurerm#29693](https://github.com/hashicorp/terraform-provider-azurerm/issues/29693)). We remove it in a post-apply step so the host really uses its managed identity.

### Deploying the code

Flex Consumption doesn't support the classic Kudu `zipdeploy` endpoint. Deployments go through the **OneDeploy** API instead, which pulls the zip into the app's deployment container. Our pipeline uploads the package, then calls OneDeploy with a short-lived user-delegation SAS URL for it, so no storage keys are involved.

## Security

Several independent layers, so no single misconfiguration exposes the server:

1. **Gateway authentication.** Clients authenticate to the enterprise AI gateway with OAuth; the function app isn't a public endpoint for them to call.
2. **Network.** A private endpoint, IP restrictions that deny by default, and VNet integration with all outbound traffic routed through the VNet.
3. **In-app token validation.** The server also validates the caller's JWT itself (OIDC discovery, JWKS, RS256). It has three modes, `off`, `log` and `enforce`, so it can be rolled out safely: `log` records exactly what *would* be rejected before anything is.
4. **Identity, not secrets.** A managed identity for storage and Key Vault; the only secrets are Key Vault references.
5. **Untrusted input.** Every tool argument is sanitised and validated before dispatch. Arguments are masked in logs, and the caller's identity is recorded only as a keyed pseudonym.

If you don't have a gateway in front of your server, look at App Service's [built-in authentication for MCP servers](https://learn.microsoft.com/azure/app-service/configure-authentication-mcp). With Entra ID, it handles the resource-server side of MCP authorization: it returns the `401` challenge and serves the Protected Resource Metadata that MCP clients look for. It's in preview too, it applies to the whole server rather than per tool, and because Entra ID doesn't support dynamic client registration, clients must be pre-authorised.

### Custom domains and certificates on Flex

One Flex-specific trap cost us real time. We serve the app on a custom domain with a certificate stored in Key Vault. Binding it with Terraform's App Service certificate resource failed with `404 Cannot find SiteCertificate`. That resource creates a resource-group-scoped certificate, and **Flex only binds site-scoped certificates**.

The fix was to import the certificate from Key Vault into the app itself (for example `az functionapp config ssl import`), then create the hostname binding against it. Where policy blocked the CLI's bind command, we called the `hostNameBindings` REST API directly.

## Observability

### One audit event per tool call

An MCP middleware emits exactly one structured event per tool call, whether it succeeds or fails:

```json
{
  "event": "tool_call",
  "tool_name": "docs_search",
  "status": "success",
  "duration_ms": 412,
  "arguments": { "query": "private endpoint for storage", "limit": 10 },
  "correlation_id": "6f1c...",
  "auth": { "outcome": "valid", "caller": "<pseudonym>" }
}
```

*(Field values are illustrative.)* That one event answers most questions: which tools are used, how often, by whom (pseudonymously), how fast, and how often they fail.

### Correlation IDs

Each request takes its correlation ID from `x-correlation-id`, then `x-session-id`, then `x-request-id`, or generates one, and echoes it back in the response. We once found a single tool call producing **three unrelated IDs**: three layers (the HTTP middleware, the MCP handler and the audit middleware) each generated their own when the caller sent none. The fix was to resolve the ID once, at the outermost layer, and write it back onto the request, so every layer downstream finds the same value.

### Getting logs to Splunk

The server logs structured JSON to stdout, and Application Insights collects it. A diagnostic setting exports the `AppTraces` and `AppExceptions` tables to Event Hub, and a shared ingestion function forwards them to Splunk.

On Flex, the `FunctionAppLogs` category carries only host events, not your application's logs. Export `AppTraces` if you want what your code wrote.

Two things keep this pipeline honest:

- **Contract tests** validate the event schema, and pin the log levels in `host.json`, so a config change can't silently drop the `tool_call` events.
- **Log volume is a feature.** When we measured production, 69% of log lines were debug-level noise from the Functions host. Raising the host's default level to Information cut projected volume by about 70%, without losing a single application event.

## CI/CD and testing

- **Pull requests** run unit, integration and contract tests behind an **80% coverage gate** (the suite passed 396 tests at 85.6% coverage when we last measured), plus a changelog check.
- **Merging to `main`** cuts a release tag. A promotion workflow deploys **one build artifact** to dev, then QA, then production, with required reviewers for each environment.
- **Terraform** plans on every pull request and applies the saved plan after review. After a failed apply, we re-plan rather than re-run the stale plan.
- **Registry publishing** has its own workflow: publish to the registry's staging environment, validate, then publish to production.

## Connecting clients

**Claude desktop** speaks stdio to local servers, so a remote server is bridged with `mcp-remote`:

```json
{
  "mcpServers": {
    "platform-catalog": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://<your-gateway-host>/<path>/api/mcp"]
    }
  }
}
```

**VS Code** supports remote HTTP servers directly, in `.vscode/mcp.json`:

```json
{
  "servers": {
    "platform-catalog": {
      "type": "http",
      "url": "https://<your-gateway-host>/<path>/api/mcp"
    }
  }
}
```

Inside the organisation, most people never see either file: the server is published in the enterprise MCP registry and rolled out to Claude desktop centrally.

## Lessons learned

1. **Let the SDK own the protocol.** Wrapping MCP in function triggers forced us to duplicate protocol handling, which invites drift as the spec moves. A custom handler lets the SDK serve HTTP itself, unchanged.
2. **Stateless streamable HTTP is what makes serverless work.** No sessions means any instance can serve any request.
3. **Write tool descriptions for the model.** They're prompts. Say what comes back, what it costs, and when not to use it.
4. **Ship tools and resources.** Resources are cleaner; tools work in every client.
5. **Pay for a little warmth.** Always-ready instances make a scale-to-zero platform feel instant.
6. **Budget for new-platform friction.** OneDeploy-only deployments, site-scoped certificates and provider quirks were all solvable, but none were in the quickstart.
7. **Treat telemetry as a contract.** If a test doesn't guard your audit events, a config change will eventually drop them.
8. **Roll out auth in log mode first.** See what would break before anything does.

## Further reading

- Microsoft Learn: [Self-hosted remote MCP server on Azure Functions (public preview)](https://learn.microsoft.com/azure/azure-functions/self-hosted-mcp-servers), and its [quickstart](https://learn.microsoft.com/azure/azure-functions/scenario-host-mcp-server-sdks)
- Microsoft Learn: [the MCP extension for Azure Functions](https://learn.microsoft.com/azure/azure-functions/functions-bindings-mcp), the trigger-based alternative
- Microsoft Learn: [Configure built-in MCP server authorization in App Service](https://learn.microsoft.com/azure/app-service/configure-authentication-mcp)
- Microsoft Learn: [Azure Functions Flex Consumption plan](https://learn.microsoft.com/azure/azure-functions/flex-consumption-plan)
- Microsoft Learn: [Azure Functions custom handlers](https://learn.microsoft.com/azure/azure-functions/functions-custom-handlers)
- [Model Context Protocol specification: transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- [FastMCP documentation](https://gofastmcp.com/)
