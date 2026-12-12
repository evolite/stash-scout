# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.29.1] - 2026-12-12

### Bug Fixes

- Identify as stash-scout to StashDB and cap requests at 60 a minute, per StashDB's API rules
- Use StashDB's full 60 requests a minute by default

## [0.29.0] - 2026-12-06

### Features

- Custom name, logo and favicon (Settings > Branding)
- Themes: presets, accent colour and custom CSS (Settings > Theme)
- Generic default favicon, and settings list lined up with the app name
- Settings list tells group headings from pages
- Best first is a switch like the navbar's, at the end of the heading row

## [0.28.0] - 2026-12-04

### Features

- Slashdir branding (Vesper colours, Sora, Scout favicon)

## [0.27.0] - 2026-12-02

### Features

- Mobile layout
- Login screen fits small phones

## [0.26.0] - 2026-12-02

### Features

- Settings uses the width of desktop screens
- Global Exclusion Filters redesign

## [0.25.0] - 2026-12-02

### Features

- Preference Scorer settings show how it works, what it learned and how well it does
- Best first button on Charts and Subscriptions

## [0.24.0] - 2026-12-02

### Bug Fixes

- Load preference scorer settings without waiting on Whisparr
- Undoing a skip puts the scene back exactly as it was

## [0.23.0] - 2026-12-02

### Features

- Preference Scorer measures itself on decisions made in the app
- Preference Scorer reads new faces by your type
- Best first orders charts and the subscribed feed as a whole

## [0.22.0] - 2026-12-02

### Features

- Hovering a preference score shows what made it
- Preference Scorer scores studio and performers from your opinions
- Suggest tags to exclude from the ones you keep skipping
- Preference Scorer requires both Whisparr and local Stash
- Preference Scorer reports accuracy on your newest decisions

## [0.21.0] - 2026-12-02

### Bug Fixes

- Handle empty Whisparr responses and park skips Whisparr can't add yet

### Features

- Store skips in Whisparr as unmonitored scout-skip entries
- Preference Scorer, a 0-100 add-vs-skip score on scene cards
- Auto-add only takes scenes above a preference score threshold
- Option to order each page by preference score
- Preference Scorer learns from local Stash ratings and removed scenes

## [0.20.1] - 2026-11-25

### Bug Fixes

- /healthz only checks the app itself, not Stash

## [0.20.0] - 2026-11-25

### Features

- /healthz checks the database and the Stash connection

## [0.19.1] - 2026-11-19

### Bug Fixes

- Undo skip puts the scene back without reloading the page

## [0.19.0] - 2026-11-15

### Features

- Undo the most recent scene skip from the navbar

## [0.18.0] - 2026-11-13

### Features

- Include sub-studios for every picked studio network, not just a single one

## [0.17.0] - 2026-11-13

### Bug Fixes

- Match partial names in studio search

### Features

- Include a network's sub-studios when filtering on a single studio

## [0.16.0] - 2026-11-13

### Features

- Replace Cloudflare Access settings with generic custom headers

## [0.15.1] - 2026-10-23

### Bug Fixes

- Clear SonarQube smells in perf changes

## [0.15.0] - 2026-10-16

### Bug Fixes

- Rate-limit the version and changelog routes
- Clear SonarQube smells in subscriptions view

### Features

- Auto-monitor subscriptions, favorites toggle, drag-to-reorder and icon-based subscriptions layout

## [0.14.0] - 2026-10-10

### Bug Fixes

- Pick newest release tag without in-place sort

### Features

- Subscriptions tab as the single home for saved searches
- Version check, update popup and in-app changelog

## [0.12.6] - 2026-10-09

### Bug Fixes

- Resolve Sonar smells in stats timeline

## [0.12.5] - 2026-10-09

### Features

- Redesign stats panel with status bar, summary row and timeline totals

## [0.12.3] - 2026-10-09

### Bug Fixes

- Restore feed, browse, studios state and scroll on browser Back

## [0.1.0] - 2026-08-04


