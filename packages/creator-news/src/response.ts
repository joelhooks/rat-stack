const headers = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; style-src 'self'; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow, noarchive",
};

export const respond = (
  request: Request,
  status: number,
  body: string | Uint8Array<ArrayBuffer>,
  type = "text/plain",
  extra?: Record<string, string>
): Response =>
  new Response(request.method === "HEAD" ? null : body, {
    headers: {
      ...headers,
      "content-type": type === "image/png" ? type : `${type}; charset=utf-8`,
      ...extra,
    },
    status,
  });
