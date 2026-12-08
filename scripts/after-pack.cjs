'use strict';
/* eslint-disable @typescript-eslint/no-require-imports -- loaded by electron-builder as a hook: CommonJS. */
// electron-builder's afterPack, before the fuses and the signature: the manifest of what was packed outside the archive,
// and on macOS its hash in Info.plist (scripts/unpacked-manifest.cjs).
module.exports = require('./unpacked-manifest.cjs').afterPack;
