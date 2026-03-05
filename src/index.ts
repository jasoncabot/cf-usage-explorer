/**
 * Cloudflare Usage Explorer
 *
 * Serves the static HTML UI and provides an API proxy endpoint
 * to forward requests to the Cloudflare API (avoiding CORS issues).
 */

const MAX_RETRIES = 3;
const BASE_DELAY_MS = 1000;

// Status codes that should trigger a retry
const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);

		// Handle the API proxy endpoint
		if (url.pathname === '/api/proxy') {
			return handleProxy(request);
		}

		// For all other routes, serve static assets
		return env.ASSETS.fetch(request);
	},
} satisfies ExportedHandler<Env>;

async function handleProxy(request: Request): Promise<Response> {
	// Handle CORS preflight
	if (request.method === 'OPTIONS') {
		return new Response(null, {
			headers: corsHeaders(request),
		});
	}

	// Only allow POST requests
	if (request.method !== 'POST') {
		return new Response('Method not allowed', { status: 405 });
	}

	try {
		const body = (await request.json()) as {
			url?: string;
			method?: string;
			body?: unknown;
			token?: string;
		};
		const { url, method = 'GET', body: requestBody, token } = body;

		if (!url || !token) {
			console.error(JSON.stringify({ message: 'proxy request missing required fields', hasUrl: !!url, hasToken: !!token }));
			return new Response(JSON.stringify({ error: 'Missing url or token' }), {
				status: 400,
				headers: { ...corsHeaders(request), 'Content-Type': 'application/json' },
			});
		}

		// Only allow requests to Cloudflare API
		if (!url.startsWith('https://api.cloudflare.com/')) {
			console.warn(JSON.stringify({ message: 'proxy request to non-cloudflare URL blocked', url }));
			return new Response(JSON.stringify({ error: 'Only Cloudflare API URLs allowed' }), {
				status: 400,
				headers: { ...corsHeaders(request), 'Content-Type': 'application/json' },
			});
		}

		// Forward the request to Cloudflare API with retries
		const apiResponse = await fetchWithRetry(url, {
			method: method,
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
			},
			body: requestBody ? JSON.stringify(requestBody) : undefined,
		});

		// Stream the response body through without buffering
		// This is more memory-efficient for large responses
		return new Response(apiResponse.body, {
			status: apiResponse.status,
			headers: {
				...corsHeaders(request),
				'Content-Type': 'application/json',
			},
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Unknown error';
		console.error(JSON.stringify({ message: 'proxy request failed', error: message }));
		return new Response(JSON.stringify({ error: message }), {
			status: 500,
			headers: { ...corsHeaders(request), 'Content-Type': 'application/json' },
		});
	}
}

/**
 * Fetch with exponential backoff retry logic.
 * Respects Retry-After headers from the API.
 *
 * @see https://developers.cloudflare.com/fundamentals/api/how-to/make-api-calls/#rate-limits
 */
async function fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
	let lastResponse: Response | null = null;
	let lastError: Error | null = null;

	for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
		try {
			const response = await fetch(url, init);
			lastResponse = response;

			// If successful or not a retryable error, return immediately
			if (response.ok || !RETRYABLE_STATUS_CODES.has(response.status)) {
				return response;
			}

			// Don't retry after the last attempt
			if (attempt === MAX_RETRIES) {
				console.warn(JSON.stringify({ message: 'max retries reached', url, status: response.status, attempts: attempt + 1 }));
				return response;
			}

			// Calculate delay with exponential backoff
			const delay = getRetryDelay(response, attempt);
			console.log(
				JSON.stringify({
					message: 'retrying request',
					url,
					attempt: attempt + 1,
					maxRetries: MAX_RETRIES,
					delayMs: delay,
					status: response.status,
				})
			);

			// Consume the response body before retrying to avoid connection issues
			await response.text();
			await sleep(delay);
		} catch (err) {
			lastError = err instanceof Error ? err : new Error(String(err));

			// Don't retry after the last attempt
			if (attempt === MAX_RETRIES) {
				console.error(JSON.stringify({ message: 'max retries reached with error', url, error: lastError.message, attempts: attempt + 1 }));
				throw lastError;
			}

			// For network errors, use exponential backoff
			const delay = BASE_DELAY_MS * Math.pow(2, attempt);
			console.log(
				JSON.stringify({
					message: 'retrying after network error',
					url,
					attempt: attempt + 1,
					maxRetries: MAX_RETRIES,
					delayMs: delay,
					error: lastError.message,
				})
			);

			await sleep(delay);
		}
	}

	// This should not be reached, but just in case
	if (lastResponse) {
		return lastResponse;
	}
	throw lastError || new Error('Failed to fetch after retries');
}

/**
 * Calculate retry delay, respecting Retry-After header if present.
 * Falls back to exponential backoff.
 */
function getRetryDelay(response: Response, attempt: number): number {
	const retryAfter = response.headers.get('Retry-After');

	if (retryAfter) {
		// Retry-After can be a number of seconds or an HTTP date
		const seconds = parseInt(retryAfter, 10);
		if (!isNaN(seconds)) {
			return seconds * 1000;
		}

		// Try parsing as HTTP date
		const date = Date.parse(retryAfter);
		if (!isNaN(date)) {
			const delayMs = date - Date.now();
			return Math.max(delayMs, 0);
		}
	}

	// Exponential backoff with jitter
	const baseDelay = BASE_DELAY_MS * Math.pow(2, attempt);
	const jitter = Math.random() * 0.3 * baseDelay; // Up to 30% jitter
	return Math.floor(baseDelay + jitter);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function corsHeaders(request: Request): Record<string, string> {
	const origin = request.headers.get('Origin') || '*';
	return {
		'Access-Control-Allow-Origin': origin,
		'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
		'Access-Control-Allow-Headers': 'Content-Type, Authorization',
		'Access-Control-Max-Age': '86400',
	};
}
