# Cloudflare Access for Pi

Direct laptop access to a BYOK gateway. No exe.dev dependency, runtime discovery or upstream API keys. Tested with Pi 1.10.0.

1. Install cloudflared on PATH and make sure a desktop browser is available.
2. If not already using this repo as your Pi agent directory, run
   `pi install /absolute/path/to/pi-stuff/extensions/cloudflare-access`.
3. Create the local file `~/.pi/agent/cloudflare-access.json` (or use the active agent directory):

       { "origin": "https://gateway.example.org" }

   Replace the example with your trusted Access-protected gateway origin. Do not add a trailing slash, path or credentials. Without this file the extension registers nothing.
4. Restart Pi or run /reload. Use /login → Cloudflare Access (iac), finish browser sign-in, then /model → iac-cloudflare.

Pi stores the session in auth.json. Protect it and cloudflared's own cache. Use /login again after expiry or changing origins. /logout removes Pi's credential, not the browser session.

Edit routes in index.ts to change the static chat models and gateway paths. Gemini chat uses the chat BYOK alias; native routes use default. Listing does not guarantee billing or access. Token limits are conservative local settings, and zero cost metadata means unpriced rather than free.

Run npm test with Node 22.13+.
