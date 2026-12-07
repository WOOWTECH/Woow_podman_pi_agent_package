# Upstream @agegr/pi-web 0.12.0 files used as test fixtures

`bin/rotate-preview-secrets.js` and `bin/pi-web.js` are copied byte-for-byte from the npm package
`@agegr/pi-web@0.12.0` (MIT, see `LICENSE`). The package archive is the one pinned by
`tests/fetch-published-preview.sh` (SHA-256 `a229d8c14e52096f00e344ce66189b8f235b9a51a239cb5e4666a25ec917fad2`).

They exist so `patches/patch-preview-rotation.mjs` can be exercised against the real upstream source in the
source-test job, without installing pi-web. `tests/preview-runtime.test.mjs` pins their SHA-256 values; do not edit them.
