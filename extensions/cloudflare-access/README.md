# Cloudflare Access for Pi

Direct laptop access to a BYOK gateway. No exe.dev dependency, startup discovery or upstream API keys. Tested with Pi 1.10.0.

1. Install cloudflared on PATH and make sure a desktop browser is available.
2. If not already using this repo as your Pi agent directory, run
   `pi install /absolute/path/to/pi-stuff/extensions/cloudflare-access`.
3. Create the local file `~/.pi/agent/cloudflare-access.json` (or use the active agent directory):

       { "origin": "https://gateway.example.org" }

   Replace the example with your trusted Access-protected gateway origin. Do not add a trailing slash, path or credentials. Without this file the extension registers nothing.
4. Restart Pi or run /reload. Use /login → Cloudflare Access (iac), finish browser sign-in, then /model → iac-cloudflare.

Pi stores the session in auth.json. Protect it and cloudflared's own cache. Use /login again after expiry or changing origins. /logout removes Pi's credential, not the browser session.

## /cloudflare-models

Type to search by provider or model, Ctrl+U to clear, arrows to move and Space to toggle.
Ctrl+S saves at least one checked model to cloudflare-access-models.json in the active Pi agent directory and reloads Pi. Esc discards changes. Only this provider is filtered; Pi's scoped models are independent.

Ctrl+R optionally queries the five gateway lists using your Access session. Newly found models start unchecked. Failed lists do not remove saved choices. Only selected additions persist; refresh to rediscover others. The seven bundled models always remain available in the checklist. Delete the selection file and /reload to reset.

Gemini chat uses the chat BYOK alias; native routes use default. A listing does not guarantee chat support, billing or access. Token limits are conservative local settings, and zero cost metadata means unpriced rather than free.

For Gemini 4 Neon and its dated snapshots, `/thinking` offers `low`, `medium`, `high`, and `xhigh`. Pi sends the selected level as `reasoning_effort` to `/compat/chat/completions`.

Run npm test with Node 22.13+.
