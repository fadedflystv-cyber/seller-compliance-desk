// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Each action wraps a method the page's own forms use (App.page in script.js), which
// calls this site's same-origin MCP proxy. All actions only read reference data.
import { App } from "./script.js";

const STATE = {
  type: "string",
  maxLength: 20,
  description: "Optional US state, as a two-letter code (CA) or name (California). Leave out for all covered states.",
};

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.readStateAction());
    actions.register(SiteActions.nexusAction());
    actions.register(SiteActions.nexusRulesAction());
    actions.register(SiteActions.packagingAction());
    actions.register(SiteActions.privacyAction());
  }

  static readStateAction() {
    return {
      name: "get_desk_state",
      description: "Read what the Seller Compliance Desk offers, its labels (unofficial, not legal, tax or accounting advice), what it cannot do, and which checks the visitor last ran on the page. Changes nothing.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  static nexusAction() {
    return {
      name: "check_sales_tax_nexus",
      description: "Check sales tax economic nexus: for the given sales in USD (and optional transaction count), return for each state whether the dataset marks the remote-seller economic nexus threshold as met, not met, indeterminate or not applicable, with the threshold, measurement period, dataset status, citation and reason. Runs the same check as the page's sales tax nexus form and shows the result there. Reads reference data only.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["sales_usd"],
        properties: {
          sales_usd: { type: "number", minimum: 0, description: "Sales in USD to evaluate, as the visitor gave them." },
          transactions: { type: "integer", minimum: 0, description: "Optional number of transactions." },
          state: STATE,
        },
      },
      execute: async (args) => {
        const r = await App.page.checkNexus({ sales: args.sales_usd, transactions: args.transactions, state: args.state });
        if (!r.ok) return r;
        SiteActions.show("#nexus-results", "nexus", r);
        return { ok: true, args: r.args, summary: r.data.summary, results: SiteActions.trimNexus(r.data.results), evaluation_note: r.data.evaluation_note, coverage_note: r.data.coverage_note && r.data.coverage_note.note, disclaimer: r.data.disclaimer };
      },
    };
  }

  static nexusRulesAction() {
    return {
      name: "list_nexus_rules",
      description: "List the recorded sales tax economic nexus rules (dollar threshold, comparison, transaction threshold and logic, measurement period, sales basis, official source and citation) for one state or all states. Use it when the visitor asks what a state's threshold or rule is, rather than whether their sales meet it.",
      effect: "read",
      inputSchema: { type: "object", additionalProperties: false, properties: { state: STATE } },
      execute: async (args) => {
        const r = await App.page.listNexusRules({ state: args && args.state });
        if (!r.ok) return r;
        return { ok: true, args: r.args, data: r.data };
      },
    };
  }

  static packagingAction() {
    return {
      name: "check_packaging_epr",
      description: "Check state packaging EPR (extended producer responsibility) programs: for an optional annual revenue in USD, tons of packaging and state, return for each covered state program whether the dataset marks it applies true, false or unknown, with reasons, dataset status, unverified fields and citation, plus packaging EPR dates in the next 12 months. Runs the same check as the page's packaging form. Reads reference data only.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          revenue_usd: { type: "number", minimum: 0, description: "Optional annual revenue in USD." },
          tons_packaging: { type: "number", minimum: 0, description: "Optional tons of packaging placed on the market." },
          state: STATE,
        },
      },
      execute: async (args) => {
        const r = await App.page.checkPackaging({ revenue: args.revenue_usd, tons: args.tons_packaging, state: args.state });
        if (!r.ok) return r;
        SiteActions.show("#packaging-results", "packaging", r);
        return { ok: true, args: r.args, summary: r.data.summary, results: SiteActions.trimApplicability(r.data.results), deadlines: r.deadlines && r.deadlines.deadlines, disclaimer: r.data.disclaimer };
      },
    };
  }

  static privacyAction() {
    return {
      name: "check_privacy_laws",
      description: "Check state comprehensive consumer privacy laws: for an optional annual revenue in USD, consumer count and state, return for each covered state law whether the dataset marks it applies true, false or unknown, with reasons, dataset status, unverified fields and citation. Runs the same check as the page's privacy form. Reads reference data only.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          revenue_usd: { type: "number", minimum: 0, description: "Optional annual revenue in USD." },
          consumers: { type: "integer", minimum: 0, description: "Optional number of consumers." },
          state: STATE,
        },
      },
      execute: async (args) => {
        const r = await App.page.checkPrivacy({ revenue: args.revenue_usd, consumers: args.consumers, state: args.state });
        if (!r.ok) return r;
        SiteActions.show("#privacy-results", "privacy", r);
        return { ok: true, args: r.args, summary: r.data.summary, results: SiteActions.trimApplicability(r.data.results), disclaimer: r.data.disclaimer };
      },
    };
  }

  static trimNexus(results) {
    return (results || []).map((r) => ({
      state: r.state, name: r.name, economic_nexus: r.economic_nexus, reason: r.reason, threshold_usd: r.threshold_usd,
      sales_operator: r.sales_operator, transaction_threshold: r.transaction_threshold, logic: r.logic,
      measurement_period: r.measurement_period, sales_basis: r.sales_basis, dataset_status: r.status,
      statute_citation: r.statute_citation, primary_source: r.primary_source, coverage_note: r.coverage_note,
    }));
  }

  static trimApplicability(results) {
    return (results || []).map((r) => ({
      state: r.state, state_name: r.state_name, program_or_law: r.program || r.law, applies: r.applies, reasons: r.reasons,
      dataset_status: r.dataset_status, unverified_fields: r.unverified_fields, citation: r.citation, citation_url: r.citation_url,
    }));
  }

  /**
   * Show the assistant's result in the matching page panel, using the page's own renderer
   * if it is exposed. Rendering is best effort and never changes the tool result.
   */
  static show(selector, kind, r) {
    try {
      if (typeof document === "undefined" || !window.SellerDeskView) return;
      const out = document.querySelector(selector);
      if (!out) return;
      if (kind === "nexus") window.SellerDeskView.renderNexus(out, r.data);
      else window.SellerDeskView.renderApplicability(out, r.data, kind === "packaging" ? r.deadlines : null);
    } catch (error) {
      console.error("Could not show the assistant result on the page", error);
    }
  }
}

export const registerActions = SiteActions.registerActions;
