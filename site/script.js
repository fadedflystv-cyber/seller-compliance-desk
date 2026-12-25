// Seller Compliance Desk page logic.
// The page forms and the assistant's website_* actions call the same methods on App.page,
// which call this site's same-origin MCP proxy (/mcp/<api>). The proxy forwards JSON-RPC
// to the hosted MCP servers and adds the site's API key on the server side.

/**
 * Calls one MCP tool through this site's same-origin proxy.
 */
export class McpProxy {
  /**
   * Send a tools/call request and return the parsed JSON payload of the tool result.
   *
   * :param server: Proxy path segment: sales-tax-nexus, packaging-epr or privacy-law.
   * :param tool: MCP tool name.
   * :param args: Tool arguments.
   * :return: The tool's JSON result.
   * :raises Error: When the proxy or the MCP server reports an error.
   */
  static async callTool(server, tool, args) {
    const response = await fetch(new URL("mcp/" + server, document.baseURI).href, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    });
    const text = await response.text();
    let payload;
    try {
      payload = McpProxy.parseBody(text);
    } catch (error) {
      throw new Error("The desk could not read the response (HTTP " + response.status + ").");
    }
    if (payload.error) {
      throw new Error(payload.error.message || "The data service returned an error.");
    }
    const result = payload.result || {};
    const part = (result.content || []).find((c) => c.type === "text");
    if (!part) {
      throw new Error("The data service returned no result.");
    }
    let data;
    try {
      data = JSON.parse(part.text);
    } catch (error) {
      data = { text: part.text };
    }
    if (result.isError) {
      throw new Error(data.error || data.message || part.text);
    }
    return data;
  }

  /**
   * Parse a JSON body or a Server-Sent Events body carrying one JSON-RPC message.
   *
   * :param text: Response text.
   * :return: The JSON-RPC message.
   */
  static parseBody(text) {
    const trimmed = text.trim();
    if (trimmed.startsWith("{")) {
      return JSON.parse(trimmed);
    }
    const lines = trimmed.split(/\r?\n/).filter((l) => l.startsWith("data:"));
    if (!lines.length) {
      throw new Error("No data");
    }
    return JSON.parse(lines[lines.length - 1].slice(5).trim());
  }
}

/**
 * The page object shared by the forms and the assistant's actions.
 */
export class Desk {
  static STATE_NAMES = {
    AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
    DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
    IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
    MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
    NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
    NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
    RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
    VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  };

  constructor() {
    this.last = { nexus: null, packaging: null, privacy: null };
  }

  /**
   * Normalize an optional state input to a two-letter code, or null when blank.
   *
   * :param value: State code or name.
   * :return: {ok: true, state} or {ok: false, reason}.
   */
  static normalizeState(value) {
    if (value === undefined || value === null || String(value).trim() === "") {
      return { ok: true, state: null };
    }
    const v = String(value).trim();
    const upper = v.toUpperCase();
    if (Desk.STATE_NAMES[upper]) {
      return { ok: true, state: upper };
    }
    const found = Object.entries(Desk.STATE_NAMES).find(([, name]) => name.toLowerCase() === v.toLowerCase());
    if (found) {
      return { ok: true, state: found[0] };
    }
    return { ok: false, reason: '"' + v + '" is not a US state or DC. Use a two-letter code such as CA, or a state name.' };
  }

  /**
   * Parse an optional non-negative number.
   *
   * :return: {ok: true, value} with value null when blank, or {ok: false, reason}.
   */
  static number(value, label, integer) {
    if (value === undefined || value === null || String(value).trim() === "") {
      return { ok: true, value: null };
    }
    const n = Number(String(value).replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n) || n < 0) {
      return { ok: false, reason: label + " must be a number of 0 or more." };
    }
    if (integer && !Number.isInteger(n)) {
      return { ok: false, reason: label + " must be a whole number." };
    }
    return { ok: true, value: n };
  }

  /**
   * Check sales tax economic nexus thresholds.
   *
   * :param input: {sales, transactions, state}.
   * :return: {ok: true, data, args} or {ok: false, reason}.
   */
  async checkNexus(input) {
    const sales = Desk.number(input.sales, "Sales", false);
    if (!sales.ok) return sales;
    if (sales.value === null) return { ok: false, reason: "Enter the sales amount in USD." };
    const tx = Desk.number(input.transactions, "Transactions", true);
    if (!tx.ok) return tx;
    const st = Desk.normalizeState(input.state);
    if (!st.ok) return st;
    const args = { sales_usd: sales.value };
    if (tx.value !== null) args.transactions = tx.value;
    if (st.state) args.state = st.state;
    try {
      const data = await McpProxy.callTool("sales-tax-nexus", "evaluate_nexus", args);
      this.last.nexus = { args, data };
      return { ok: true, args, data };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  }

  /**
   * List the sales tax economic nexus rules for one state or all states.
   */
  async listNexusRules(input) {
    const st = Desk.normalizeState(input && input.state);
    if (!st.ok) return st;
    const args = {};
    if (st.state) args.state = st.state;
    try {
      const data = await McpProxy.callTool("sales-tax-nexus", "list_rules", args);
      return { ok: true, args, data };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  }

  /**
   * Check packaging EPR applicability and list upcoming EPR dates.
   */
  async checkPackaging(input) {
    const rev = Desk.number(input.revenue, "Revenue", false);
    if (!rev.ok) return rev;
    const tons = Desk.number(input.tons, "Tons", false);
    if (!tons.ok) return tons;
    const st = Desk.normalizeState(input.state);
    if (!st.ok) return st;
    const args = {};
    if (rev.value !== null) args.revenue_usd = rev.value;
    if (tons.value !== null) args.tons_packaging = tons.value;
    if (st.state) args.state = st.state;
    try {
      const data = await McpProxy.callTool("packaging-epr", "check_applicability", args);
      let deadlines = null;
      try {
        const from = new Date();
        const to = new Date(from.getTime() + 365 * 86400000);
        const dargs = { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
        if (st.state) dargs.state = st.state;
        deadlines = await McpProxy.callTool("packaging-epr", "list_deadlines", dargs);
      } catch (error) {
        deadlines = null;
      }
      this.last.packaging = { args, data, deadlines };
      return { ok: true, args, data, deadlines };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  }

  /**
   * Check state consumer privacy law applicability.
   */
  async checkPrivacy(input) {
    const rev = Desk.number(input.revenue, "Revenue", false);
    if (!rev.ok) return rev;
    const cons = Desk.number(input.consumers, "Consumers", true);
    if (!cons.ok) return cons;
    const st = Desk.normalizeState(input.state);
    if (!st.ok) return st;
    const args = {};
    if (rev.value !== null) args.revenue_usd = rev.value;
    if (cons.value !== null) args.consumers = cons.value;
    if (st.state) args.state = st.state;
    try {
      const data = await McpProxy.callTool("privacy-law", "check_applicability", args);
      this.last.privacy = { args, data };
      return { ok: true, args, data };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  }

  /**
   * Page facts and the latest results shown on the page.
   */
  getState() {
    return {
      site: "Seller Compliance Desk",
      audience: "Online sellers shipping to customers in US states",
      checks: [
        "Sales tax economic nexus thresholds for 50 states and DC",
        "State packaging EPR producer programs and upcoming EPR dates",
        "State comprehensive consumer privacy laws",
      ],
      labels: "Unofficial. Not affiliated with any government agency, xAI or Grok. Not legal, tax or accounting advice.",
      cannot_do: ["Register with a state", "File returns or reports", "Give legal, tax or accounting advice", "Evaluate physical-presence nexus"],
      latest_results: {
        sales_tax_nexus: this.last.nexus ? this.last.nexus.args : null,
        packaging_epr: this.last.packaging ? this.last.packaging.args : null,
        privacy_laws: this.last.privacy ? this.last.privacy.args : null,
      },
    };
  }
}

export class App {
  static page = new Desk();
}

/**
 * DOM rendering for the page forms.
 */
class View {
  static el(tag, text, cls) {
    const e = document.createElement(tag);
    if (text !== undefined && text !== null) e.textContent = String(text);
    if (cls) e.className = cls;
    return e;
  }

  static money(n) {
    return typeof n === "number" ? "$" + n.toLocaleString("en-US") : "";
  }

  static link(url, text) {
    const a = View.el("a", text);
    if (typeof url === "string" && /^https:\/\//.test(url)) {
      a.href = url;
      a.rel = "noopener noreferrer";
      a.target = "_blank";
    }
    return a;
  }

  static chips(summary, labels) {
    const wrap = View.el("div", null, "chips");
    for (const [key, label] of labels) {
      const list = (summary && summary[key]) || [];
      const chip = View.el("div", null, "chip chip-" + key);
      chip.append(View.el("strong", label + " (" + list.length + ")"));
      chip.append(View.el("span", list.length ? list.join(", ") : "none"));
      wrap.append(chip);
    }
    return wrap;
  }

  static table(headers, rows) {
    const table = View.el("table");
    const thead = View.el("thead");
    const hr = View.el("tr");
    headers.forEach((h) => hr.append(View.el("th", h)));
    thead.append(hr);
    table.append(thead);
    const tbody = View.el("tbody");
    for (const row of rows) {
      const tr = View.el("tr");
      for (const cell of row) {
        const td = View.el("td");
        if (cell instanceof Node) td.append(cell);
        else td.textContent = cell === null || cell === undefined ? "" : String(cell);
        tr.append(td);
      }
      tbody.append(tr);
    }
    table.append(tbody);
    const wrap = View.el("div", null, "table-wrap");
    wrap.append(table);
    return wrap;
  }

  static statusLabel(applies) {
    if (applies === true) return "applies";
    if (applies === false) return "does not apply";
    return "unknown";
  }

  static renderNexus(out, data) {
    out.replaceChildren();
    out.append(View.chips(data.summary, [["met", "Threshold met"], ["not_met", "Not met"], ["indeterminate", "Indeterminate"], ["not_applicable", "No state sales tax / not applicable"]]));
    const rows = (data.results || []).map((r) => {
      const cite = View.el("span");
      cite.append(View.link(r.primary_source, r.statute_citation || "source"));
      const threshold = r.threshold_usd === null || r.threshold_usd === undefined ? "none recorded" : View.money(r.threshold_usd) + (r.sales_operator === "gt" ? " (more than)" : r.sales_operator === "gte" ? " (or more)" : "");
      const tx = r.transaction_threshold ? r.transaction_threshold + " transactions" : "none";
      const status = r.economic_nexus === true ? "met" : r.economic_nexus === false ? "not met" : (r.economic_nexus || "");
      const reason = View.el("span", r.reason || "");
      if (r.coverage_note) reason.append(View.el("small", " " + r.coverage_note));
      return [r.state + " " + (r.name || ""), status, threshold, tx, r.measurement_period || "", r.status || "", cite, reason];
    });
    out.append(View.table(["State", "Result", "Dollar threshold", "Transaction test", "Measurement period", "Dataset status", "Citation", "Reason"], rows));
    if (data.evaluation_note) out.append(View.el("p", data.evaluation_note, "note"));
    if (data.coverage_note && data.coverage_note.note) out.append(View.el("p", data.coverage_note.note, "note"));
    if (data.disclaimer) out.append(View.el("p", data.disclaimer, "note"));
  }

  static renderApplicability(out, data, deadlines) {
    out.replaceChildren();
    out.append(View.chips(data.summary, [["applies", "Applies"], ["does_not_apply", "Does not apply"], ["unknown", "Unknown on these inputs"]]));
    const rows = (data.results || []).map((r) => {
      const cite = View.el("span");
      cite.append(View.link(r.citation_url, r.citation || "source"));
      const reasons = View.el("span", (r.reasons || []).join(" "));
      if (r.unverified_fields && r.unverified_fields.length) reasons.append(View.el("small", " Unverified fields: " + r.unverified_fields.join(", ") + "."));
      return [r.state + " " + (r.state_name || ""), r.program || r.law || "", View.statusLabel(r.applies), r.dataset_status || "", cite, reasons];
    });
    out.append(View.table(["State", "Program or law", "Result", "Dataset status", "Citation", "Reasons"], rows));
    if (deadlines && deadlines.deadlines && deadlines.deadlines.length) {
      out.append(View.el("h3", "Packaging EPR dates in the next 12 months (" + deadlines.from + " to " + deadlines.to + ")"));
      const drows = deadlines.deadlines.map((d) => {
        const cite = View.el("span");
        cite.append(View.link(d.source_url, d.citation || "source"));
        return [d.date, d.state, d.type || "", d.who || "", d.description || "", d.status || "", cite];
      });
      out.append(View.table(["Date", "State", "Type", "Who", "Description", "Status", "Citation"], drows));
    }
    if (data.disclaimer) out.append(View.el("p", data.disclaimer, "note"));
  }
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  window.SellerDeskView = View;
  const desk = App.page;
  const bind = (formId, statusId, outId, read, run, render) => {
    const form = document.querySelector(formId);
    if (!form) return;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const status = document.querySelector(statusId);
      const out = document.querySelector(outId);
      status.textContent = "Checking…";
      const result = await run(read(new FormData(form)));
      if (!result.ok) {
        status.textContent = result.reason;
        return;
      }
      status.textContent = "Done. Results come from the dataset named above.";
      render(out, result);
    });
  };
  bind("#nexus-form", "#nexus-status", "#nexus-results",
    (f) => ({ sales: f.get("sales"), transactions: f.get("transactions"), state: f.get("state") }),
    (i) => desk.checkNexus(i),
    (out, r) => View.renderNexus(out, r.data));
  bind("#packaging-form", "#packaging-status", "#packaging-results",
    (f) => ({ revenue: f.get("revenue"), tons: f.get("tons"), state: f.get("state") }),
    (i) => desk.checkPackaging(i),
    (out, r) => View.renderApplicability(out, r.data, r.deadlines));
  bind("#privacy-form", "#privacy-status", "#privacy-results",
    (f) => ({ revenue: f.get("revenue"), consumers: f.get("consumers"), state: f.get("state") }),
    (i) => desk.checkPrivacy(i),
    (out, r) => View.renderApplicability(out, r.data, null));
}
