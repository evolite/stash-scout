# Theming Stash Scout

Stash Scout is themed with plain CSS. **Settings > Theme** has three parts:

- **Preset:** a ready-made set of colors.
- **Accent:** one color for buttons, links and highlights.
- **Custom CSS:** anything else.

The name, logo and favicon are under **Settings > Branding**.

Themes apply to the whole instance, the login page included. They are stored with the other settings in `data/app.db`, so backups include them.

## How it loads

Every page loads `/theme.css` last in `<head>`. It holds the preset's variables, then your accent, then your custom CSS. The app's own styles all sit in CSS cascade layers and `/theme.css` doesn't, so your rules win over the app's without `!important`.

`/theme.css` is public, like the logo, so the login page is themed too. Don't put anything secret in it.

**Safe mode:** open any page with `?safe=1`, for example `https://scout.example/?safe=1`, and the theme isn't loaded. Use it to fix CSS that has made the page unusable.

## Variables

Override these on `:root`. They are the stable theming API: a rename or removal bumps the version in `html[data-theme-api]`, which is currently `1`.

| Variable | Used for |
|---|---|
| `--sd-bg` | Page and navbar background |
| `--sd-surface` | Cards and panels |
| `--sd-raised` | Raised areas: menus, active tabs, chips |
| `--sd-line` | Borders and dividers |
| `--sd-text` | Main text |
| `--sd-muted` | Secondary text |
| `--sd-accent` | Buttons, links, the active tab, focus rings |
| `--sd-on-accent` | Text on an accent background |
| `--sd-status-ok` | Success, the In Library badge |
| `--sd-status-warn` | Warnings, the New badge |
| `--sd-status-down` | Errors, destructive actions |
| `--sd-font-sans` | UI font |
| `--sd-font-mono` | Monospace font |
| `--sd-radius-sm` | Small corners: buttons, inputs |
| `--sd-radius-md` | Large corners: cards, panels |

The accent's dim tint (badges, selected presets) is mixed from `--sd-accent` and `--sd-surface`, so it follows both.

## Hooks

Use these `data-ss` attributes to target parts of the page. Tailwind class names can change in any release; these don't.

| Selector | Element |
|---|---|
| `[data-ss="navbar"]` | Desktop top bar |
| `[data-ss="mobile-navbar"]` | Phone top bar |
| `[data-ss="bottom-tabs"]` | Phone bottom tab bar |
| `[data-ss="brand"]` | Logo and name in the navbar |
| `[data-ss="tabs"]` | Desktop tab list |
| `[data-ss="content"]` | Main content area |
| `[data-ss="scene-grid"]` | A grid of scene cards |
| `[data-ss="scene-card"]` | One scene card |
| `[data-ss="settings"]` | Settings page |
| `[data-ss="login"]` | Login form |
| `[data-ss="modal"]` | Dialogs (welcome, update) |

These component classes are stable too: `.SceneCard-image`, `.SceneCard-badge` (with `.badge-new`, `.badge-monitored`, `.badge-in-library` or `.badge-removed`), `.SceneCard-score`, `.SceneCard-duration` and `.SceneCard-hover`. `html.sfw` is set while SFW Mode is on.

## Examples

A light-pink accent with squarer corners:

```css
:root {
  --sd-accent: #FF8FB8;
  --sd-radius-sm: 2px;
  --sd-radius-md: 4px;
}
```

Flat cards with a border instead of a shadow:

```css
[data-ss="scene-card"] {
  box-shadow: none;
  border: 1px solid var(--sd-line);
}
```

Your own font, using one hosted elsewhere:

```css
@import url("https://fonts.bunny.net/css?family=inter:400,600");
:root { --sd-font-sans: Inter, system-ui, sans-serif; }
```

## Sharing a theme

A theme is just CSS. To share one, publish the file and have people add one line to their custom CSS:

```css
@import url("https://example.com/my-theme.css");
```

`@import` has to come before any other rule. Pin a version in the URL, e.g. a tag or commit, so an update to the file doesn't change someone's instance without them knowing. Start the file with a comment giving the theme's name, author and the `data-theme-api` version it was made for.

Custom JavaScript isn't supported, on purpose: it could read anything the app can.
