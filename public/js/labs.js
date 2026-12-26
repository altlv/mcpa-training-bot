/**
 * Protocol Lab — wire view, organised by FLOW rather than by method name.
 *
 * Why: the Inspector already shows the raw transcript. What it does not show is the
 * territory — which flows exist, which primitive each belongs to (tools = model,
 * resources = application, prompts = user), and what a correct response looks like.
 * That map is the point of this page.
 *
 * Nothing here invents protocol: the categories come from the exam cheat sheet
 * (control model, MRTR 5-step flow, error taxonomy).
 */
const api = (path) => `/api/labs${path}`;

const { createExchanges } = window.LabExchanges;

const state = {
  exchanges: createExchanges(), // which request each transcript entry belongs to
  exchangeNodes: new Map(),     // exchange -> its place in the transcript
  labs: [],
  currentLabId: null,
  sessionId: null,
  source: null,
  selected: null,
  tools: [],
  resources: [],
  prompts: [],
  toolSchemas: {},          // tool name -> inputSchema, from tools/list
  promptArgs: {},           // prompt name -> arguments[], from prompts/list
  pendingInitializeId: null, // legacy handshake: send notifications/initialized once this id is answered
  account: null,
  sentById: new Map(),      // jsonrpc id -> the message we sent (so MRTR can rebuild it)
  nextId: 100,
  openFlows: new Set(["lists"]), // steps the user has open; step 1 is sent for them
};

const el = (id) => document.getElementById(id);

function badge(text, className) {
  const span = document.createElement("span");
  span.className = `badge ${className || ""}`.trim();
  span.textContent = text;
  return span;
}

function setHint(text, kind) {
  const hint = el("compose-hint");
  hint.textContent = text;
  hint.className = `hint ${kind || ""}`.trim();
}

function setSessionState(text, className) {
  const node = el("session-state");
  node.textContent = text;
  node.className = `badge ${className || "idle"}`.trim();
}

const nextId = () => ++state.nextId;

// ---------------------------------------------------------------- message shapes

const MESSAGES = {
  initialize: (id) => ({
    jsonrpc: "2.0", id, method: "initialize",
    // Declared: without it a legacy server MUST refuse to ask, and quiz_me / the MRTR tools go dead.
    params: { protocolVersion: "2025-06-18", capabilities: { elicitation: {} }, clientInfo: { name: "wire-view", version: "1.0.0" } },
  }),
  initialized: () => ({ jsonrpc: "2.0", method: "notifications/initialized" }),
  discover: (id) => ({
    jsonrpc: "2.0", id, method: "server/discover",
    params: {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { name: "wire-view", version: "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": { elicitation: {} },
      },
    },
  }),
  toolsList: (id) => ({ jsonrpc: "2.0", id, method: "tools/list" }),
  resourcesList: (id, cursor) => ({ jsonrpc: "2.0", id, method: "resources/list", ...(cursor === undefined ? {} : { params: { cursor } }) }),
  templatesList: (id) => ({ jsonrpc: "2.0", id, method: "resources/templates/list" }),
  promptsList: (id) => ({ jsonrpc: "2.0", id, method: "prompts/list" }),
  callTool: (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args || {} } }),
  readResource: (id, uri) => ({ jsonrpc: "2.0", id, method: "resources/read", params: { uri } }),
  getPrompt: (id, name, args) => ({ jsonrpc: "2.0", id, method: "prompts/get", params: { name, arguments: args || {} } }),
  cancelled: (id) => ({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "wire view demo" } }),
};

// ---------------------------------------------------------------- the flow map

const PRIMITIVE_LABEL = {
  lifecycle: "lifecycle",
  tools: "tools · model-controlled",
  resources: "resources · application-controlled",
  prompts: "prompts · user-controlled",
  notification: "notification",
  error: "failure case",
};

const WEATHER_LABS = new Set(["weather-stdio", "weather-http"]);

function currentLab() {
  return state.labs.find((lab) => lab.id === state.currentLabId) || null;
}

function flowsFor() {
  const lab = currentLab();
  if (!lab) return [];
  const modern = lab.era === "modern";
  const overHttp = lab.transport === "http";
  const isWeather = WEATHER_LABS.has(state.currentLabId);
  const isMcpa = state.currentLabId === "mcpa-stdio";
  const isOpenMeteo = state.currentLabId === "open-meteo-remote";

  const meet = modern
    ? {
      id: "discover",
      title: "Meet the server",
      note: "There is no handshake: each request stands alone and carries its own _meta. server/discover is optional, and this page sends it for you.",
      actions: [
        { label: "server/discover", primitive: "lifecycle", expect: "supportedVersions + capabilities + serverInfo", build: () => MESSAGES.discover(nextId()) },
      ],
    }
    : {
      id: "handshake",
      title: "Handshake",
      note: "This must come first, and only once per session, so the page does it for you: initialize, the server's result, then notifications/initialized. It is the first block in the transcript.",
      actions: [],
    };

  const failures = [
    { label: "unknown tool", primitive: "error", expect: isMcpa ? "SDK 1.x: an isError:true RESULT whose text says -32602 - the v2 weather lab answers with a real JSON-RPC error instead" : "-32602 protocol error (the model cannot fix a tool that does not exist)", build: () => MESSAGES.callTool(nextId(), "does_not_exist", {}) },
    modern
      ? { label: "initialize (the 2025 handshake)", primitive: "error", expect: isOpenMeteo ? "-32601 here too, because this page wraps every message in the 2026-07-28 envelope. A real 2025 client (no _meta, no 2026 header) DOES get an initialize result from this dual-era server - the strict local lab refuses it with -32022" : "-32601 Method not found (HTTP 404): the 2026-07-28 protocol has no initialize. Sent with a 2025 version header instead, the strict endpoint refuses it earlier with -32020", build: () => MESSAGES.initialize(nextId()) }
      : { label: "server/discover (2026-07-28 only)", primitive: "error", expect: "-32601 Method not found: a 2025 connection has no discover", build: () => MESSAGES.discover(nextId()) },
  ];
  if (isWeather) {
    failures.push(
      { label: "get_alerts {ZZ} - live API rejects it", primitive: "error", expect: "isError:true naming NWS's HTTP 400: 'ZZ' passes our schema (2 letters), the real API refuses it", build: () => MESSAGES.callTool(nextId(), "get_alerts", { state: "ZZ" }) },
      { label: "get_forecast London - live API 404", primitive: "error", expect: "isError:true naming NWS's HTTP 404: the point is outside US coverage", build: () => MESSAGES.callTool(nextId(), "get_forecast", { latitude: 51.5072, longitude: -0.1276 }) },
      { label: "bad argument (schema)", primitive: "error", expect: "isError:true with a validation message (SEP-1303) - never reaches the API", build: () => MESSAGES.callTool(nextId(), "get_alerts", { state: "California" }) },
      { label: "always_fails", primitive: "error", expect: "isError:true RESULT - a failure the model can read and act on", build: () => MESSAGES.callTool(nextId(), "always_fails", {}) },
      { label: "throws_unexpected", primitive: "error", expect: "contained as isError:true; the session survives", build: () => MESSAGES.callTool(nextId(), "throws_unexpected", {}) },
      { label: "resources/read unknown uri", primitive: "error", expect: "-32602 (resource not found; clients may still accept legacy -32002)", build: () => MESSAGES.readResource(nextId(), "weather://nope") },
      { label: "resources/list made-up cursor", primitive: "error", expect: "-32602 - a cursor is only valid if this server issued it", build: () => MESSAGES.resourcesList(nextId(), "not-a-real-cursor") },
      { label: "prompts/get missing argument", primitive: "error", expect: "-32602 - a required prompt argument was not supplied", build: () => MESSAGES.getPrompt(nextId(), "plan_outdoor_activity", {}) },
    );
  }
  if (isOpenMeteo) {
    failures.push(
      { label: "get_forecast {latitude: 999}", primitive: "error", expect: "input validation error in the tool RESULT (latitude <= 90) - never reaches Open-Meteo", build: () => MESSAGES.callTool(nextId(), "openmeteo_get_forecast", { latitude: 999, longitude: 24.11 }) },
      { label: "search_locations missing name", primitive: "error", expect: "validation error naming the required name argument", build: () => MESSAGES.callTool(nextId(), "openmeteo_search_locations", {}) },
    );
  }
  if (isMcpa) {
    failures.push(
      { label: "bad argument (schema)", primitive: "error", expect: "isError:true with \"Input validation error\" - the model sees it and can retry", build: () => MESSAGES.callTool(nextId(), "search_concepts", { query: 42 }) },
      { label: "missing argument", primitive: "error", expect: "isError:true naming the missing 'query'", build: () => MESSAGES.callTool(nextId(), "search_concepts", {}) },
      { label: "resources/read unknown uri", primitive: "error", expect: "-32602 JSON-RPC error: resource not found (the app, not the model, handles this)", build: () => MESSAGES.readResource(nextId(), "mcpa://nope") },
      { label: "prompts/get missing argument", primitive: "error", expect: "-32602 JSON-RPC error: invalid prompt arguments (concept is required)", build: () => MESSAGES.getPrompt(nextId(), "teach-concept", {}) },
    );
  }

  const flows = [
    meet,
    {
      id: "lists",
      title: "Ask what it offers",
      note: "Three doors, three controllers: the model picks tools, the app picks resources, the user picks prompts.",
      actions: [
        { label: "tools/list", primitive: "tools", expect: "tools with name + inputSchema (the contract the model reads)", build: () => MESSAGES.toolsList(nextId()) },
        { label: "resources/list", primitive: "resources", expect: "resources with uri + mimeType - data, not actions (a server may expose none: an empty list is valid)", build: () => MESSAGES.resourcesList(nextId()) },
        ...(state.resourceCursor === undefined ? [] : [{ label: "resources/list next page", primitive: "resources", expect: "the next page: the nextCursor from the last reply goes back as params.cursor", build: () => MESSAGES.resourcesList(nextId(), state.resourceCursor) }]),
        { label: "resources/templates/list", primitive: "resources", expect: "URI templates (none declared here - an empty list)", build: () => MESSAGES.templatesList(nextId()) },
        { label: "prompts/list", primitive: "prompts", expect: "prompts with the arguments the user will fill in (an empty list is valid)", build: () => MESSAGES.promptsList(nextId()) },
      ],
    },
    {
      id: "use",
      title: "Use it",
      note: "A tool acts, a resource informs, a prompt composes messages. The examples send straight away; pick your own once the lists have run.",
      actions: happyPathActions(),
    },
  ];

  const asking = askingActions(modern);
  if (asking.length > 0) {
    flows.push({
      id: "asks",
      title: modern ? "The server needs more input (MRTR)" : "The server asks you (elicitation)",
      note: modern
        ? "The result says input_required. You answer by sending the call again under a NEW id, echoing requestState."
        : "While your call waits, the server sends its own request, elicitation/create. You answer it, then your call gets its result.",
      actions: asking,
    });
  }

  // Only a request that was sent and is still running may be cancelled, so the button needs one.
  const open = state.exchanges.cancellable().pop();
  flows.push({
    id: "cancel",
    title: "Cancel a request",
    note: overHttp
      ? "Over HTTP there is no message for this: the client closes the response stream, and the server must treat that as a cancellation."
      : "Start a call that waits for you, then cancel it instead of answering. The notification names the id of the running request and gets no reply.",
    actions: overHttp ? [] : [
      ...asking.slice(0, 1),
      {
        label: "notifications/cancelled",
        primitive: "notification",
        expect: open === undefined ? "nothing is running, so there is nothing to cancel yet" : `no reply: request ${open} stops, and its result never comes`,
        disabled: open === undefined,
        build: () => MESSAGES.cancelled(open),
      },
    ],
  });
  flows.push({ id: "failures", title: "Break it on purpose", note: "The layer that catches it is the lesson: protocol error vs execution error vs upstream error.", actions: failures });

  if (lab.auth) {
    const [walk, broken] = oauthFlows();
    flows.unshift(walk);
    flows.push(broken);
  }

  // The invoke row needs the lists first, so it is built from what the transcript showed.
  const invoke = flows.find((flow) => flow.id === "use");

  if (state.tools.length > 0) {
    invoke.actions.push({
      label: "tools/call",
      primitive: "tools",
      expect: "a result the model reads - or isError:true if the call failed",
      fillOnly: true,
      build: () => {
        const name = el("tool-select").value;
        return MESSAGES.callTool(nextId(), name, sampleArguments(state.toolSchemas[name]));
      },
      control: { id: "tool-select", options: state.tools },
    });
  }
  if (state.resources.length > 0) {
    invoke.actions.push({
      label: "resources/read",
      primitive: "resources",
      expect: "contents[] with uri + mimeType + text",
      build: () => MESSAGES.readResource(nextId(), el("resource-select").value),
      control: { id: "resource-select", options: state.resources },
    });
  }
  if (state.prompts.length > 0) {
    invoke.actions.push({
      label: "prompts/get",
      primitive: "prompts",
      expect: "messages[] ready for the model - a prompt is a template, not a call",
      fillOnly: true,
      build: () => {
        const name = el("prompt-select").value;
        const args = {};
        for (const arg of state.promptArgs[name] || []) args[arg.name] = sampleFor(arg.name, { type: "string" });
        return MESSAGES.getPrompt(nextId(), name, args);
      },
      control: { id: "prompt-select", options: state.prompts },
    });
  }
  if (state.tools.length + state.resources.length + state.prompts.length === 0) {
    invoke.actions.push({
      label: "pick your own",
      primitive: "lifecycle",
      expect: "run the lists in the step above first: they say what there is to pick",
      disabled: true,
    });
  }

  return flows;
}

/**
 * Arguments for a tool: a sample value for each REQUIRED property only. Filling optional ones
 * with placeholders (country: "example") turns a valid call into a validation error.
 */
function sampleArguments(schema) {
  const args = {};
  const properties = (schema && schema.properties) || {};
  const required = new Set((schema && schema.required) || []);
  for (const [field, definition] of Object.entries(properties)) {
    if (!required.has(field)) continue;
    const value = sampleFor(field, definition || {});
    if (value !== null) args[field] = value;
  }
  return args;
}

/** Calls the server cannot finish without asking you something first. */
function askingActions(modern) {
  const lab = state.currentLabId;
  if (lab === "mcpa-stdio") {
    return [{ label: "tools/call quiz_me", primitive: "tools", expect: "the server ASKS which topic (a request with its own id) and waits - answer it in the panel above", build: () => MESSAGES.callTool(nextId(), "quiz_me", {}) }];
  }
  if (WEATHER_LABS.has(lab)) {
    return [
      { label: "tools/call confirm_and_fetch_alerts", primitive: "tools", expect: modern ? "input_required with an embedded elicitation, then a live alerts fetch after you answer" : "the server sends an elicitation/create REQUEST and waits - answer it in the panel above", build: () => MESSAGES.callTool(nextId(), "confirm_and_fetch_alerts", { state: "NY" }) },
      { label: "tools/call two_round_forecast", primitive: "tools", expect: modern ? "input_required carrying a sealed requestState (two rounds), then a live forecast" : "two elicitation/create REQUESTS in turn, each answered in the panel above", build: () => MESSAGES.callTool(nextId(), "two_round_forecast", { location: "Seattle" }) },
      { label: "tools/call mrtr_never_completes", primitive: "tools", expect: modern ? "keeps asking - a real client gives up at its own round limit" : "it asks again every time you answer - a client needs its own limit", build: () => MESSAGES.callTool(nextId(), "mrtr_never_completes", {}) },
    ];
  }
  if (lab === "gmail-http") {
    return [{ label: "tools/call compose_from_template", primitive: "tools", expect: "asks WHICH template first, then that template's placeholders, then writes the draft - answer both rounds in the panel above", build: () => MESSAGES.callTool(nextId(), "compose_from_template", { to: state.account || "draft-target@example.com" }) }];
  }
  return [];
}

/** Ready-made calls with real arguments. */
function happyPathActions() {
  const lab = state.currentLabId;
  if (!lab) return [];

  if (lab === "mcpa-stdio") {
    return [
      { label: "tools/call search_concepts {MRTR}", primitive: "tools", expect: "cheat-sheet passages about MRTR, with scores", build: () => MESSAGES.callTool(nextId(), "search_concepts", { query: "MRTR" }) },
      { label: "tools/call get_questions_by_tag {mrtr}", primitive: "tools", expect: "questions from the bank tagged mrtr (answers hidden)", build: () => MESSAGES.callTool(nextId(), "get_questions_by_tag", { tag: "mrtr" }) },
      { label: "tools/call get_weak_areas", primitive: "tools", expect: "topics ranked by weakness - it reads saved quiz results", build: () => MESSAGES.callTool(nextId(), "get_weak_areas", {}) },
      { label: "resources/read mcpa://glossary", primitive: "resources", expect: "markdown glossary - data the application loads, no tool involved", build: () => MESSAGES.readResource(nextId(), "mcpa://glossary") },
      { label: "prompts/get teach-concept {MRTR}", primitive: "prompts", expect: "messages[] with the concept substituted - nothing runs", build: () => MESSAGES.getPrompt(nextId(), "teach-concept", { concept: "MRTR" }) },
    ];
  }

  if (WEATHER_LABS.has(lab)) {
    return [
      { label: "tools/call get_alerts {CA}", primitive: "tools", expect: "live NWS alerts - this really calls api.weather.gov", build: () => MESSAGES.callTool(nextId(), "get_alerts", { state: "CA" }) },
      { label: "tools/call get_forecast {Seattle}", primitive: "tools", expect: "live forecast: two upstream calls (points -> gridpoint forecast)", build: () => MESSAGES.callTool(nextId(), "get_forecast", { latitude: 47.6062, longitude: -122.3321 }) },
      { label: "resources/read weather://alert-severity", primitive: "resources", expect: "static markdown - no network call", build: () => MESSAGES.readResource(nextId(), "weather://alert-severity") },
      { label: "prompts/get plan_outdoor_activity", primitive: "prompts", expect: "messages[] telling the model which tools to call - the prompt itself calls nothing", build: () => MESSAGES.getPrompt(nextId(), "plan_outdoor_activity", { location: "Seattle, WA", when: "Saturday afternoon" }) },
    ];
  }

  if (lab === "open-meteo-remote") {
    return [
      { label: "tools/call openmeteo_search_locations {Riga}", primitive: "tools", expect: "coordinates + timezone for Riga - step 1 of the server's own documented workflow", build: () => MESSAGES.callTool(nextId(), "openmeteo_search_locations", { name: "Riga", count: 1 }) },
      { label: "tools/call openmeteo_get_forecast {Riga, now}", primitive: "tools", expect: "live current temperature + wind, as text AND structuredContent", build: () => MESSAGES.callTool(nextId(), "openmeteo_get_forecast", { latitude: 56.946, longitude: 24.106, current_variables: ["temperature_2m", "wind_speed_10m"], timezone: "auto" }) },
      { label: "tools/call openmeteo_get_forecast {Seattle, 3 days}", primitive: "tools", expect: "daily max/min for 3 days - global coverage, unlike the US-only NWS", build: () => MESSAGES.callTool(nextId(), "openmeteo_get_forecast", { latitude: 47.6062, longitude: -122.3321, daily_variables: ["temperature_2m_max", "temperature_2m_min"], forecast_days: 3, timezone: "auto" }) },
    ];
  }

  if (lab === "gmail-http") {
    const target = () => state.account || "draft-target@example.com";
    return [
      { label: "resources/read gmail://account", primitive: "resources", expect: "which mailbox this server acts as - read it first, then address the draft there", build: () => MESSAGES.readResource(nextId(), "gmail://account") },
      {
        label: "tools/call create_draft_from_template",
        primitive: "tools",
        expect: "a REAL draft in Gmail → Drafts. Needs `npm run auth` once; read gmail://account first to address it to your mailbox",
        build: () =>
          MESSAGES.callTool(nextId(), "create_draft_from_template", {
            to: target(),
            template: "3-way-intro",
            user_name: "Wire View",
            recipient_name: "Bob",
          }),
      },
      { label: "resources/read gmail://templates", primitive: "resources", expect: "the draft templates and their placeholders (each template is its own resource too)", build: () => MESSAGES.readResource(nextId(), "gmail://templates") },
      { label: "prompts/get intro_email", primitive: "prompts", expect: "messages[] for an introduction email - a template, nothing is drafted or sent", build: () => MESSAGES.getPrompt(nextId(), "intro_email", { recipient_name: "Bob", user_name: "Guna", context: "met at the MCP meetup" }) },
      {
        label: "tools/call create_draft",
        primitive: "tools",
        expect: "a plain-text real draft - also visible in Gmail → Drafts",
        build: () =>
          MESSAGES.callTool(nextId(), "create_draft", {
            to: target(),
            subject: "Wire view draft",
            body: "Created from the Protocol Lab. Nothing was sent.",
          }),
      },
    ];
  }

  return [];
}

const stepsKey = () => JSON.stringify([state.exchanges.cancellable().pop(), ...["handshake", "discover", "signin"].map(state.exchanges.finished)]);

function renderFlows() {
  const host = el("flow-map");
  state.stepsKey = stepsKey();
  // A reply can redraw the steps at any moment: keep what was picked and where the keyboard is.
  const picked = [...host.querySelectorAll("select")].map((select) => [select.id, select.value]);
  const focused = host.contains(document.activeElement) ? document.activeElement.textContent : null;
  host.replaceChildren();

  const flows = flowsFor();
  if (flows.length === 0) {
    const empty = document.createElement("p");
    empty.className = "flow-note";
    empty.textContent = "Pick a server on the left. Its steps appear here in the order the protocol runs them.";
    host.append(empty);
  }
  flows.forEach((flow, index) => {
    // Collapsible: the map is long, and groups you are not using should not push the rest away.
    const group = document.createElement("details");
    group.className = "flow-group";
    group.open = state.openFlows.has(flow.id);
    group.addEventListener("toggle", () => {
      // The event comes late: a redrawn group must not close its own replacement.
      if (!group.isConnected) return;
      if (!group.open) {
        state.openFlows.delete(flow.id);
        return;
      }
      // Accordion: one long list open at a time, or the map becomes a scroll marathon again.
      state.openFlows.clear();
      state.openFlows.add(flow.id);
      for (const other of host.querySelectorAll(".flow-group[open]")) if (other !== group) other.open = false;
    });

    const heading = document.createElement("summary");
    heading.textContent = `${index + 1} · ${flow.title}`;
    if (state.exchanges.finished(flow.id)) heading.append(badge("done", "answered"));
    group.append(heading);

    const note = document.createElement("p");
    note.className = "flow-note";
    note.textContent = flow.note;
    group.append(note);

    for (const action of flow.actions) {
      const row = document.createElement("div");
      row.className = "flow-action";

      const head = document.createElement("div");
      head.className = "flow-head";

      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn flow-btn";
      button.textContent = action.label;
      if (action.disabled) button.disabled = true;
      button.addEventListener("click", () => {
        if (action.run) {
          action.run();
          return;
        }
        const message = action.build();
        el("raw-message").value = JSON.stringify(message, null, 2);
        el("compose-box").open = true;
        if (action.fillOnly) {
          setHint("Filled in below - edit the arguments, then press Send.");
          el("raw-message").focus();
          return;
        }
        send(message);
      });
      head.append(button);
      head.append(badge(PRIMITIVE_LABEL[action.primitive] || action.primitive, `prim-${action.primitive}`));

      if (action.control) {
        const select = document.createElement("select");
        select.id = action.control.id;
        select.className = "btn";
        for (const option of action.control.options) {
          const node = document.createElement("option");
          node.value = option;
          node.textContent = option;
          select.append(node);
        }
        head.append(select);
      }
      row.append(head);

      const expect = document.createElement("p");
      expect.className = "flow-expect";
      expect.textContent = "expect: " + action.expect;
      row.append(expect);

      group.append(row);
    }

    host.append(group);
  });

  for (const [id, value] of picked) {
    const select = el(id);
    if (select && [...select.options].some((option) => option.value === value)) select.value = value;
  }
  if (focused) [...host.querySelectorAll("button, summary")].find((node) => node.textContent === focused)?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------- labs rail

async function loadLabs() {
  const data = await (await fetch(api("/"))).json();
  state.labs = data.labs;
  renderLabs();
}

function renderLabs() {
  const list = el("lab-list");
  list.replaceChildren();

  let era = null;
  for (const lab of state.labs) {
    if (lab.era !== era) {
      era = lab.era;
      const heading = document.createElement("li");
      heading.className = "lab-era";
      const name = document.createElement("strong");
      name.textContent = era === "modern" ? "Current protocol (2026-07-28)" : "Older protocol (2025)";
      const how = document.createElement("span");
      how.textContent = era === "modern" ? "No handshake: every request stands alone" : "Starts with a handshake";
      heading.append(name, how);
      list.append(heading);
    }
    const item = document.createElement("li");
    const card = document.createElement("button");
    card.type = "button";
    card.className = "lab-card";
    card.setAttribute("aria-current", String(lab.id === state.currentLabId));

    const title = document.createElement("h3");
    title.textContent = lab.name;
    card.append(title);

    const meta = document.createElement("div");
    meta.className = "lab-meta";
    const learn = document.createElement("span");
    learn.className = "lab-learn";
    learn.textContent = lab.learn;
    meta.append(learn);
    if (lab.running) meta.append(badge("live", "live"));
    if (lab.pending) meta.append(badge("pending", "pending"));
    card.append(meta);

    // Everything else is a tooltip: the card's job is to be picked.
    const facts = [
      lab.origin === "subprocess" ? "spawned here" : lab.origin === "remote" ? "remote" : "localhost" + (lab.port ? ":" + lab.port : ""),
      lab.pending,
      lab.upstream ? "calls " + lab.upstream : null,
      // Deprecated FEATURES, which is what "legacy" should mean - not the transport.
      ...(lab.deprecated || []).map((feature) => "deprecated: " + feature.split(" (")[0]),
    ].filter(Boolean);
    card.title = facts.join(" · ");

    if (lab.pending) card.disabled = true;
    else card.addEventListener("click", () => selectLab(lab.id));
    item.append(card);
    list.append(item);
  }
}

// ---------------------------------------------------------------- session

async function selectLab(labId) {
  if (state.sessionId) await stopSession();
  state.currentLabId = labId;
  state.openFlows = new Set([currentLab() && currentLab().auth ? "signin" : "lists"]);
  state.tools = [];
  state.resources = [];
  state.resourceCursor = undefined;
  state.prompts = [];
  state.toolSchemas = {};
  state.promptArgs = {};
  state.pendingInitializeId = null;
  state.exchanges = createExchanges();
  state.exchangeNodes.clear();
  state.sentById.clear();
  renderLabs();
  renderFlows();

  const lab = currentLab();
  el("session-title").textContent = lab ? lab.name : labId;
  el("transcript").replaceChildren();
  el("transcript-empty").style.display = "";
  el("mtrr-helper").hidden = true;
  el("oauth-helper").hidden = true;
  setSessionState("starting", "");
  setHint(lab && lab.transport === "http" ? "Starting the HTTP lab..." : "Spawning the stdio server...");

  const response = await fetch(api(`/${labId}/start`), { method: "POST" });
  if (!response.ok) {
    setSessionState("failed", "era-legacy");
    const body = await response.json().catch(() => ({}));
    setHint("Could not start that lab: " + (body.error || `HTTP ${response.status}`), "error");
    return;
  }
  const data = await response.json();
  state.sessionId = data.sessionId;
  el("btn-send").disabled = false;
  setSessionState("live", "live");
  openStream();

  if (data.reused) {
    // The server kept this session: its transcript replays and its handshake already happened.
    setHint("Reconnected to the session that was already running - its transcript is replayed.");
    return;
  }

  if (lab && lab.era === "modern") {
    // No initialize in the modern era: discover is an optional probe, each request stands alone.
    const probe = MESSAGES.discover(nextId());
    el("raw-message").value = JSON.stringify(probe, null, 2);
    await send(probe);
    setHint(lab.auth
      ? "Session started. This server is protected, so the probe got 401 - follow step 1, ① to ④."
      : "Session started. Modern era: no initialize - server/discover sent; every request carries its own _meta.");
  } else {
    const handshake = MESSAGES.initialize(nextId());
    state.pendingInitializeId = handshake.id;
    el("raw-message").value = JSON.stringify(handshake, null, 2);
    await send(handshake);
    setHint("Session started. initialize sent - notifications/initialized follows once the server replies.");
  }
}

function openStream() {
  if (state.source) state.source.close();
  const source = new EventSource(api(`/${state.currentLabId}/events?sessionId=${state.sessionId}`));
  state.source = source;
  source.onmessage = (event) => {
    try { appendEntry(JSON.parse(event.data)); } catch { /* ignore malformed frames */ }
  };
  source.onerror = async () => {
    // EventSource retries by itself. After an app restart the session is gone for good and the
    // retries would loop on 404, so check and reset instead.
    try {
      const data = await (await fetch(api("/"))).json();
      const lab = data.labs.find((candidate) => candidate.id === state.currentLabId);
      if (!lab || lab.sessionId !== state.sessionId) {
        source.close();
        if (state.source === source) state.source = null;
        state.sessionId = null;
        el("btn-send").disabled = true;
        setSessionState("ended", "idle");
        setHint("This session no longer exists on the server (was the app restarted?). Pick the lab again.", "error");
      }
    } catch {
      setHint("Transcript stream interrupted — is the app server still up?", "error");
    }
  };
}

async function stopSession() {
  if (state.source) state.source.close();
  state.source = null;
  try {
    await fetch(api(`/${state.currentLabId}/stop`), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: state.sessionId }),
    });
  } catch { /* server may already be gone */ }
  state.sessionId = null;
  setSessionState("idle", "idle");
  el("btn-send").disabled = true;
}

// ---------------------------------------------------------------- transcript

function classify(entry) {
  if (entry.text !== undefined) return "text";
  if (entry.raw !== undefined) return "raw";
  const message = entry.message || {};
  if (message.method) {
    const isNotification = message.id === undefined;
    return isNotification ? "notification" : "request";
  }
  if (message.error !== undefined) return "error";
  return "response";
}

function labelFor(entry) {
  if (entry.text !== undefined) return entry.direction === "stderr" ? "stderr" : entry.direction === "http" ? "HTTP" : "system";
  if (entry.raw !== undefined) return "non-JSON line";
  const message = entry.message || {};
  if (message.method) return message.method;
  if (message.error !== undefined) return `error ${message.error.code}`;
  if (entry.direction === "down") return "your answer";
  if (message.result && message.result.resultType === "input_required") return "result: input_required";
  if (message.result && message.result.isError) return "result: isError true";
  return "result";
}

const STATUS_CLASS = { waiting: "awaiting", asking: "awaiting", "needs input": "awaiting", failed: "err", "tool failed": "err", refused: "err", cancelled: "oneway", "one-way": "oneway" };
const STATUS_TEXT = { waiting: "waiting for the reply", asking: "the server is asking you", answered: "answered", failed: "protocol error", "tool failed": "tool failed (isError)", refused: "refused before MCP", "one-way": "one-way, no reply" };

/** One block per exchange: the request, whatever happened while it ran, and its response. */
function exchangeNode(exchange) {
  let node = state.exchangeNodes.get(exchange);
  if (!node) {
    const block = document.createElement("li");
    block.className = "exchange";
    const head = document.createElement("div");
    head.className = "exchange-head";
    const title = document.createElement("strong");
    title.textContent = `${exchange.number}. ${exchange.phase === "handshake" && currentLab()?.era !== "modern" ? "Handshake" : exchange.title}`;
    const status = document.createElement("span");
    head.append(title, status);
    const steps = document.createElement("ol");
    steps.className = "exchange-steps";
    block.append(head, steps);
    el("transcript").append(block);
    node = { status, steps };
    state.exchangeNodes.set(exchange, node);
  }
  node.status.className = `badge ${STATUS_CLASS[exchange.status] || "answered"}`;
  node.status.textContent = (STATUS_TEXT[exchange.status] || exchange.status) + (exchange.rounds > 1 ? ` · ${exchange.rounds} rounds` : "");
  return node;
}

function appendEntry(entry) {
  const kind = classify(entry);
  const message = entry.message || {};
  const exchange = state.exchanges.place(entry);

  // The OAuth callback finished in the other tab: the consent helper has done its job.
  if (entry.direction === "http" && /^token stored/.test(entry.text || "")) el("oauth-helper").hidden = true;

  // Remember the lists so the Invoke row can offer real names.
  if (message.result && Array.isArray(message.result.tools)) {
    state.tools = message.result.tools.map((tool) => tool.name);
    state.toolSchemas = Object.fromEntries(message.result.tools.map((tool) => [tool.name, tool.inputSchema]));
    renderFlows();
  }
  // Asking without a cursor starts the list again, so forget the pages of the previous read.
  if (message.method === "resources/list" && (message.params || {}).cursor === undefined) state.resources = [];
  if (message.result && Array.isArray(message.result.resources)) {
    // Pages add up: replacing the list would leave only the last page to pick from.
    state.resources = [...new Set([...state.resources, ...message.result.resources.map((resource) => resource.uri)])];
    state.resourceCursor = message.result.nextCursor;
    renderFlows();
  }
  if (message.result && Array.isArray(message.result.prompts)) {
    state.prompts = message.result.prompts.map((prompt) => prompt.name);
    state.promptArgs = Object.fromEntries(message.result.prompts.map((prompt) => [prompt.name, prompt.arguments || []]));
    renderFlows();
  }

  // If the account resource has been read, keep the address for the gmail happy path.
  const contents = entry.message && entry.message.result && entry.message.result.contents;
  if (Array.isArray(contents) && contents[0] && contents[0].uri === "gmail://account") {
    const match = String(contents[0].text || "").match(/[^\s*]+@[^\s*]+\.[^\s*]+/);
    if (match) {
      state.account = match[0];
      renderFlows();
    }
  }

  el("transcript-empty").style.display = "none";

  const item = document.createElement("li");
  item.className = `entry ${entry.direction}${entry.raw ? " raw" : ""} kind-${kind}`;

  const head = document.createElement("div");
  head.className = "entry-head";

  const arrow = entry.direction === "down" ? "→" : entry.direction === "up" ? "←" : "·";
  const name = document.createElement("span");
  name.className = "entry-method";
  name.textContent = `${arrow} ${labelFor(entry)}`;
  head.append(name);

  if (kind !== "text" && kind !== "raw") {
    head.append(badge(entry.direction === "down" ? "client → server" : "server → client", kind === "error" ? "kind err" : "kind"));
  }

  if (message.id !== undefined) {
    const idNode = document.createElement("span");
    idNode.className = "entry-id";
    idNode.textContent = `id ${message.id}`;
    head.append(idNode);
  }

  const time = document.createElement("span");
  time.className = "entry-time";
  time.textContent = new Date(entry.ts).toLocaleTimeString();
  head.append(time);
  item.append(head);

  const preview = document.createElement("div");
  preview.className = "entry-preview";
  preview.textContent = entry.text !== undefined
    ? entry.text
    : JSON.stringify(entry.raw !== undefined ? entry.raw : entry.message);
  item.append(preview);

  if (entry.direction === "down" && message.id !== undefined && message.method) state.sentById.set(message.id, message);

  // Keep ids unique after a reconnect replays an older transcript.
  if (entry.direction === "down" && typeof message.id === "number" && message.id > state.nextId) state.nextId = message.id;

  item.addEventListener("click", () => selectEntry(entry, item));
  (exchange ? exchangeNode(exchange).steps : el("transcript")).append(item);
  // What can be cancelled, and which steps are done, follows from the exchanges.
  if (stepsKey() !== state.stepsKey) renderFlows();
  item.scrollIntoView({ block: "nearest" });

  // Answered, retried or cancelled: the panel has done its job (also when a transcript replays).
  const params = message.params || {};
  if (entry.direction === "down" && (!message.method || message.method === "notifications/cancelled" || params.inputResponses || params.requestState)) {
    el("mtrr-helper").hidden = true;
  }

  // The server is ASKING us something (legacy-era elicitation): answer it, or its tool call hangs.
  if (entry.direction === "up" && message.method === "elicitation/create" && message.id !== undefined) {
    renderElicitationHelper(message);
  }

  // Legacy handshake, step 3: the initialize reply arrived, so tell the server we are ready.
  if (entry.direction === "up" && state.pendingInitializeId !== null && message.id === state.pendingInitializeId) {
    state.pendingInitializeId = null;
    // Quiet: the session-started hint set by selectLab should stay visible.
    // Not ready until it is sent: no other request may overtake the end of the handshake.
    if (message.result) {
      state.pendingInitializeId = "finishing";
      send(MESSAGES.initialized(), true).finally(() => { state.pendingInitializeId = null; });
    }
  }

  if (kind === "response" && message.result && message.result.resultType === "input_required") {
    renderMtrrHelper(message);
  }

  window.dispatchEvent(new CustomEvent("lab:entry", { detail: entry }));
}

function selectEntry(entry, node) {
  state.selected = entry;
  for (const other of el("transcript").querySelectorAll(".entry")) other.removeAttribute("aria-current");
  node.setAttribute("aria-current", "true");
  el("detail").classList.remove("is-empty");
  el("detail").textContent = describeEntry(entry);

  // This pane only shows a message. Sending one again means putting it in the editor first.
  const selected = entry.message;
  const resend = el("btn-edit-send");
  const canResend = Boolean(selected && typeof selected.method === "string");
  resend.disabled = !canResend;
  resend.title = canResend
    ? "Copy this request into the editor with a fresh id"
    : "Only a request or notification can be sent again - this entry is a reply or a note";
}

/** Detail pane: one readable header line, then exactly the payload - never the internal entry object. */
function describeEntry(entry) {
  const where = {
    down: "client → server",
    up: "server → client",
    stderr: "server log (stderr)",
    system: "Protocol Lab note",
    http: "HTTP exchange",
  }[entry.direction] || entry.direction;
  const header = `${where} · ${new Date(entry.ts).toLocaleTimeString()}`;
  if (entry.message !== undefined) return `${header}\n\n${JSON.stringify(entry.message, null, 2)}`;
  if (entry.raw !== undefined) return `${header} · not valid JSON-RPC\n\n${entry.raw}`;
  const body = entry.body === undefined ? "" : `\n\n${typeof entry.body === "string" ? entry.body : JSON.stringify(entry.body, null, 2)}`;
  return `${header}\n\n${entry.text}${body}`;
}

// ---------------------------------------------------------------- MRTR helper

function sampleFor(field, schema) {
  if (schema.enum && schema.enum.length > 0) return schema.enum[0];
  if (schema.type === "boolean") return true;
  if (schema.type === "number" || schema.type === "integer") {
    if (/lat/i.test(field)) return 47.6;
    if (/lon/i.test(field)) return -122.33;
    return 1;
  }
  if (schema.type === "string") {
    if (/^state$/i.test(field)) return "CA";
    if (/^name$/i.test(field)) return "Riga";
    if (/query|topic|concept|tag/i.test(field)) return "MRTR";
    if (/location/i.test(field)) return "Seattle, WA";
    if (/when|date|time/i.test(field)) return "Saturday afternoon";
    if (/user_name/i.test(field)) return "Guna";
    if (/recipient_name/i.test(field)) return "Bob";
    if (/event/i.test(field)) return "Heat Advisory";
    return "example";
  }
  return null;
}

function buildRetry(original, result) {
  const requests = result.inputRequests || {};
  const responses = {};
  for (const [key, request] of Object.entries(requests)) {
    const properties = (request && request.params && request.params.requestedSchema && request.params.requestedSchema.properties) || {};
    const content = {};
    for (const [field, schema] of Object.entries(properties)) content[field] = sampleFor(field, schema);
    responses[key] = { action: "accept", content };
  }

  const params = { ...(original.params || {}) };
  if (Object.keys(responses).length > 0) params.inputResponses = responses;
  if (result.requestState) params.requestState = result.requestState;

  // The retry is an INDEPENDENT request: new id, correlation is via requestState.
  return { jsonrpc: "2.0", id: nextId(), method: original.method, params };
}

function renderMtrrHelper(resultMessage) {
  const original = state.sentById.get(resultMessage.id);
  const helper = el("mtrr-helper");
  helper.replaceChildren();

  const heading = document.createElement("strong");
  heading.textContent = "This reply asks for more input — step 2 of the MRTR flow";
  helper.append(heading);

  const explain = document.createElement("p");
  explain.className = "flow-note";
  explain.textContent = original
    ? "Answer it and the client retries the original call under a NEW id, echoing requestState. That is the whole pattern: no server-side session."
    : "The original request came from another client, so this page cannot rebuild the retry.";
  helper.append(explain);

  if (original) {
    const retry = buildRetry(original, resultMessage.result);
    const preview = document.createElement("pre");
    preview.className = "detail mono";
    preview.textContent = JSON.stringify(retry, null, 2);
    helper.append(preview);

    const actions = document.createElement("div");
    actions.className = "pane-actions";

    const sendIt = document.createElement("button");
    sendIt.type = "button";
    sendIt.className = "btn btn-primary";
    sendIt.textContent = "Answer & retry (new id)";
    sendIt.addEventListener("click", () => {
      el("raw-message").value = JSON.stringify(retry, null, 2);
      send(retry);
      helper.hidden = true;
    });
    actions.append(sendIt);

    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "btn btn-ghost";
    dismiss.textContent = "Dismiss";
    dismiss.addEventListener("click", () => { helper.hidden = true; });
    actions.append(dismiss);

    helper.append(actions);
  }

  helper.hidden = false;
}

// ---------------------------------------------------------------- OAuth (labs with auth)

function oauthFlows() {
  return [
    {
      id: "signin",
      title: "Sign in with OAuth",
      note: "This page plays the MCP client. Every HTTP exchange lands in the transcript; step ③ opens the consent page in a browser tab.",
      actions: [
        { label: "tools/list without a token", primitive: "error", expect: "HTTP 401 + WWW-Authenticate: Bearer resource_metadata=… scope=… - the client's cue to start OAuth", run: async () => { if (await oauthStep("forget-token", {}, true)) send(MESSAGES.toolsList(nextId())); } },
        { label: "① protected resource metadata", primitive: "lifecycle", expect: "RFC 9728: resource (the token audience) + authorization_servers + scopes_supported - URL taken from the 401 challenge", run: () => oauthStep("resource-metadata") },
        { label: "② authorization server metadata", primitive: "lifecycle", expect: "RFC 8414: authorize + token endpoints, S256 PKCE, iss response parameter supported", run: () => oauthStep("as-metadata") },
        { label: "③ authorize → consent → token", primitive: "lifecycle", expect: "state + PKCE challenge + resource → consent tab → redirect with code, state, iss → token request with the code_verifier → token stored", run: () => oauthStep("authorize") },
        { label: "④ tools/call whoami with the token", primitive: "tools", expect: "200: what the server verified from the token (client, scopes, audience) via ctx.http.authInfo", build: () => MESSAGES.callTool(nextId(), "whoami", {}) },
      ],
    },
    {
      id: "signin-failures",
      title: "Break the sign-in on purpose",
      note: "Each one is a check the resource server or the authorization server must make. Watch which one answers.",
      actions: [
        { label: "get_alerts without weather:alerts", primitive: "error", expect: "403 insufficient_scope naming weather:alerts (untick it on the consent page first). Then ③ again = step-up with the union of scopes", build: () => MESSAGES.callTool(nextId(), "get_alerts", { state: "CA" }) },
        { label: "tamper with the token", primitive: "error", expect: "the payload now claims weather:alerts but the signature no longer matches → 401 invalid_token", run: async () => { if (await oauthStep("tamper-token")) send(MESSAGES.toolsList(nextId())); } },
        { label: "token for another MCP server", primitive: "error", expect: "consent and token succeed (aud = http://127.0.0.1:3999/mcp), then any MCP call here is 401 - audience binding", run: () => oauthStep("authorize", { variant: "other-audience" }) },
        { label: "wrong PKCE code_verifier", primitive: "error", expect: "consent succeeds; the token endpoint answers 400 invalid_grant - a stolen code is useless without the verifier", run: () => oauthStep("authorize", { variant: "bad-verifier" }) },
        { label: "replay the last authorization code", primitive: "error", expect: "400 invalid_grant: authorization codes are single-use", run: () => oauthStep("replay-code") },
        { label: "forget the token", primitive: "notification", expect: "the next request goes out without Authorization → 401 again", run: () => oauthStep("forget-token") },
      ],
    },
  ];
}

async function oauthStep(step, options = {}, quiet = false) {
  if (!state.sessionId) {
    setHint("No live session — pick the OAuth lab first.", "error");
    return false;
  }
  const response = await fetch(api(`/${state.currentLabId}/oauth/${step}`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: state.sessionId, options }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    setHint(body.error || `refused (HTTP ${response.status})`, "error");
    return false;
  }
  if (body.authorizeUrl) renderOauthHelper(body.authorizeUrl);
  else if (!quiet) setHint("done - see the transcript", "ok");
  return true;
}

function renderOauthHelper(url) {
  const helper = el("oauth-helper");
  helper.replaceChildren();

  const heading = document.createElement("strong");
  heading.textContent = "Step ③ happens in a browser tab: the authorization server's consent page";

  const explain = document.createElement("p");
  explain.className = "flow-note";
  explain.textContent = "Approve - or untick weather:alerts to try step-up later. The server redirects back to this app, which checks state and iss, then exchanges the code. Watch the transcript.";

  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = "Open the consent page ↗";

  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "btn btn-ghost";
  dismiss.textContent = "Dismiss";
  dismiss.addEventListener("click", () => { helper.hidden = true; });

  helper.append(heading, explain, link, dismiss);
  helper.hidden = false;
  window.open(url, "_blank", "noopener");
}

/**
 * Legacy era: the server sends elicitation/create as a REQUEST and waits for a response with
 * the same id. (The modern era returns input_required instead - that is the MRTR helper above.)
 */
function renderElicitationHelper(request) {
  const helper = el("mtrr-helper");
  helper.replaceChildren();

  const heading = document.createElement("strong");
  heading.textContent = "The server is asking you something - its tool call is waiting";
  helper.append(heading);

  const question = document.createElement("p");
  question.className = "flow-note";
  question.textContent = (request.params && request.params.message) || "(no message)";
  helper.append(question);

  const schema = (request.params && request.params.requestedSchema) || {};
  const content = {};
  for (const [field, definition] of Object.entries(schema.properties || {})) {
    content[field] = sampleFor(field, definition || {});
  }

  const answer = { jsonrpc: "2.0", id: request.id, result: { action: "accept", content } };
  const preview = document.createElement("pre");
  preview.className = "detail mono";
  preview.textContent = JSON.stringify(answer, null, 2);
  helper.append(preview);

  const actions = document.createElement("div");
  actions.className = "pane-actions";

  const accept = document.createElement("button");
  accept.type = "button";
  accept.className = "btn btn-primary";
  accept.textContent = "Answer (accept)";
  accept.addEventListener("click", () => {
    el("raw-message").value = JSON.stringify(answer, null, 2);
    send(answer);
    helper.hidden = true;
  });
  actions.append(accept);

  const decline = document.createElement("button");
  decline.type = "button";
  decline.className = "btn";
  decline.textContent = "Decline";
  decline.addEventListener("click", () => {
    const refusal = { jsonrpc: "2.0", id: request.id, result: { action: "decline" } };
    el("raw-message").value = JSON.stringify(refusal, null, 2);
    send(refusal);
    helper.hidden = true;
  });
  actions.append(decline);

  helper.append(actions);
  helper.hidden = false;
}

// ---------------------------------------------------------------- send

async function send(message, quiet = false) {
  if (!state.sessionId) {
    setHint("No live session — pick a lab first.", "error");
    return false;
  }
  const response = await fetch(api(`/${state.currentLabId}/send`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: state.sessionId, message }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    setHint(body.error || `refused (HTTP ${response.status})`, "error");
    return false;
  }
  if (!quiet) setHint("sent", "ok");
  return true;
}

/** What the challenge view (lab-challenge-ui.js) may use of this page's session. */
window.protocolLab = {
  selectLab,
  send,
  nextId,
  hint: () => el("compose-hint").textContent,
  hideHelpers: () => { el("mtrr-helper").hidden = true; },
  /** true once the session is live and the legacy handshake, if any, has finished. */
  async ready() {
    for (let waited = 0; waited < 15000; waited += 100) {
      if (!state.sessionId) return false;
      if (state.pendingInitializeId === null) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  },
};

// ---------------------------------------------------------------- wiring

el("btn-send").addEventListener("click", () => {
  if (!el("raw-message").value.trim()) {
    setHint("The editor is empty - press a flow button, or select a request above and use Edit & send.", "error");
    return;
  }
  let message;
  try {
    message = JSON.parse(el("raw-message").value);
  } catch (error) {
    setHint("That is not valid JSON: " + error.message, "error");
    return;
  }
  // JSON-RPC ids must be unique within a session: re-sending the editor's request gets a fresh id.
  let renamed = null;
  if (message && message.method && message.id !== undefined && state.sentById.has(message.id)) {
    renamed = message.id;
    message.id = nextId();
    el("raw-message").value = JSON.stringify(message, null, 2);
  }
  send(message).then(() => {
    if (renamed !== null) setHint(`id ${renamed} was already used in this session - sent as id ${message.id}`);
  });
});

el("btn-inspector").addEventListener("click", async () => {
  const button = el("btn-inspector");
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "starting the Inspector…";
  setHint("Starting the MCP Inspector (the first run downloads it through npx - up to a minute).");
  try {
    const response = await fetch(api("/inspector/start"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      // The Inspector cannot start an HTTP lab itself, so the backend starts the selected one first.
      body: JSON.stringify({ labId: state.currentLabId }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      setHint(body.error || `could not start the Inspector (HTTP ${response.status})`, "error");
      return;
    }
    window.open(body.url, "_blank", "noopener");
    setHint((body.notes || []).join(" · ") + " - opened in a new tab. It connects as its own client, so its traffic is in ITS history, not this transcript.", "ok");
  } catch (error) {
    setHint("could not reach the app server: " + error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
});

el("toggle-stderr").addEventListener("change", (event) => {
  el("transcript").classList.toggle("hide-stderr", !event.target.checked);
});

el("btn-clear").addEventListener("click", () => {
  el("transcript").replaceChildren();
  el("transcript-empty").style.display = "";
  el("detail").textContent = "Click a message in the transcript to see it in full.";
  el("detail").classList.add("is-empty");
  el("mtrr-helper").hidden = true;
});

el("btn-edit-send").addEventListener("click", () => {
  const message = state.selected && state.selected.message;
  if (!message || typeof message.method !== "string") return;
  const copy = { ...message };
  // A new id: the old one is already spent in this session.
  if (copy.id !== undefined) copy.id = nextId();
  el("raw-message").value = JSON.stringify(copy, null, 2);
  el("compose-box").open = true;
  el("raw-message").focus();
  setHint(copy.id === undefined ? "Copied into the editor - press Send message." : `Copied into the editor as id ${copy.id} - press Send message.`);
});

el("btn-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(el("detail").textContent);
    setHint("selected message copied", "ok");
  } catch {
    setHint("clipboard blocked by the browser — select the text instead", "error");
  }
});

renderFlows();
loadLabs().catch(() => setHint("Could not reach /api/labs — is the app server running?", "error"));