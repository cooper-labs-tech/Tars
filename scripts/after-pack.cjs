'use strict';
// electron-builder's afterPack, before signing: what was unpacked and copied must match the manifest packed in the
// archive, or the build fails (scripts/unpacked-manifest.cjs).
module.exports = require('./unpacked-manifest.cjs').afterPack;
