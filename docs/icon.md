# App icon

`assets/icon.svg` is the hand-edited source. After editing it, re-render the PNG used by
electron-builder (which makes the `.icns` itself) and by the dev window and Dock:

```sh
rsvg-convert -w 1024 -h 1024 assets/icon.svg -o assets/icon.png   # brew install librsvg
```
