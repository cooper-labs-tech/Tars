import { describe, it } from 'vitest';

/**
 * BAC-664, option A, part 3: a Linux package that updates itself (AppImage, electron-updater's AppImageUpdater, feed
 * latest-linux.yml), built on the team's Linux VM and added to the same GitHub release as the mac and Windows files.
 * Draft: the ways it can fail, written before any code (Workflow Rule 3).
 *
 * What the Audit said (reports/hot-reload/AUDIT.md, section 3): electron-updater 6.8.9 checks no AppImage signature
 * and latest-linux.yml is not signed, so a Linux update rests on the GitHub account and HTTPS alone, as Windows does;
 * and an AppImage mounts at a new path on every run, which the MCP servers' start (~/.tars/bin/tars-mcp-node,
 * process.resourcesPath) has to survive: measured on the VM before it is promised.
 *
 * L1. The build has no AppImage, no latest-linux.yml, or a latest-linux.yml whose version, size or sha512 is not the
 *     AppImage's, and it is published anyway.
 * L2. The AppImage's block map is missing or not its own, so every Linux update is whole (as B1, B2 of release.test.ts).
 * L3. The Linux files are added to a release of another version or another commit, or before the mac release exists,
 *     or over files already there.
 * L4. latest-linux.yml is uploaded before the AppImage, so an updater reads a manifest whose file is not there yet.
 * L5. What GitHub serves is not what was built (digests, the manifest byte for byte), and it reads back as good.
 * L6. The release runs anywhere but Linux, or from a tree that is not origin/main.
 * L7. The packaged app feeds from another repository than build.publish, or the GitHub-API fallback (update-feed.ts)
 *     offers a Linux user a file that is not the AppImage.
 * L8. A packaged AppImage starts its MCP servers from the previous run's mount path, or not at all.
 */
describe('npm run release:linux (draft, BAC-664 part 3)', () => {
  it.todo('L1. refuses a build whose AppImage and latest-linux.yml do not agree');
  it.todo("L2. refuses a missing or foreign block map of the AppImage");
  it.todo('L3. adds its files only to the release of this version on this commit, after the mac release, over nothing');
  it.todo('L4. uploads latest-linux.yml last');
  it.todo('L5. stops when GitHub serves other bytes than were built');
  it.todo('L6. refuses to run off Linux or off origin/main');
  it.todo('L7. feeds from build.publish, and the API fallback offers the AppImage to Linux only');
  it.todo('L8. the MCP servers start from the current mount of the AppImage (measured on the VM)');
});
