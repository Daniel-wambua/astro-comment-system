# Durable rate limits (Cloudflare WAF)

The worker has small in-isolate throttles, but those reset when Cloudflare
recycles an isolate. These edge rules are the durable layer. Apply them in
**Security -> WAF -> Rate limiting rules** (or through the Rulesets API).
Replace `comments.example.com` with your hostname, or drop the host condition
if the zone serves only this site.

| # | What | Expression | Limit | Action |
|---|---|---|---|---|
| 1 | Public reads | `http.request.uri.path eq "/api/comments" and http.request.method eq "GET"` | 300 per 60 s per IP | Block, 60 s |
| 2 | Public writes | `http.request.uri.path eq "/api/comments" and http.request.method eq "POST"` | 30 per 600 s per IP | Block, 600 s |
| 3 | Admin API and login attempts | `starts_with(http.request.uri.path, "/api/admin/")` | 20 per 600 s per IP | Block, 3600 s |
| 4 | Mail confirm and unsubscribe pages | `http.request.uri.path in {"/api/comments/confirm" "/api/comments/unsubscribe"}` | 60 per 60 s per IP | Block, 60 s |

Rule 2 is deliberately looser than the application limit (3 comments per 10
minutes). It exists to stop a script, not to replace the per-post logic.

API example (Rulesets API, `http_ratelimit` phase):

```json
{
  "rules": [
    {
      "action": "block",
      "description": "Comments read throttle",
      "expression": "(http.request.uri.path eq \"/api/comments\" and http.request.method eq \"GET\")",
      "ratelimit": {
        "characteristics": ["ip.src"],
        "period": 60,
        "requests_per_period": 300,
        "mitigation_timeout": 60
      }
    }
  ]
}
```

Check the rule schema in the dashboard before scripting it; Cloudflare has
changed the rate-limit payload shape between API versions.

After deploying, verify with a burst from one IP and watch **Security Events**.
Legitimate readers open a post once and load comments once, so the read rule
should never be visible to them.
