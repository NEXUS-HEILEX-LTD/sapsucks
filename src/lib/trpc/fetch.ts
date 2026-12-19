const PROXY_ANSWERS: Record<number, string> = {
  413: 'This is too large to send at once.',
  429: 'Too many requests from your network. Please wait a minute and try again.',
};

/**
 * Requests to the API, which always answers with JSON. The proxy in front of it answers in plain text
 * when it refuses a request or cannot reach the app. Say what that means; parsing it would only show
 * the user a syntax error.
 */
export async function fetchFromApi(url: RequestInfo | URL | string, options?: RequestInit): Promise<Response> {
  const response = await fetch(url, { ...options, credentials: 'same-origin' });
  if (response.ok || response.headers.get('content-type')?.includes('json')) return response;
  throw new Error(
    PROXY_ANSWERS[response.status] ?? 'SAPSucks cannot be reached right now. Please try again in a minute.'
  );
}
