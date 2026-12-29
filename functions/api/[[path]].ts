// The browser and agent always talk to Pages. Keep the original URL for
// OAuth callbacks and forward Set-Cookie headers without folding them.
export const onRequest: PagesFunction<{ API?: Fetcher }> = ({ env, request }) =>
  env.API?.fetch(request) ?? Response.json({ error: "API binding is missing." }, {
    status: 503, headers: { "Cache-Control": "no-store" }
  });
