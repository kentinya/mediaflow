# Entry and workspace appearance assets

These files are original vector artwork authored for MediaFlow (Slice 60) and
distributed under the same terms as this repository. Each contains only
project-authored vector paths, gradients and filters: no third-party
photograph, font, remote URL, script or embedded bitmap.

- `snow-mountain-night.svg` — the approved entry scene (Task 60.1): a starry
  night sky, Milky Way band and meteor above layered snow ridges.
- `aurora-bay.svg` — the `极光蓝湾` background (Task 60.2): green and blue
  aurora ribbons over a dark northern bay with layered ridges and reflections.
- `dusk-coast.svg` — the `暮色海岸` background (Task 60.2): a warm dusk sky,
  low sun, calm sea and dark coastal silhouettes.

The approved offline design used photographic scenes whose redistribution
rights were not confirmed. These assets are the visually equivalent,
project-owned substitutes required by the Slice, so every built-in background
is a same-origin production asset served with the built Web artifact under the
current `img-src 'self'` Content Security Policy.

`无图纯色` uses the active scheme's base colour and ships no image at all. A
local background selected by the operator never leaves the browser: it is
decoded from its bytes and painted on a canvas, so no `data:`/`blob:` image URL
is used or required.
