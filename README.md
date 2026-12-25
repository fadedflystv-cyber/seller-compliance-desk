# Seller Compliance Desk

An open agentic website for online sellers who ship across US states. A seller enters sales figures once, and the desk checks them against three public reference datasets:

- **Sales tax economic nexus thresholds** for 50 states and DC.
- **State packaging EPR (extended producer responsibility) programs.**
- **State consumer privacy laws.**

Each result shows the dataset's own status label, reasons and citations. The seller can also ask the on-page assistant, which calls the same datasets through their MCP servers.

**Live site:** https://seller-compliance-desk.simulatornfl.workers.dev

Built for the Open Agentic Web Challenge with the `agentify-website` skill from [cognizant-ai-labs/agentic-web](https://github.com/cognizant-ai-labs/agentic-web).

## What is on the site

| Path | What it is |
| --- | --- |
| `/` | The page: three check forms and the assistant. |
| `/seller_compliance_desk.network.json` | The public agent network description. |
| `/seller_compliance_desk.hocon` | The network source the JSON is built from. |
| `/agent-manifest.json` | The website actions the agents may use. |
| `/runtime/` | The browser runtime that runs the agent network. |
| `/bridge/` | The action bridge other agentic sites can call. It shares only `get_desk_state`. |
| `/.well-known/nsdeploy.json`, `/links.json` | Discovery and link files. |
| `/mcp/sales-tax-nexus`, `/mcp/packaging-epr`, `/mcp/privacy-law` | Same-origin MCP proxy routes. |
| `/proxy-health` | Lists the proxy routes and whether each upstream key is configured. It never shows key values. |

The agent network has a front agent, `seller_compliance_desk`, that delegates to three specialists: `sales_tax_nexus_specialist`, `packaging_epr_specialist` and `privacy_law_specialist`. Each specialist calls its MCP server through this site's proxy and can fall back to the page's website actions. All website actions only read data.

The assistant runs in the visitor's browser and uses the visitor's own AI provider key (bring your own key). The site does not pay for model calls.

## Architecture

```
Browser (page forms + agent runtime)
   |  same origin
   v
Cloudflare Worker  seller-compliance-desk
   |-- static assets (site/)
   |-- /mcp/<dataset>  same-origin MCP proxy
          |-- per-IP rate limit (SQLite Durable Object)
          |-- 6-hour cache of successful tools/call results
          |-- adds the site's upstream API key (Worker secret)
          |-- service binding --> sales-tax-nexus-api / packaging-epr-api / privacy-law-api
```

**Same-origin MCP proxy.** The browser runtime sends `Accept` and `MCP-Protocol-Version` headers. The upstream MCP servers' CORS preflight does not allow those headers, so a browser cannot call them directly. The proxy accepts JSON-RPC on the site's own origin and forwards it. It allows only `initialize`, `notifications/initialized`, `ping`, `tools/list` and `tools/call`, and only the read tools each dataset lists. Request bodies are limited to 20,000 bytes.

**Service bindings.** A Worker calling another Worker on `workers.dev` with `fetch` failed with Cloudflare error 1042. The proxy calls each upstream API through a service binding instead (`NEXUS`, `EPR`, `PRIVACY`).

**Keys stay on the server.** The upstream APIs need a key for `tools/call`. The proxy adds the key from a Worker secret (`NEXUS_API_KEY`, `EPR_API_KEY`, `PRIVACY_API_KEY`). No key is sent to the browser or stored in this repository.

**Caching.** Successful `tools/call` results are cached for 6 hours, keyed by dataset, tool and arguments. The cached copy drops the caller's request id, and the proxy puts the caller's id back on a cache hit. Responses carry `X-Proxy-Cache: HIT` or `MISS`.

**Per-IP rate limit.** A SQLite Durable Object (`IpRateLimit`) counts requests per client IP (`CF-Connecting-IP`), 60 per rolling 60 seconds. Above that, the proxy returns HTTP 429 with `Retry-After: 60`.

Rate-limit test note (Dec 24, 2026): requests from the build computer leave through rotating outbound IP addresses, so they do not trip a per-IP limit. To check the 429 path, the Durable Object was keyed on one fixed diagnostic key for a few minutes. In that check, 80 requests gave 60 x HTTP 200 and 20 x HTTP 429, with the first 429 at request #61 and `Retry-After: 60`. The per-IP key was then restored, and the deployed code was confirmed to key on the client IP.

## Repository layout

```
site/            Static site and agent network files (served as Worker assets)
site/runtime/    Browser runtime (Apache 2.0, see site/runtime/LICENSE.txt)
site/tests/      Template tests for the agentified site
worker/worker.js Worker: static assets, MCP proxy, cache, rate limit
wrangler.toml    Worker configuration (no secret values)
```

## How to run

Requirements: Node.js 22 or later, and Wrangler if you deploy.

Run the site tests (they use a scripted model and do not call an LLM provider):

```bash
node --test "site/tests/*.test.mjs"
```

Build or check the agent network JSON from the HOCON source, using the challenge skill's scripts:

```bash
cd site && node <agentic-web>/skills/agentify-website/scripts/build_network.mjs seller_compliance_desk.hocon --manifest agent-manifest.json --check
```

Serve the static files locally (the MCP proxy routes need the Worker):

```bash
node <agentic-web>/skills/agentify-website/scripts/serve_site.mjs site   (run from the repository root)
```

Check a deployed site against the specification:

```bash
node <agentic-web>/skills/agentify-website/scripts/check_partner.mjs https://seller-compliance-desk.simulatornfl.workers.dev
```

Deploy your own copy with Wrangler. You need your own Cloudflare account, your own upstream API keys, and access to the three upstream Workers if you use service bindings:

```bash
npx wrangler deploy
npx wrangler secret put NEXUS_API_KEY
npx wrangler secret put EPR_API_KEY
npx wrangler secret put PRIVACY_API_KEY
```

## Data sources

The desk shows results from three MCP servers operated by the same publisher:

- US Sales Tax Economic Nexus Thresholds API: https://sales-tax-nexus-api.simulatornfl.workers.dev
- Packaging EPR Producer Obligations & Deadlines API: https://packaging-epr-api.simulatornfl.workers.dev
- US State Privacy Law Applicability API: https://privacy-law-api.simulatornfl.workers.dev

Each result keeps the dataset's own status labels and citations. Some jurisdictions in the datasets are marked partial or unverified, and the site shows those labels as they are.

## Disclaimers

- **Unofficial.** Not affiliated with any government agency, xAI or Grok.
- **Not legal, tax or accounting advice.** Results are reference data from the cited sources. Verify every result against the cited statute and the official agency guidance, or with a qualified professional.
- This project makes no claim about income, savings, or the accuracy of any result beyond what the source datasets state.

## License

The code in this repository is under the [MIT License](LICENSE), except `site/runtime/`.

`site/runtime/` is the nsdeploy browser runtime from the agentic-web skill, under the Apache License 2.0. See [site/runtime/LICENSE.txt](site/runtime/LICENSE.txt) and [site/runtime/README.md](site/runtime/README.md) for its source and edits.
