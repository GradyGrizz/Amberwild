# Pioneer Lands online rooms

Two to four people can play from separate devices. One player creates a room, shares its six-character code, and starts the match once a friend has joined. Players can leave the match screen and reconnect from **Multiplayer** on the same device. Lobby codes expire after one day without a change and live matches after seven days without a move.

TestFlight distributes the iOS app. A Cloudflare Worker can run the room API with D1 storing the rooms and matches. GitHub Pages can serve the browser edition. Solo matches work offline with one to three bots.

## Test locally

From the repository root, with Node.js 24 or newer:

```sh
node --test multiplayer/rooms.test.mjs
node multiplayer/serve.mjs
```

Open `http://127.0.0.1:3000` in two separate browser profiles or devices that can reach the server. The local server test verifies turn order, private hands, duplicate requests, and reconnecting after the server restarts. The server uses an SQLite file in this directory by default. Use `PIONEERS_DB=:memory:` for an ephemeral server or select a custom path to keep the data elsewhere.

## Host the room server

### Deploy an online TestFlight build with GitHub Actions

1. Set the `CLOUDFLARE_ACCOUNT_ID` repository variable and the `CLOUDFLARE_API_TOKEN` repository secret. The token needs **Workers Scripts → Edit** and **D1 → Edit** for that account.
2. Open **Actions → TestFlight → Run workflow**, select **main**, and choose **upload_online**. The workflow reuses the account’s `workers.dev` subdomain and room database when they exist. It applies the D1 migrations, deploys the Worker, and verifies live rooms.
3. The same workflow packages the verified host into the iOS app and uploads it using the [existing Apple signing setup](../ios/README.md). Add the new build to your TestFlight group after Apple processes it.

For an already deployed room server, choose **upload_hosted** and enter its hostname in **room_host**. The workflow verifies live rooms and packages the hostname into the TestFlight build after the tests pass.

### Deploy manually from a terminal

1. Open the `multiplayer` directory in a terminal and run `npx wrangler@4 login` to authorize your Cloudflare account.
2. Run `npx wrangler@4 d1 create pioneers-rooms`. Add the returned database ID to `wrangler.toml`.
3. Run `npx wrangler@4 d1 migrations apply pioneers-rooms --remote` and then `npx wrangler@4 deploy`. Check that `/api/v1/health` on the deployed HTTPS URL returns `{"online":true}`.
4. For GitHub Pages, add the server’s HTTPS origin to the `pioneers-room-server` meta tag in `index.html`. For iOS, set `PIONEERS_ROOM_HOST` in `ios/Pioneers/Pioneers.xcconfig` to the server hostname. Set these values before distributing the browser or iOS release. All players in a room must use the same server.
5. For another browser deployment, add its origin to the comma-separated `ALLOWED_ORIGINS` in `wrangler.toml`. The bundled iOS app uses a local file origin, and room actions still require that device’s private seat token.

### Terrain survey

The survey uses the same server as online rooms. Apply the survey migrations before deploying the updated Worker. Clients compare the server ballot with their bundled choices before showing an invitation. Keep existing `terrain-01` choice IDs and assets stable. Append approved choices to the server and client lists together so existing voters can change their selection on the same ballot.

Votes store a random per-install voter ID, a style choice, and an optional suggestion. Changing a vote updates its existing row. Run this query in the room database to see the totals.

```sql
SELECT choice, COUNT(*) AS votes
FROM terrain_survey_votes
WHERE ballot = 'terrain-01'
GROUP BY choice
ORDER BY votes DESC, choice;
```

Each player chooses a display name that is shared with other players in the room. The API does not list rooms or disclose opponents’ hands. Keep room codes within the group you want to invite.

[Cloudflare Workers deployment documentation](https://developers.cloudflare.com/workers/wrangler/commands/#deploy) · [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)
