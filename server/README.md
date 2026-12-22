# Cinderwake multiplayer playtest

Run this folder as one Node.js 24 service. The GitHub Pages client on main is released separately. The service keeps parties and training encounters in memory. A restart, redeploy or idle shutdown clears them. There are no writes to character saves, research or loot.

## Run and check

1. Run `npm ci --ignore-scripts` and `npm test`.
2. Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in the environment. Only a publishable key is required. Keep credentials out of the repository.
3. Run `npm start`. The server listens on `PORT` (default 10000). Render uses `/health` for readiness.
4. Open the service homepage and select **Run two-player test**. Two temporary connections use `/probe` to take one target from 100 to 50 to 0 HP. The result should show exactly one defeat. This diagnostic is isolated from authenticated sessions.

## Game connection

Connect to `/game` over WSS from the GitHub Pages client or the service origin. Send JSON messages. The first message is `{"type":"auth","token":"<Supabase access token>"}`. Never send a token in the URL. After verification, expect `ready` and a `state` snapshot. Reconnect with a refreshed token on close code 4001. Only one connection per user is allowed. After a disconnect the service holds the seat for up to two minutes while the process stays online.

- Send `party.create`, share the returned code privately, then have friends send `party.join` with that code in the `code` field. Up to four players can join. Use `party.leave` to leave.
- Send `rift.open` with integer `tier` from 1 through 100. A solo player receives a private run. A party receives one shared run and seed. Membership closes to new players until the leader sends `rift.close` with the current rift ID in `room`.
- Send `training.swing` with `room` and a strictly increasing positive integer `seq`. The server computes training damage. Read `rift.targetHp`, `revision` and `kills` in snapshots. Send `sync` to request the current snapshot.
- Each command name goes in the JSON `type` field. The server rejects invalid commands with an `error` message and a `reason` field.

The training encounter remains separate from normal gameplay.

## Game 0.80.24

After authentication the game registers its current realm display tag and nickname with `profile`. A leader sends `invite` to a specific online tag. Only the recipient may answer, within 30 seconds. An accepted invitation creates a party or adds a member. Active rifts lock the roster. The leader may remove a member. A single remaining member returns to solo play.

The shared game uses `field` for combat and `vitals` for party HUD updates. The server checks the authenticated membership, party, zone, sequence and distance. It assigns one nearby simulation owner to each creature, reconciles incoming hits against a single health total, sends one death event and keeps a respawn timer or a rift kill history. Rift positions are sent only to the party. Entering a rift restores the shared seed, defeated slots, progress and warden. The public homepage still uses an isolated training encounter.

This is cooperative playtest code. Clients calculate damage, control creature movement and store individual loot and character saves. Do not use the client-reported stats or damage as a trusted source for a competitive economy.
