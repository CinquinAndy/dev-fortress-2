# Athena Places MCP Server

An MCP (Model Context Protocol) server for ChatGPT that enables searching for restaurants, cafés, bars, and activities around any location with interactive map rendering.

## Architecture

```
User → ChatGPT → MCP Server → Yelp Fusion API
                     ↓
                 Widget (iframe)
                     ↓
                 Leaflet.js + OpenStreetMap
```

## Features

- **search_places tool**: Search for restaurants, cafés, bars, and activities worldwide
- **Yelp Integration**: Real-time data from Yelp Fusion API (500 calls/day free)
- **Interactive Map**: Leaflet.js widget with OpenStreetMap tiles
- **Rich Popups**: Place details including images, ratings, reviews, price, phone, and Yelp links
- **Dual Transport**: HTTP mode for ChatGPT, stdio mode for direct MCP connection

## Prerequisites

- Node.js 18+
- Yelp Fusion API Key ([Get one here](https://www.yelp.com/developers/v3/manage_app))
- ngrok (for ChatGPT integration)

## Installation

```bash
# Clone and navigate to the project
cd athena-places-agent

# Install dependencies
npm install

# Copy environment template
cp .env.example .env

# Edit .env and add your Yelp API key
```

## Configuration

Edit `.env` file:

```env
YELP_API_KEY=your_yelp_api_key_here
PORT=8787
```

## Usage

### Start the server

```bash
# HTTP mode (for ChatGPT/web integration)
npm start

# Development mode with auto-reload
npm run dev

# Stdio mode (for direct MCP connection)
node server.js --stdio
```

### Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/` | GET | Map widget |
| `/map-widget.html` | GET | Map widget |
| `/mcp` | POST | MCP JSON-RPC endpoint |
| `/health` | GET | Health check |

## Testing

### Test health endpoint

```bash
curl http://localhost:8787/health
```

### Test MCP tools/list

```bash
curl -X POST http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":1}'
```

### Test search_places tool

```bash
curl -X POST http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "search_places",
      "arguments": {
        "location": "Montreal, Canada",
        "query": "mexican restaurant",
        "radius": 1500
      }
    },
    "id": 2
  }'
```

## ChatGPT Integration

1. Start the server:
   ```bash
   npm start
   ```

2. Start ngrok tunnel:
   ```bash
   ngrok http 8787
   ```

3. Copy the ngrok HTTPS URL (e.g., `https://xxxx.ngrok-free.app`)

4. In ChatGPT:
   - Go to Settings → Connectors
   - Add new MCP connector
   - Use ngrok URL + `/mcp` as the endpoint

5. Test with prompts like:
   - "Find mexican restaurants in Montreal"
   - "Search for coffee shops near Times Square, NYC"
   - "What bars are near the Eiffel Tower?"

## Tool Schema

### search_places

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| location | string | Yes | - | Location to search (e.g., "Montreal, Canada") |
| query | string | Yes | - | Search term (e.g., "restaurant", "coffee") |
| radius | number | No | 1000 | Search radius in meters (max: 40000) |

### Response Format

```json
{
  "center": { "lat": 45.5017, "lng": -73.5673 },
  "locationName": "Montreal, Canada",
  "query": "mexican restaurant",
  "count": 20,
  "places": [
    {
      "id": "yelp_business_id",
      "name": "La Tamalera",
      "category": "Mexican",
      "address": "226 Avenue Fairmount O, Montreal, QC",
      "lat": 45.52114,
      "lng": -73.5966,
      "rating": 4.5,
      "reviewCount": 60,
      "price": "$$",
      "image": "https://s3-media0.fl.yelpcdn.com/...",
      "url": "https://www.yelp.com/biz/...",
      "phone": "+1 438-381-5034",
      "isClosed": false
    }
  ]
}
```

## Project Structure

```
athena-places-agent/
├── server.js              # MCP server (HTTP + stdio transport)
├── public/
│   └── map-widget.html    # Leaflet map widget
├── package.json
├── .env                   # Environment variables (not committed)
├── .env.example           # Environment template
└── README.md
```

## Tech Stack

| Component | Technology |
|-----------|------------|
| Runtime | Node.js 18+ |
| MCP SDK | @modelcontextprotocol/sdk |
| Places API | Yelp Fusion API |
| Validation | Zod |
| Map | Leaflet.js + OpenStreetMap |
| Environment | dotenv |

## API Limits

| Tier | Daily Limit | Rate Limit |
|------|-------------|------------|
| Yelp Free | 500 calls/day | 5 QPS |

## Error Handling

The server handles errors gracefully:

- **Invalid location**: Returns error message with `isError: true`
- **API failures**: Logged and returned to client
- **Missing API key**: Warning at startup, errors on API calls

## License

MIT
