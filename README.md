# Stash Scout

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/evolite/stash-scout/badge)](https://scorecard.dev/viewer/?uri=github.com/evolite/stash-scout) [![Quality gate](https://sonar.slashdir.net/api/project_badges/measure?project=stash-scout&metric=alert_status&token=sqb_a1f7c64a19ccc685c55e3b4c27c426f8b6d1784b)](https://sonar.slashdir.net/dashboard?id=stash-scout) [![Security rating](https://sonar.slashdir.net/api/project_badges/measure?project=stash-scout&metric=security_rating&token=sqb_a1f7c64a19ccc685c55e3b4c27c426f8b6d1784b)](https://sonar.slashdir.net/dashboard?id=stash-scout)

A project for personal use as i often find myself browsing StashDB for content 

My issue was that StashDB does not natively support excluding tags, or further filtering down searches beyond one tag. I also found myself constantly looking up the same tags etc, So this is an attempt to improve my own experience. It is Vibe coded, and i want to be upfront about that. 

The idea is that i wanted a place where i could create searches, and save them, and or subscribe to them so i get a feed of what’s new within my “interests”. I can add them to stash through whisparr if i want, and i can ignore the scene if i see it’s not for me. Keeping my dash clean.

I also wanted to be able to filter away tags like VR and things that don’t match my sexual preference etc and do that globally.

Should also be respectful of the StashDB API limits :)

Also have a small plugin which integrates some parts with Stash (Links to stash-scout form performer / studio) (“[Scout-Plugin](https://github.com/evolite/scout-plugin)” from my plugin source `https://evolite.github.io/stash-index/index.yml`)

Grew out of the StashSeer userscript.

## Why not just StashDB or StashSeer?

|  | StashDB | StashSeer userscript | **Stash Scout** |
|---|:-:|:-:|:-:|
| Browse and search scenes | ✅ | ✅ | ✅ |
| Library / Whisparr status on scene cards | ❌ | ✅ | ✅ |
| Add to Whisparr from the card | ❌ | ✅ | ✅ |
| Save filters and reuse them | ❌ | ❌ | ✅ |
| **Subscribe** to a filter and get a feed of what's new | ❌ | ❌ | ✅ |
| Exclude tags | ❌ | ❌ | ✅ |
| Skip scenes for good, so they stop showing up | ❌ | ❌ | ✅ |
| Trending, narrowed to what you don't own yet | ❌ | ❌ | ✅ |
| Stats | ❌ | ❌ | ✅ |

## Run it

```
docker run -d --restart unless-stopped -p 8787:8787 \
  -v stash-scout-data:/app/data ghcr.io/evolite/stash-scout:latest
```

Open `http://localhost:8787` and hook up StashDB, Stash and Whisparr under **Settings**. No config files to edit.

Whisparr must be **v3 (Eros)**. Whisparr v2 (the Sonarr-based one) isn't supported.

## Login (optional)

Off by default. In Settings > Authentication pick **Username & password** or **OIDC (SSO)**. For OIDC, register `<your-url>/api/auth/oidc/callback` as the redirect URI and set "Allowed email / sub" to restrict who can sign in.

Locked out? Run once with `-e AUTH_MODE_FORCE=off`, fix the settings, then remove it.

## Branding (optional)

Settings > Branding sets your own name, logo and browser-tab icon (SVG, PNG, WebP, JPEG, GIF or ICO, up to 256 KB). They show in the navbar, on the login page and in the tab. `-e BRAND_NAME=...` sets the name until one is saved in Settings.

## Themes (optional)

Settings > Theme picks a color preset (Vesper, Classic, Midnight, OLED Black) and an accent, and takes custom CSS for everything else. Changes preview live and apply to everyone, the login page included. Themes are plain CSS, so they're easy to share: see [docs/theming.md](docs/theming.md) for the variables and hooks. If custom CSS breaks the page, open it with `?safe=1`.

## Under the hood

TypeScript, Vite and Tailwind on the front, a small Express server, SQLite for storage.

## Disclaimer

Code is AI-Generated, quality gated with Sonarqube and GHQL

## License 
[GPL-3.0](LICENSE)
