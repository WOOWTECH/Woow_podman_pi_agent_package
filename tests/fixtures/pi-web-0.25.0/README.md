# Upstream Pi Web 0.25.0 file used as a test fixture

`bin/rotate-preview-secrets.js` is copied byte for byte from `agegr/pi-web` tag `v0.25.0`
(`167d493f94a52682f70fe63bbc918cd8792886b7`, MIT, see `LICENSE`). It is the same file as in the npm package
`@agegr/pi-web@0.25.0` that `tests/fetch-published-preview.sh` pins (SHA-256
`00d7789de8f9a24e705834d0a07a93cca335934c651a58c9666ede08796bb224`).

It exists so `patches/pi-web-source/pi-web-0.25.0-preview-symlink-rotation.patch` can be applied to the real
upstream source in the source-test job, without installing or building Pi Web, and so the same layout can show
that the unpatched file refuses to rotate. `tests/preview-runtime.test.mjs` pins its SHA-256; do not edit it.
