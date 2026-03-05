# Cloudflare Usage Explorer

Discover R2, D1, and KV usage for Workers deployed to specific zones. Useful for attributing storage costs to product lines when resources are account-scoped but you need zone-level visibility.

## How it works

1. Fetches all Workers routed to your selected zones
2. Extracts R2/D1/KV bindings from each Worker
3. Queries GraphQL analytics for those specific resources
4. Displays usage aggregated by resource with Worker attribution

```
Zones → Worker Routes → Worker Bindings → Resource Analytics
```

## Setup

### 1. Create an API token

Go to [API Tokens](https://dash.cloudflare.com/?to=/:account/api-tokens) and create a token with:

| Scope   | Permission        | Access |
| ------- | ----------------- | ------ |
| Account | Workers Scripts   | Read   |
| Account | Account Analytics | Read   |
| Zone    | Zone              | Read   |
| Zone    | Workers Routes    | Read   |

**Zone Resources:** Include → All zones from an account → _your account_

### 2. Deploy

```bash
npm install
npx wrangler deploy
```

### 3. Use

Open the deployed Worker URL, enter your Account ID and API token, select zones, and run the analysis.

## Development

```bash
npx wrangler dev
```

Open http://localhost:8787

## Project structure

```
src/index.ts      # Worker: serves static assets + /api/proxy endpoint
public/index.html # Single-page app that calls the proxy
```

The `/api/proxy` endpoint forwards requests to the Cloudflare API with:

- Retry logic (3 attempts with exponential backoff)
- Respect for `Retry-After` headers
- Structured JSON logging

## API flow

```javascript
// 1. List zones
GET /zones?account.id={accountId}

// 2. Get worker routes per zone
GET /zones/{zoneId}/workers/routes

// 3. Get bindings per worker
GET /accounts/{accountId}/workers/scripts/{scriptName}/settings

// 4. Query analytics (GraphQL)
POST /graphql
{
  r2OperationsAdaptiveGroups(filter: { bucketName, date_geq, date_leq })
  d1AnalyticsAdaptiveGroups(filter: { databaseId, date_geq, date_leq })
  kvOperationsAdaptiveGroups(filter: { namespaceId, date_geq, date_leq })
}
```

## Limitations

- Storage analytics are account-scoped, not Worker-scoped
- Cannot attribute usage to specific Workers, only identify which Workers _use_ a resource
- Analytics retention: 31 days
- GraphQL analytics may differ from billing amounts
