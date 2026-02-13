/**
 * Athena Places MCP Server
 *
 * An MCP server that provides place search functionality using the Yelp Fusion API.
 * Supports both HTTP transport (for ChatGPT integration) and stdio transport (for direct MCP).
 *
 * @module athena-places-agent
 */

// Load environment variables from .env file
import "dotenv/config";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Logger utility that writes to stderr to avoid interfering with MCP stdio transport.
 * All logs are prefixed with a tag for easy filtering.
 */
const log = {
  info: (tag, ...args) => console.error(`[${tag}]`, ...args),
  error: (tag, ...args) => console.error(`[${tag}] ERROR:`, ...args),
};

// Configuration constants
const YELP_API_KEY = process.env.YELP_API_KEY;
const PORT = process.env.PORT || 8787;
const YELP_BASE_URL = "https://api.yelp.com/v3";
const YELP_MAX_RADIUS = 40000; // Yelp API maximum radius in meters
const MCP_PROTOCOL_VERSION = "2025-11-25"; // ChatGPT MCP protocol version

// Validation schemas
const SearchPlacesSchema = z.object({
  location: z.string().describe("Location to search around (e.g., 'Montreal, Canada' or 'Times Square, NYC')"),
  query: z.string().describe("What to search for (e.g., 'restaurant', 'coffee', 'mexican food')"),
  radius: z.number().optional().default(1000).describe("Search radius in meters (default: 1000)"),
});

/**
 * Search for businesses using the Yelp Fusion API.
 *
 * @param {string} location - Location string (e.g., "Montreal, Canada")
 * @param {string} query - Search term (e.g., "mexican restaurant")
 * @param {number} radius - Search radius in meters (capped at YELP_MAX_RADIUS)
 * @returns {Promise<{businesses: Array, region: Object|null}>} Search results
 * @throws {Error} If the Yelp API request fails
 */
async function searchYelpBusinesses(location, query, radius) {
  log.info("SEARCH", `Query: "${query}" in "${location}", radius: ${radius}m`);

  const url = new URL(`${YELP_BASE_URL}/businesses/search`);
  url.searchParams.set("location", location);
  url.searchParams.set("term", query);
  url.searchParams.set("radius", Math.min(radius, YELP_MAX_RADIUS).toString());
  url.searchParams.set("limit", "20");
  url.searchParams.set("sort_by", "best_match");

  const response = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${YELP_API_KEY}`,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    log.error("SEARCH", `Failed: ${response.status} ${response.statusText} - ${errorText}`);
    throw new Error(`Yelp search failed: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  const businesses = data.businesses || [];
  const region = data.region?.center || null;

  log.info("SEARCH", `Found ${businesses.length} businesses`);
  return { businesses, region };
}

/**
 * Format Yelp API response into a standardized structure for the frontend widget.
 *
 * @param {Array} businesses - Raw business data from Yelp API
 * @param {Object|null} region - Region center coordinates from Yelp
 * @param {string} locationName - Original location search string
 * @param {string} query - Original search query
 * @returns {Object} Formatted response with center, places array, and count
 */
function formatYelpResponse(businesses, region, locationName, query) {
  const formattedPlaces = businesses.map((biz) => ({
    id: biz.id,
    name: biz.name,
    category: biz.categories?.[0]?.title || "Unknown",
    address: biz.location?.display_address?.join(", ") || "No address",
    lat: biz.coordinates?.latitude,
    lng: biz.coordinates?.longitude,
    rating: biz.rating || null,
    reviewCount: biz.review_count || 0,
    price: biz.price || null,
    image: biz.image_url || null,
    url: biz.url || null,
    phone: biz.display_phone || null,
    isClosed: biz.is_closed || false,
  }));

  // Get center from region or first business
  const center = region
    ? { lat: region.latitude, lng: region.longitude }
    : formattedPlaces[0]
      ? { lat: formattedPlaces[0].lat, lng: formattedPlaces[0].lng }
      : { lat: 0, lng: 0 };

  return {
    center,
    locationName,
    query,
    places: formattedPlaces,
    count: formattedPlaces.length,
  };
}

// Tool definitions with ChatGPT-required fields and annotations
const TOOLS = [
  {
    name: "search_places",
    title: "Search Places", // Required by ChatGPT
    description:
      "Search for restaurants, cafés, bars, and activities around a given location. Returns a list of places with their details and coordinates for map display.",
    inputSchema: {
      type: "object",
      properties: {
        location: {
          type: "string",
          description: "Location to search around (e.g., 'Montreal, Canada' or 'Times Square, NYC')",
        },
        query: {
          type: "string",
          description: "What to search for (e.g., 'restaurant', 'coffee', 'mexican food', 'bars')",
        },
        radius: {
          type: "number",
          description: "Search radius in meters (default: 1000, max: 40000)",
          default: 1000,
        },
      },
      required: ["location", "query"],
      additionalProperties: false,
    },
    // ChatGPT required tool annotations
    annotations: {
      readOnlyHint: true,      // Only retrieves data, doesn't modify anything
      destructiveHint: false,  // No destructive actions
      openWorldHint: false,    // Only queries Yelp API, bounded target
    },
    // UI resource reference for ChatGPT widget rendering
    _meta: {
      ui: {
        resourceUri: "ui://athena-places/map-widget",
      },
    },
  },
];

// Resource definitions for MCP Apps UI
const RESOURCES = [
  {
    uri: "ui://athena-places/map-widget",
    name: "Places Map Widget",
    description: "Interactive map displaying search results with place details",
    mimeType: "text/html;profile=mcp-app",
  },
];

/**
 * Handle resources/list MCP request.
 * Returns the list of available UI resources.
 *
 * @returns {Promise<{resources: Array}>} List of available resources
 */
async function handleListResources() {
  log.info("MCP", "Received: resources/list");
  return { resources: RESOURCES };
}

/**
 * Handle resources/read MCP request.
 * Returns the content of a specific resource.
 *
 * @param {string} uri - Resource URI to read
 * @returns {Promise<Object>} Resource content
 */
async function handleReadResource(uri) {
  log.info("MCP", `Received: resources/read - ${uri}`);

  if (uri === "ui://athena-places/map-widget") {
    const widgetPath = path.join(__dirname, "public", "map-widget.html");
    try {
      const content = fs.readFileSync(widgetPath, "utf-8");
      return {
        contents: [
          {
            uri: uri,
            mimeType: "text/html;profile=mcp-app",
            text: content,
          },
        ],
      };
    } catch (error) {
      log.error("MCP", `Failed to read widget: ${error.message}`);
      throw new Error(`Resource not found: ${uri}`);
    }
  }

  throw new Error(`Unknown resource: ${uri}`);
}

/**
 * Handle the initialize MCP request.
 * This is the first request in the MCP lifecycle and establishes capabilities.
 *
 * @param {Object} params - Initialize parameters from client
 * @returns {Promise<Object>} Initialize response with server capabilities
 */
async function handleInitialize(params) {
  log.info("MCP", `Initialize request from: ${params?.clientInfo?.name || "unknown"}`);
  log.info("MCP", `Client protocol version: ${params?.protocolVersion || "unknown"}`);

  return {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {
      tools: {
        listChanged: false,
      },
      resources: {
        subscribe: false,
        listChanged: false,
      },
    },
    serverInfo: {
      name: "athena-places-agent",
      version: "1.0.0",
    },
    instructions: "Search for restaurants, cafés, bars, and activities using the search_places tool. Provide a location and query to find places.",
  };
}

/**
 * Handle the tools/list MCP request.
 * Returns the list of available tools with their schemas.
 *
 * @returns {Promise<{tools: Array}>} List of available tools
 */
async function handleListTools() {
  log.info("MCP", "Received: tools/list");
  return { tools: TOOLS };
}

/**
 * Handle the tools/call MCP request.
 * Executes the requested tool with provided arguments.
 *
 * @param {string} name - Tool name to execute
 * @param {Object} args - Tool arguments
 * @returns {Promise<Object>} Tool execution result with content array
 */
async function handleCallTool(name, args) {
  log.info("MCP", `Received: tools/call - ${name}`);
  log.info("MCP", `Arguments: ${JSON.stringify(args)}`);

  if (name === "search_places") {
    try {
      const validated = SearchPlacesSchema.parse(args);
      const { location, query, radius } = validated;

      // Search Yelp businesses (Yelp handles geocoding internally)
      const { businesses, region } = await searchYelpBusinesses(location, query, radius);

      // Format the response
      const result = formatYelpResponse(businesses, region, location, query);

      // Return structured content for the widget
      log.info("RESPONSE", `Returning ${result.count} places for "${query}" in ${location}`);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
        // MCP Apps structured content with resource URI
        structuredContent: result,
        _meta: {
          ui: {
            resourceUri: "ui://athena-places/map-widget",
          },
        },
      };
    } catch (error) {
      log.error("MCP", `Error: ${error.message}`);
      return {
        content: [
          {
            type: "text",
            text: `Error searching places: ${error.message}`,
          },
        ],
        isError: true,
      };
    }
  }

  return {
    content: [
      {
        type: "text",
        text: `Unknown tool: ${name}`,
      },
    ],
    isError: true,
  };
}

// Create MCP Server
const server = new Server(
  {
    name: "athena-places-agent",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Register MCP handlers
server.setRequestHandler(ListToolsRequestSchema, handleListTools);

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  return handleCallTool(name, args);
});

/**
 * Create an HTTP server that serves the map widget and handles MCP requests.
 * Supports CORS for cross-origin requests from ChatGPT.
 *
 * @returns {http.Server} Configured HTTP server instance
 */
function createHttpServer() {
  const httpServer = http.createServer(async (req, res) => {
    // CORS headers
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

    if (req.method === "OPTIONS") {
      res.writeHead(200);
      res.end();
      return;
    }

    const url = new URL(req.url, `http://localhost:${PORT}`);

    // Serve the map widget
    if (url.pathname === "/map-widget.html" || url.pathname === "/") {
      const widgetPath = path.join(__dirname, "public", "map-widget.html");
      try {
        const content = fs.readFileSync(widgetPath, "utf-8");
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(content);
      } catch (error) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Widget not found");
      }
      return;
    }

    // MCP endpoint for HTTP transport (Streamable HTTP)
    if (url.pathname === "/mcp" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });

      req.on("end", async () => {
        try {
          const jsonRpcRequest = JSON.parse(body);
          log.info("HTTP-MCP", `Received: ${jsonRpcRequest.method || "(response)"} | id: ${jsonRpcRequest.id ?? "none"}`);
          log.info("HTTP-MCP", `Full request: ${body.substring(0, 500)}`);

          // Handle notifications (no id field means it's a notification)
          if (jsonRpcRequest.id === undefined && jsonRpcRequest.method) {
            if (jsonRpcRequest.method === "notifications/initialized") {
              log.info("HTTP-MCP", "Client initialized notification received");
              res.writeHead(202);
              res.end();
              return;
            }
            // Handle other notifications
            log.info("HTTP-MCP", `Notification: ${jsonRpcRequest.method}`);
            res.writeHead(202);
            res.end();
            return;
          }

          let response;

          if (jsonRpcRequest.method === "initialize") {
            const result = await handleInitialize(jsonRpcRequest.params);
            response = {
              jsonrpc: "2.0",
              id: jsonRpcRequest.id,
              result,
            };
          } else if (jsonRpcRequest.method === "tools/list") {
            const result = await handleListTools();
            response = {
              jsonrpc: "2.0",
              id: jsonRpcRequest.id,
              result,
            };
          } else if (jsonRpcRequest.method === "tools/call") {
            const { name, arguments: args } = jsonRpcRequest.params;
            const result = await handleCallTool(name, args);
            response = {
              jsonrpc: "2.0",
              id: jsonRpcRequest.id,
              result,
            };
          } else if (jsonRpcRequest.method === "resources/list") {
            const result = await handleListResources();
            response = {
              jsonrpc: "2.0",
              id: jsonRpcRequest.id,
              result,
            };
          } else if (jsonRpcRequest.method === "resources/read") {
            try {
              const result = await handleReadResource(jsonRpcRequest.params.uri);
              response = {
                jsonrpc: "2.0",
                id: jsonRpcRequest.id,
                result,
              };
            } catch (error) {
              response = {
                jsonrpc: "2.0",
                id: jsonRpcRequest.id,
                error: {
                  code: -32602,
                  message: error.message,
                },
              };
            }
          } else if (jsonRpcRequest.method === "ping") {
            // Ping method for health checks
            response = {
              jsonrpc: "2.0",
              id: jsonRpcRequest.id,
              result: {},
            };
          } else {
            response = {
              jsonrpc: "2.0",
              id: jsonRpcRequest.id,
              error: {
                code: -32601,
                message: "Method not found",
                data: { method: jsonRpcRequest.method },
              },
            };
          }

          const responseStr = JSON.stringify(response);
          log.info("HTTP-MCP", `Response: ${responseStr.substring(0, 500)}`);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(responseStr);
          log.info("HTTP-MCP", `Response sent for: ${jsonRpcRequest.method}`);
        } catch (error) {
          log.error("HTTP-MCP", `Error: ${error.message}`);
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: {
                code: -32700,
                message: "Parse error",
                data: error.message,
              },
            })
          );
        }
      });
      return;
    }

    // MCP endpoint GET for SSE (optional, return 405 if not supported)
    if (url.pathname === "/mcp" && req.method === "GET") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method not allowed. Use POST for MCP requests." }));
      return;
    }

    // Health check
    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", server: "athena-places-agent" }));
      return;
    }

    // 404 for other routes
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  });

  return httpServer;
}

// Main entry point
async function main() {
  log.info("SERVER", "Starting Athena Places MCP Server...");

  // Check for API key
  if (!YELP_API_KEY) {
    log.error("SERVER", "YELP_API_KEY not set. API calls will fail.");
    log.error("SERVER", "Set it in your environment or .env file.");
  } else {
    log.info("SERVER", `Yelp API key loaded (${YELP_API_KEY.substring(0, 15)}...)`);
  }

  // Determine transport mode
  const useStdio = process.argv.includes("--stdio");

  if (useStdio) {
    // stdio transport for direct MCP connection
    const transport = new StdioServerTransport();
    await server.connect(transport);
    log.info("SERVER", "Running on stdio transport");
  } else {
    // HTTP transport for ChatGPT/web integration
    const httpServer = createHttpServer();
    httpServer.listen(PORT, () => {
      log.info("SERVER", `HTTP server running on http://localhost:${PORT}`);
      log.info("SERVER", `Widget: http://localhost:${PORT}/map-widget.html`);
      log.info("SERVER", `MCP endpoint: http://localhost:${PORT}/mcp`);
      log.info("SERVER", `Health check: http://localhost:${PORT}/health`);
    });
  }
}

main().catch(console.error);
