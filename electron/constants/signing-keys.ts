/**
 * The owner's signing key, as Tars pins it (BAC-682, DESIGN-B §1 and §4; reports/release-signing/YUBIKEY-GESTURES.md).
 *
 * One key, `principale`: a FIDO2 credential on the owner's one YubiKey, no spare (his decision of 11/12). Compiled into
 * the main process, so inside the asar the integrity fuse seals, and on macOS under Apple's signature: nothing on disk,
 * no setting and no pack can add or change a key. A new key comes with a full release (DESIGN-B §3).
 *
 * Empty until the owner's G1: the line is his `~/tars-signing-principale.pub`, checked by the Audit against its FIDO
 * attestation before it goes in. Empty, every signature is refused, and nothing signed is ever taken.
 */
import type { PinnedKey } from '../services/signing/sshsig';

/** The FIDO2 credential's application: one of its own, so no other resident SSH key of the YubiKey replaces it. */
export const SIGNING_APPLICATION = 'ssh:tars-signing';

/** One namespace per kind of thing signed: a signature of one kind never verifies as another (DESIGN-B §1, T0 §10.2). */
export const SIGNING_NAMESPACES = {
  rendererPack: 'tars-renderer-pack',
  release: 'tars-release',
  relays: 'tars-relays',
} as const;

export const PINNED_SIGNING_KEYS: ReadonlyArray<PinnedKey & { name: 'principale' }> = [];
