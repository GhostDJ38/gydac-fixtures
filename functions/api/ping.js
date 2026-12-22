// Health check: lets the automatic check confirm the site's functions are reachable.
export const onRequest = () => new Response("pong", { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
