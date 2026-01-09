# Tuidal Backend Socket API

The backend exposes a simple line-based protocol over a Unix domain socket so the TUI can authenticate, search, and control playback.

## Socket

- Path: `/tmp/tuidal_socket`
- Transport: Unix domain socket
- Protocol: one command per line (UTF-8)
- Responses: JSON lines (one JSON object per line)

Use `socat` to connect:

```bash
socat - UNIX-CONNECT:/tmp/tuidal_socket
```

## Response Formats

Standard command response:

```json
{"type":"response","command":"search","status":"ok","data":{...}}
```

Auth response:

```json
{ "type": "auth", "status": "login", "loginUrl": "...", "redirectUri": "..." }
```

Event stream (only when subscribed):

```json
{
	"type": "event",
	"event": "playback-state-change",
	"data": { "state": "PLAYING" }
}
```

## Commands

### auth

Starts or checks user auth.

- If credentials exist, returns `status: "success"`.
- Otherwise returns `status: "login"` with a `loginUrl`.
- After the login completes, another `success` response is sent on the same socket.

### ping

```
ping
```

Returns `{ ts: <unix-ms> }`.

### events on|off

```
events on
events off
```

Subscribes/unsubscribes the socket to backend events.

### status

```
status
```

Returns current `playbackState`, `nowPlaying` (if available), plus `queue` and `queueSynced`.

### state

```
state
```

Returns current `playbackState` only.

### now_playing

```
now_playing
```

Returns the most recent `mediaProduct` and `playbackContext`.

### search <query>

```
search seal point
```

Returns top hits for the query by default. When a type filter is used, the response includes `type` and `hits` for that category only.

Optional: filter the search by type using `--type` (or `-t`):

```
search --type tracks seal point
search -t artists seal point
```

Allowed types: `topHits`, `tracks`, `albums`, `artists`, `playlists`, `videos` (aliases: `songs` -> `tracks`).

### track <id> [countryCode]

```
track 75413016 NO
```

Returns track details from the Tidal API.

### album <id> [countryCode]

```
album 251380836 US
```

Returns album details from the Tidal API.

### album_items <id> [countryCode] [cursor]

```
album_items 251380836 US
```

Returns album items (tracks). Provide a `cursor` to page.

### artist <id> [countryCode]

```
artist 1566 US
```

Returns artist details from the Tidal API.

### artist_tracks <id> [countryCode] [collapseBy] [cursor]

```
artist_tracks 1566 US NONE
artist_tracks 1566 US FINGERPRINT
```

Returns artist tracks. `collapseBy` defaults to `NONE`. Provide a `cursor` to page.

### playlist <id> [countryCode]

```
playlist 550e8400-e29b-41d4-a716-446655440000 US
```

Returns playlist details from the Tidal API.

### playlist_items <id> [countryCode] [cursor]

```
playlist_items 550e8400-e29b-41d4-a716-446655440000 US
```

Returns playlist items (tracks). Provide a `cursor` to page.

### playlist_play <json>

Loads a playlist into the backend queue and optionally starts playback.

```bash
playlist_play {"playlistId":"550e8400-e29b-41d4-a716-446655440000","startIndex":0,"shuffle":false,"autoPlay":true,"countryCode":"US"}
```

Payload fields:

- `playlistId` (required)
- `startIndex` (optional, default `0`)
- `shuffle` (optional, default `false`)
- `autoPlay` (optional, default `true`)
- `countryCode` (optional, default from env)

Response includes `queue`, `total` items fetched, and `skipped` items not supported by the current backend.

### user_me

```
user_me
```

Returns the current logged-in user profile.

### api <json>

Generic API call for advanced usage. JSON payload must be on the same line.

```bash
api {"path":"/albums/251380836","query":{"countryCode":"US"}}
api {"method":"GET","base":"v1","path":"/tracks/75413016/playbackinfopostpaywall","query":{"audioquality":"HIGH","playbackmode":"STREAM","assetpresentation":"FULL","countryCode":"US"}}
```

Payload fields:

- `path` (required, relative to the API base)
- `base` (optional: `openapi` or `v1`, default `openapi`)
- `method` (optional, default `GET`)
- `query` (optional object of query params)
- `body` (optional JSON body)
- `headers` (optional header overrides)

Response data includes `{ status, ok, data, headers }`.

### queue

```
queue
```

Returns the current queue snapshot:

- `items`: media products in playback order
- `position`: index of the current item in `items` (or `-1`)
- `current`: current media product or `null`
- `next`: next media product or `null`
- `shuffle`: boolean

### queue_set <json>

Replaces the queue and (optionally) starts playback from the chosen index.

```bash
queue_set {"items":[{"productId":"75413016","productType":"track","sourceId":"playlist","sourceType":"PLAYLIST"}],"startIndex":0,"shuffle":false,"autoPlay":true}
```

Fields:

- `items` (required): array of media product payloads
- `startIndex` (optional, default `0`)
- `shuffle` (optional, boolean)
- `autoPlay` (optional, boolean)

### queue_add <json>

Appends items to the existing queue.

```bash
queue_add [{"productId":"75413017","productType":"track","sourceId":"playlist","sourceType":"PLAYLIST"}]
```

### queue_clear

```
queue_clear
```

Clears the queue and unsets any queued next item.

### load <json>

Loads a media product. JSON payload must be on the same line.

```bash
load {"productId":"75413016","productType":"track","sourceId":"search","sourceType":"SEARCH","assetPosition":0}
```

Payload fields:

- `productId` (required)
- `productType` (`track` or `video`, default `track`)
- `sourceId` (default `tui`)
- `sourceType` (default `TUI`)
- `referenceId` (optional)
- `extras` (optional object)
- `assetPosition` (optional, seconds)
- `prefetch` (optional, boolean)

Note: calling `load` clears any active queue.

### set_next <json>

Preloads the next media product.

```bash
set_next {"productId":"75413017","productType":"track","sourceId":"queue","sourceType":"QUEUE"}
```

To clear the next item:

```bash
set_next null
```

Note: calling `set_next` clears any active queue.

### seek <seconds>

```
seek 42
```

### next | previous

```
next
previous
```

Skips within the active queue. If no queue is active, `next` uses the most recent `set_next` (if any) and `previous` restarts the current track.

### shuffle on|off|toggle

```
shuffle on
shuffle off
shuffle toggle
```

Toggles shuffle for the active queue.

### play | pause | stop | playpause

```
play
pause
stop
playpause
```

## Walkthrough: Play a Song

1. Connect:

```bash
socat - UNIX-CONNECT:/tmp/tuidal_socket
```

2. Authenticate:

```
auth
```

The backend responds with a `loginUrl` if needed. Open it, complete login, then wait for:

```json
{ "type": "auth", "status": "success" }
```

3. Search for a track ID (optional if you already have one):

```
search fleetwood dreams
```

4. Load and play:

```bash
load {"productId":"<TRACK_ID>","productType":"track","sourceId":"search","sourceType":"SEARCH"}
play
```

Optional: subscribe to events for playback state changes:

```
events on
```

Optional: use a queue instead of a single load:

```bash
queue_set {"items":[{"productId":"<TRACK_ID>","productType":"track","sourceId":"queue","sourceType":"QUEUE"}],"autoPlay":true}
```

## Events

When `events on` is enabled, the backend pushes:

- `playback-state-change` `{ state }`
- `media-product-transition` `{ mediaProduct, playbackContext }`
- `ended`
- `error`
- `queue-update` `{ items, position, current, next, shuffle }`

## Auth Setup

This backend uses the OAuth authorization code flow. Configure a loopback redirect URI and register it in your TIDAL developer app:

```
TUIDAL_REDIRECT_URI=http://127.0.0.1:47832/callback
```

The backend will listen on that port and finalize login automatically.

You also need to provide client credentials (either `CLIENT_ID`/`CLIENT_SECRET` or `TIDAL_CLIENT_ID`/`TIDAL_CLIENT_SECRET`).

Optional auth-related env vars:

- `TIDAL_SCOPE` (space or comma separated, e.g. `user.read search.read playback entitlements.read playlists.read`)
- `TIDAL_CREDENTIALS_KEY` (override SDK storage key)
- `TIDAL_CLIENT_UNIQUE_KEY` (stable device fingerprint)
- `TUIDAL_COUNTRY_CODE` (alias: `TIDAL_COUNTRY_OVERRIDE`)
- `TUIDAL_STORAGE_PATH` (override local auth storage path)

If you change scopes or the client unique key, delete the stored credentials (via `TUIDAL_STORAGE_PATH`) or bump `TIDAL_CREDENTIALS_KEY` to force a re-login.

## Playback Backend

By default the backend uses mpv for playback. To use the TIDAL Player SDK in headless Chromium instead:

```
TUIDAL_PLAYER=browser
```

Notes:

- mpv must be installed on the host system.
- Set `TUIDAL_MPV_PATH` if mpv is not on your `PATH`.
- The mpv backend currently supports `track` playback only (playlist videos are skipped).
- You can enable verbose event logging with `TUIDAL_LOG_EVENTS=true`.
