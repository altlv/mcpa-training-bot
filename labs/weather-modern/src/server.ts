/**
 * weather-modern — the server definition (no transport, no side effects).
 *
 * Two entries use this factory:
 *   src/index.ts  stdio            (host spawns us; stdout is the JSON-RPC channel)
 *   src/http.ts   Streamable HTTP  (we listen on a port; one server per request)
 *
 * TOOL MAP
 *   HAPPY PATH  get_alerts                   live NWS call -> plain result
 *               get_forecast                 two live NWS calls (points -> forecast)
 *   MRTR        confirm_and_fetch_alerts     ONE elicitation round, no state
 *               two_round_forecast           TWO rounds threaded by requestState
 *               mrtr_never_completes         never completes -> client round limit
 *   ERRORS      always_fails                 isError:true (a RESULT, not a protocol error)
 *               throws_unexpected            unhandled throw -> contained as isError:true
 *   PAGING      resources/list               two per page, continued by an opaque cursor
 *   (real upstream failures: bad state code -> NWS 400, non-US point -> NWS 404; both
 *    come back as isError:true naming the status, so the model can self-correct)
 *   (client-driven: bad arguments -> isError:true (SEP-1303), unknown tool -> -32602)
 */
import {
  McpServer,
  inputRequired,
  acceptedContent,
  inputResponse,
  createRequestStateCodec,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { paginate } from "./paging.js";

// Overridable so the wire tests can point the server at a local fake instead of the internet.
const NWS_API_BASE = process.env.NWS_API_BASE ?? "https://api.weather.gov";
const UPSTREAM_TIMEOUT_MS = 10_000;
const USER_AGENT = "weather-lab/1.0";

type MrtrState = { stage: number; latitude?: number; longitude?: number };

/**
 * requestState round-trips through the client, so it is attacker-controlled on
 * re-entry: the spec says a server MUST integrity-protect it when it influences
 * behaviour, and the SDK protects nothing on its own.
 * LAB KEY ONLY - a real deployment reads this from the environment, and every
 * instance that may receive an echo must share it (why MRTR suits HTTP labs).
 */
const stateCodec = createRequestStateCodec<MrtrState>({
  key: "lab-only-hmac-key-change-me-0123456789abcdef",
  ttlSeconds: 300,
});

// ---------------------------------------------------------------- helpers

/**
 * What a weather lookup hands back: text for the model, whether it failed, and - for the two
 * tools that declare an outputSchema - the same answer as data.
 */
type WeatherText = { text: string; isError?: boolean; data?: Record<string, unknown> };

const upstreamFailure = (reason: string): WeatherText => ({ text: reason, isError: true });

/** Wrap as a CallToolResult. isError:true is an EXECUTION error the model reads - not a protocol error. */
function toolResult(result: WeatherText) {
  return {
    content: [{ type: "text" as const, text: result.text }],
    // A declared outputSchema is a contract: a successful result MUST carry conforming
    // structuredContent. Failures are exempt, and carry the text only.
    ...(result.data && !result.isError ? { structuredContent: result.data } : {}),
    ...(result.isError ? { isError: true } : {}),
  };
}

type Upstream<T> = { ok: true; data: T } | { ok: false; reason: string };

/** The human-readable part of an RFC 7807 problem+json body, which is what NWS sends on failure. */
function problemDetail(body: string): string {
  try {
    const problem = JSON.parse(body);
    const firstParam = problem.parameterErrors?.[0];
    const parts = [problem.detail ?? problem.title, firstParam ? `${firstParam.parameter} ${firstParam.message}` : ""];
    return parts.filter(Boolean).join(" - ").slice(0, 300);
  } catch {
    return body.slice(0, 200);
  }
}

/**
 * One call to the NWS API. Failures are REPORTED, not swallowed: the HTTP status and the
 * API's own detail travel back as an isError result, so the model can tell "no alerts"
 * apart from "wrong state code" or "that point is not in the US".
 */
async function makeNWSRequest<T>(url: string): Promise<Upstream<T>> {
  const headers = { "User-Agent": USER_AGENT, Accept: "application/geo+json" };
  let response: Response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  } catch (error) {
    console.error("NWS request failed:", url, error);
    const why = error instanceof Error && error.name === "TimeoutError"
      ? `no reply within ${UPSTREAM_TIMEOUT_MS / 1000}s`
      : error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `Weather API unreachable (${why}).` };
  }
  if (!response.ok) {
    const detail = problemDetail(await response.text());
    console.error("NWS answered", response.status, url, detail);
    return { ok: false, reason: `Weather API answered HTTP ${response.status}${detail ? `: ${detail}` : ""}` };
  }
  return { ok: true, data: (await response.json()) as T };
}

interface AlertFeature {
  properties: { event?: string; areaDesc?: string; severity?: string; status?: string; headline?: string };
}
interface AlertsResponse { features: AlertFeature[]; }
interface ForecastPeriod {
  name?: string; temperature?: number; temperatureUnit?: string;
  windSpeed?: string; windDirection?: string; shortForecast?: string;
}
interface PointsResponse { properties: { forecast?: string }; }
interface ForecastResponse { properties: { periods: ForecastPeriod[] }; }

function formatAlert(feature: AlertFeature): string {
  const p = feature.properties;
  return [
    `Event: ${p.event || "Unknown"}`,
    `Area: ${p.areaDesc || "Unknown"}`,
    `Severity: ${p.severity || "Unknown"}`,
    `Status: ${p.status || "Unknown"}`,
    `Headline: ${p.headline || "No headline"}`,
    "---",
  ].join("\n");
}

async function alertsTextFor(stateCode: string): Promise<WeatherText> {
  const reply = await makeNWSRequest<AlertsResponse>(
    `${NWS_API_BASE}/alerts/active?area=${encodeURIComponent(stateCode)}`,
  );
  if (!reply.ok) return upstreamFailure(`Could not fetch alerts for ${stateCode}. ${reply.reason}`);
  const features = reply.data.features || [];
  const alerts = features.map((feature) => ({
    event: feature.properties.event ?? "Unknown",
    area: feature.properties.areaDesc ?? "Unknown",
    severity: feature.properties.severity ?? "Unknown",
    status: feature.properties.status ?? "Unknown",
    headline: feature.properties.headline ?? "",
  }));
  const data = { state: stateCode, count: alerts.length, alerts };
  if (!features.length) return { text: `No active alerts for ${stateCode}`, data };
  return { text: `Active alerts for ${stateCode}:\n\n${features.map(formatAlert).join("\n")}`, data };
}

async function forecastTextFor(latitude: number, longitude: number): Promise<WeatherText> {
  const points = await makeNWSRequest<PointsResponse>(
    `${NWS_API_BASE}/points/${latitude.toFixed(4)},${longitude.toFixed(4)}`,
  );
  if (!points.ok) {
    return upstreamFailure(
      `Could not resolve ${latitude}, ${longitude} to an NWS grid point (US locations only). ${points.reason}`,
    );
  }
  const forecastUrl = points.data.properties?.forecast;
  if (!forecastUrl) return upstreamFailure(`The NWS API returned no forecast link for ${latitude}, ${longitude}.`);

  const forecast = await makeNWSRequest<ForecastResponse>(forecastUrl);
  if (!forecast.ok) return upstreamFailure(`Could not fetch the forecast for ${latitude}, ${longitude}. ${forecast.reason}`);
  const periods = forecast.data.properties?.periods || [];
  const data = {
    latitude,
    longitude,
    periods: periods.map((p) => ({
      name: p.name ?? "Unknown",
      temperature: p.temperature ?? null,
      temperatureUnit: p.temperatureUnit ?? "F",
      windSpeed: p.windSpeed ?? "",
      windDirection: p.windDirection ?? "",
      shortForecast: p.shortForecast ?? "",
    })),
  };
  if (!periods.length) return { text: "No forecast periods available", data };
  return {
    data,
    text: `Forecast for ${latitude}, ${longitude}:\n\n` + periods.map((p) =>
      [
        `${p.name || "Unknown"}:`,
        `Temperature: ${p.temperature ?? "Unknown"}°${p.temperatureUnit || "F"}`,
        `Wind: ${p.windSpeed || "Unknown"} ${p.windDirection || ""}`,
        `${p.shortForecast || "No forecast available"}`,
        "---",
      ].join("\n"),
    ).join("\n"),
  };
}

/** Static reference text served as a resource (no network, no tool call needed). */
const SEVERITY_DOC = `# NWS alert severity scale

| Severity | Meaning | What people are expected to do |
|---|---|---|
| Minor | Limited threat | Be aware; no action usually needed |
| Moderate | Possible threat | Prepare; watch for updates |
| Severe | Significant threat | Act on the instructions in the alert |
| Extreme | Extraordinary threat | Take immediate protective action |

An alert is *not* a forecast: a forecast says what is likely, an alert says something is
happening or imminent and carries official instructions.\n`;

const UNITS_DOC = `# Units and formatting

- The NWS API is US-only and returns imperial values (Fahrenheit, mph).
- \`get_forecast\` passes coordinates straight through, so only US locations resolve.
- State codes are two letters (\`CA\`, \`NY\`); the API is case-insensitive, this lab upper-cases them.
- Timestamps in forecasts are local to the forecast area, not UTC.\n`;

const ALERT_TYPES_DOC = `# Watch, warning, advisory

| Word | What the NWS means by it |
|---|---|
| Watch | Conditions are favourable for the hazard; it may or may not happen. Be prepared |
| Warning | The hazard is happening, imminent or very likely. Take action |
| Advisory | Less serious than a warning, but can still cause significant inconvenience. Be careful |

The word tells you how certain and how serious. The \`severity\` field is a separate scale:
see weather://alert-severity.\n`;

const WIND_DOC = `# Beaufort wind scale (mph)

| Force | Name | mph |
|---|---|---|
| 0 | Calm | under 1 |
| 1 | Light air | 1-3 |
| 2 | Light breeze | 4-7 |
| 3 | Gentle breeze | 8-12 |
| 4 | Moderate breeze | 13-18 |
| 5 | Fresh breeze | 19-24 |
| 6 | Strong breeze | 25-31 |
| 7 | Near gale | 32-38 |
| 8 | Gale | 39-46 |
| 9 | Strong gale | 47-54 |
| 10 | Storm | 55-63 |
| 11 | Violent storm | 64-72 |
| 12 | Hurricane | 73 and over |

\`get_forecast\` returns wind the way the NWS words it, for example "5 to 10 mph".\n`;

const COORDINATES_DOC = `# Coordinates for get_forecast

- Decimal degrees, latitude first: Seattle is 47.6062, -122.3321.
- West is negative. Dropping the minus sign puts a US city in Asia, and the NWS answers 404.
- This lab rounds to four decimals before it calls the NWS, which is about 11 metres.\n`;

type ReferenceDoc = { name: string; uri: string; title: string; description: string; text: string };

/** Listed in this order, two to a page: small on purpose, so that five documents need a cursor. */
const REFERENCE_DOCS: ReferenceDoc[] = [
  {
    name: "alert-severity-scale",
    uri: "weather://alert-severity",
    title: "NWS alert severity scale",
    description: "What Minor / Moderate / Severe / Extreme mean, and what each expects of people.",
    text: SEVERITY_DOC,
  },
  {
    name: "units-conventions",
    uri: "weather://units",
    title: "Units and formatting conventions",
    description: "What units the NWS API returns and what that implies for this server.",
    text: UNITS_DOC,
  },
  {
    name: "alert-types",
    uri: "weather://alert-types",
    title: "Watch, warning, advisory",
    description: "How certain and how serious each of the three alert words is.",
    text: ALERT_TYPES_DOC,
  },
  {
    name: "wind-scale",
    uri: "weather://wind-scale",
    title: "Beaufort wind scale",
    description: "Wind speeds in mph with their Beaufort force and name.",
    text: WIND_DOC,
  },
  {
    name: "coordinates",
    uri: "weather://coordinates",
    title: "Coordinates for get_forecast",
    description: "How to write a location so that the NWS accepts it.",
    text: COORDINATES_DOC,
  },
];
const RESOURCES_PER_PAGE = 2;

/** Build a fresh server instance. The HTTP entry calls this once per request. */
export function createWeatherServer(): McpServer {
  const server = new McpServer(
    { name: "weather-modern", version: "1.0.0" },
    { requestState: { verify: stateCodec.verify } },
  );

  // ------------------------------------------------------------ happy path

  server.registerTool(
    "get_alerts",
    {
      title: "Active weather alerts",
      description: "Get weather alerts for a state",
      inputSchema: z.object({
        state: z.string().length(2).describe("Two-letter state code (e.g. CA, NY)"),
      }),
      // Declaring this means every successful result MUST carry matching structuredContent.
      outputSchema: z.object({
        state: z.string().describe("The state code that was queried"),
        count: z.number().describe("How many alerts are active"),
        alerts: z.array(z.object({
          event: z.string().describe("Alert type, e.g. Frost Advisory"),
          area: z.string().describe("Areas the alert covers"),
          severity: z.string().describe("Minor, Moderate, Severe or Extreme"),
          status: z.string().describe("Actual, Exercise, Test..."),
          headline: z.string().describe("One-line summary from the NWS"),
        })).describe("The active alerts"),
      }),
      // Hints only: a client MUST NOT trust these unless it trusts the server.
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ state }) => toolResult(await alertsTextFor(state.toUpperCase())),
  );

  server.registerTool(
    "get_forecast",
    {
      title: "Weather forecast",
      description: "Get weather forecast for a location (US only)",
      inputSchema: z.object({
        latitude: z.number().min(-90).max(90).describe("Latitude of the location"),
        longitude: z.number().min(-180).max(180).describe("Longitude of the location"),
      }),
      outputSchema: z.object({
        latitude: z.number().describe("Latitude that was queried"),
        longitude: z.number().describe("Longitude that was queried"),
        periods: z.array(z.object({
          name: z.string().describe("Period name, e.g. Tonight"),
          temperature: z.number().nullable().describe("Temperature in temperatureUnit"),
          temperatureUnit: z.string().describe("F or C"),
          windSpeed: z.string().describe("Wind speed as the NWS words it"),
          windDirection: z.string().describe("Compass direction"),
          shortForecast: z.string().describe("Short description, e.g. Mostly Sunny"),
        })).describe("Forecast periods in order"),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ latitude, longitude }) => toolResult(await forecastTextFor(latitude, longitude)),
  );

  // ---------------------------------------------------------------- MRTR

  server.registerTool(
    "confirm_and_fetch_alerts",
    {
      title: "Ask, then fetch alerts (MRTR)",
      description: "Ask the client to confirm a state code, then fetch its alerts (MRTR, one elicitation round)",
      annotations: {"readOnlyHint":true,"openWorldHint":true},
      inputSchema: z.object({
        state: z.string().length(2).describe("Two-letter state code (e.g. CA, NY)"),
      }),
    },
    async ({ state }, ctx) => {
      const stateCode = state.toUpperCase();
      const view = inputResponse(ctx.mcpReq.inputResponses, "confirm");

      // First pass - nothing answered yet: ask.
      if (view.kind === "missing") {
        return inputRequired({
          inputRequests: {
            confirm: inputRequired.elicit({
              message: `Fetch active weather alerts for ${stateCode}?`,
              requestedSchema: {
                type: "object",
                properties: {
                  confirm: { type: "boolean", title: "Confirm", description: `Fetch alerts for ${stateCode}` },
                },
                required: ["confirm"],
              },
            }),
          },
        });
      }

      // Answered - but declined or cancelled rather than accepted.
      if (view.kind === "elicit" && view.action !== "accept") {
        return {
          content: [{ type: "text" as const, text: `Nothing fetched: the user chose "${view.action}".` }],
        };
      }

      // Accepted: validate the untrusted content against our schema, then act.
      const confirmed = acceptedContent(ctx.mcpReq.inputResponses, "confirm", z.object({ confirm: z.boolean() }));
      if (!confirmed) {
        return { content: [{ type: "text" as const, text: "Could not read the confirmation - nothing fetched." }] };
      }
      if (!confirmed.confirm) {
        return { content: [{ type: "text" as const, text: `Not confirmed - no alerts fetched for ${stateCode}.` }] };
      }

      return toolResult(await alertsTextFor(stateCode));
    },
  );

  server.registerTool(
    "two_round_forecast",
    {
      title: "Two-round forecast (MRTR)",
      description: "Ask for coordinates, then units, then return a forecast (MRTR across two rounds via requestState)",
      annotations: {"readOnlyHint":true,"openWorldHint":true},
      inputSchema: z.object({
        location: z.string().describe("Human-readable label, e.g. 'Seattle'"),
      }),
    },
    async ({ location }, ctx) => {
      // Sealed by mint(); verify() runs before the handler re-enters.
      const state = await ctx.mcpReq.requestState<MrtrState>();
      const stage = state?.stage ?? 1;

      if (stage === 1) {
        const coords = acceptedContent<{ latitude: number; longitude: number }>(
          ctx.mcpReq.inputResponses,
          "coords",
        );
        if (!coords) {
          return inputRequired({
            inputRequests: {
              coords: inputRequired.elicit({
                message: `Coordinates for ${location}?`,
                requestedSchema: {
                  type: "object",
                  properties: {
                    latitude: { type: "number", description: "Latitude (-90..90)" },
                    longitude: { type: "number", description: "Longitude (-180..180)" },
                  },
                  required: ["latitude", "longitude"],
                },
              }),
            },
            requestState: await stateCodec.mint({ stage: 1 }),
          });
        }
        return inputRequired({
          inputRequests: {
            units: inputRequired.elicit({
              message: `Which units for ${location}?`,
              requestedSchema: {
                type: "object",
                properties: { units: { type: "string", enum: ["us", "metric"], title: "Units" } },
                required: ["units"],
              },
            }),
          },
          requestState: await stateCodec.mint({
            stage: 2,
            latitude: coords.latitude,
            longitude: coords.longitude,
          }),
        });
      }

      const units = acceptedContent<{ units: string }>(ctx.mcpReq.inputResponses, "units");
      if (!units) {
        return { content: [{ type: "text" as const, text: "No units supplied - stopping. Start the call again." }] };
      }
      if (typeof state?.latitude !== "number" || typeof state?.longitude !== "number") {
        return {
          content: [{ type: "text" as const, text: "Verified state carried no coordinates - start again." }],
          isError: true,
        };
      }
      return toolResult(await forecastTextFor(state.latitude, state.longitude));
    },
  );

  server.registerTool(
    "mrtr_never_completes",
    {
      title: "Never completes (MRTR failure)",
      description: "Always asks for more input and never returns a final result (MRTR failure case)",
      annotations: {"readOnlyHint":true,"openWorldHint":false},
      inputSchema: z.object({}),
    },
    async () =>
      inputRequired({
        inputRequests: {
          again: inputRequired.elicit({
            message: "One more time? (this tool never completes)",
            requestedSchema: {
              type: "object",
              properties: { anything: { type: "string" } },
              required: ["anything"],
            },
          }),
        },
      }),
  );

  // --------------------------------------------------------------- errors

  server.registerTool(
    "always_fails",
    {
      title: "Always fails (execution error)",
      description: "Simulates a failed upstream call: returns isError:true as a RESULT, not a protocol error",
      annotations: {"readOnlyHint":true,"openWorldHint":false},
      inputSchema: z.object({}),
    },
    async () => ({
      content: [{ type: "text" as const, text: "Simulated upstream failure: the NWS API is unreachable." }],
      isError: true,
    }),
  );

  server.registerTool(
    "throws_unexpected",
    {
      title: "Throws (unhandled error)",
      description: "Throws an unhandled Error, to show how the SDK surfaces an unexpected failure",
      annotations: {"readOnlyHint":true,"openWorldHint":false},
      inputSchema: z.object({}),
    },
    async () => {
      throw new Error("Simulated internal bug in the weather lab server");
    },
  );

  // ------------------------------------------------------------ resources
  // Data the *client* fetches: read-only, offline, no tool involved.

  for (const { name, uri, text, ...display } of REFERENCE_DOCS) {
    server.registerResource(name, uri, { ...display, mimeType: "text/markdown" }, async (url) => ({
      contents: [{ uri: url.href, mimeType: "text/markdown", text }],
    }));
  }

  // The SDK's own resources/list sends everything at once and ignores whatever cursor it is given.
  // This replaces it. Reading a resource still goes through the registrations above.
  server.server.setRequestHandler("resources/list", async (request) => {
    const page = paginate(REFERENCE_DOCS, (doc) => doc.uri, RESOURCES_PER_PAGE, request.params?.cursor);
    return {
      resources: page.items.map(({ text: _text, ...listed }) => ({ ...listed, mimeType: "text/markdown" })),
      ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
    };
  });

  // ------------------------------------------------------------- prompts
  // User-invoked templates: they expand into messages, they do not run anything.

  server.registerPrompt(
    "plan_outdoor_activity",
    {
      title: "Plan an outdoor activity",
      description: "Check alerts and the forecast for a place and time, then give a go/no-go.",
      argsSchema: z.object({
        location: z.string().describe("Human-readable location, e.g. 'Seattle, WA'"),
        when: z.string().describe("When, e.g. 'Saturday afternoon'"),
      }),
    },
    ({ location, when }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `I am planning something outdoors in ${location} on ${when}.\n\nCheck the weather properly:\n1. call get_alerts for the relevant state code and report any alert with its severity\n2. call get_forecast for the coordinates and summarise the window\n3. give me a go / no-go with one sentence of reasoning\n\nIf you need coordinates and I have not given them, ask me rather than guessing. Base your severity language on the weather://alert-severity resource.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "explain_alert",
    {
      title: "Explain an alert type",
      description: "Explain a weather alert type and how it differs from a forecast.",
      argsSchema: z.object({
        event: z.string().describe("Alert type, e.g. 'Heat Advisory' or 'Tornado Warning'"),
      }),
    },
    ({ event }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Explain the weather alert type "${event}": what it means, which severity levels typically apply, what the issuing agency expects people to do, and how an alert differs from a forecast.\n\nUse the weather://alert-severity resource for the severity language, and be explicit about anything the resource does not cover.`,
          },
        },
      ],
    }),
  );

  return server;
}