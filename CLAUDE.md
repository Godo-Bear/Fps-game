# Notes for Claude

## Working with the owner
- Whenever you give the owner SQL to run in Supabase, always give it a short name to save it under
  (e.g. "Backfill paid_until") and say to run it as a **new query**.
- The owner knows Supabase a little: keep Supabase steps short (no need to explain the basics of the
  dashboard), but still say exactly where to click for anything new.
- Never commit the admin code (`ADMIN_CODE` secret) or the owner's email.
- Every update gets a changelog entry in `src/changelog.js`, and new features get an admin-panel addition.
- Pushing to `main` deploys the game (Cloudflare); develop on the session branch and push to both.

## Helping the owner upload their own files (models, pictures, sounds)
The owner may ask for these steps again; give them like this:
1. On github.com/godo-bear/fps-game, click the branch button (top left of the file list) and pick **main**
   (uploads must go to main to reach the live game).
2. Scroll the file list and click **public**, then **models** (3D, `.glb` best), **textures** (`.png/.jpg/.webp`)
   or **sounds** (`.mp3/.ogg`).
3. Click **+** next to "Go to file" (or **Add file**) → **Upload files**.
4. Drag the files in, type a short message (e.g. "zombie model"), click the green **Commit changes**.
5. Tell Claude the file name and what it's for; uploading alone doesn't change the game.
Tips: keep files under ~5 MB (GitHub's website refuses over 25 MB); everything in `public` is downloadable by anyone;
free models: Sketchfab / Poly Pizza (download as glTF/.glb, check the licence).
Before your next push after an upload: `git fetch origin main` and merge it so the owner's files aren't lost.

## Plans
- The "Coming soon" tab lists planned updates (`UPCOMING` in `src/changelog.js`, no dates). When one ships, move it into
  `CHANGELOG`. The Story Campaign is meant to ship together with the new modes as one big update.
- The wolf companion is live (paid in hand; levels 50c). Vehicles only in certain rounds.
- The Character Creator (src/character.js, Locker section) is live: `CHARACTERS_LIVE = true` in shared/cosmetics.js, and
  every character is unlocked for everyone (`charUnlocked` in shared/events.js returns true). CHARACTER_MODELS in
  src/character.js holds the 3D characters (Quaternius Survivor, Adventurer, SWAT, King, Astronaut, and the Survivor in the
  Portugal #7 and India #18 kits, and the City Soldier: a Sketchfab model converted by tools/retarget: bones renamed to the
  Quaternius ones, feet moved under the root, the SWAT's clips baked on, textures shrunk; credit buh, CC-BY).
- Halloween has been taken out (no seasons: `_season()` in worker/index.js returns null).
- Events (admin panel → 🎉 Events, shared/events.js): the admin starts/ends them; everyone joins ONE room (code in the
  event rooms of 20 (GameDB /event/room fills one, then opens the next; normal rooms 16), no host controls; JOIN EVENT button in the Multiplayer menu); mode `event` = Red vs Blue vs zombies
  in third person (host runs zombies, server keeps HP via `zhurt`/`zkill`). Kills drop puzzle pieces (src/puzzle.js);
  4 pieces unlock SWAT/Adventurer/King. Players see the Locker Character section once they own a piece.
  Never start an event yourself: the owner hosts them.
- Every hour the event is a featured multiplayer mode (FEATURED_MODES / featuredMode in shared/modes.js, a new one
  each UTC hour, all hour long): JOIN EVENT puts everyone in one hostless room of that mode (`?event=1&fmode=<mode>`,
  `featured` rooms in worker/index.js, bots fill it). The Outfit Hunt (mode `event`) is now only when the owner starts it.
