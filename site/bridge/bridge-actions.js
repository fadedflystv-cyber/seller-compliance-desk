// The actions this site shares with other agent sites, through its action bridge.
// The build names this file in bridge/agent-manifest.json. When another site's assistant
// calls this site, the bridge loads it in a hidden frame on this site's origin, which has
// no page. Only the names in the manifest's "actions.agentTools" reach a partner's agents.
//
// The bridge shares one read, get_desk_state, which returns only what the public page
// shows: what the desk offers, its labels and what it cannot do. It does not share the
// checks, because each check spends this site's API quota on the upstream MCP servers.

class BridgeActions {
  /**
   * Every site on the web: this read returns only what the public page shows.
   */
  static EVERY_SITE = ["*"];

  static registerActions(actions) {
    actions.register(BridgeActions.readStateAction());
  }

  static readStateAction() {
    return {
      name: "get_desk_state",
      description: "Read what the Seller Compliance Desk offers online sellers (sales tax economic nexus thresholds by state, state packaging EPR programs, state consumer privacy laws), its labels (unofficial, not legal, tax or accounting advice) and what it cannot do. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: BridgeActions.readState,
    };
  }

  static readState() {
    return {
      site: "Seller Compliance Desk",
      url: new URL("../", import.meta.url).href,
      audience: "Online sellers shipping to customers in US states",
      checks: [
        "Sales tax economic nexus thresholds for 50 states and DC",
        "State packaging EPR producer programs and upcoming EPR dates",
        "State comprehensive consumer privacy laws",
      ],
      labels: "Unofficial. Not affiliated with any government agency, xAI or Grok. Not legal, tax or accounting advice.",
      cannot_do: ["Register with a state", "File returns or reports", "Give legal, tax or accounting advice", "Evaluate physical-presence nexus"],
      note: "To run a check, open this site and use its forms or its assistant.",
    };
  }
}

export const registerActions = BridgeActions.registerActions;
