/**
 * Single source of truth for the Docker images HardKAS runs.
 *
 * The node is the latest official rusty-kaspa release HardKAS supports (v2.1.0, released
 * 2026-09-22), pinned by digest so every localnet, test harness and gauntlet runs the
 * same bytes. Change these only together with evidence of a new release.
 */
export const KASPAD_REFERENCE_VERSION = "v2.1.0";
export const KASPAD_REFERENCE_DIGEST = "sha256:f85da74b9514584451f83a2cbea3aa93f700248302fe7e3e0ab17288f93c905b";
export const KASPAD_REFERENCE_IMAGE = `kaspanet/rusty-kaspad:${KASPAD_REFERENCE_VERSION}@${KASPAD_REFERENCE_DIGEST}`;

/**
 * An image reference pinned by its content: `<repository>[:tag]@sha256:<64 lowercase hex>` (a registry digest), or a
 * local image id `sha256:<64 lowercase hex>` (an image built on this machine has no registry digest; its id is the
 * hash of its configuration and layers, so it names the same bytes). A tag alone can move to other bytes.
 */
export const PINNED_IMAGE_REFERENCE = /^(?:[^\s@]+@sha256:[0-9a-f]{64}|sha256:[0-9a-f]{64})$/;

/** Whether an image reference is pinned by its content digest (PINNED_IMAGE_REFERENCE). */
export function isPinnedImageReference(image: unknown): image is string {
  return typeof image === "string" && PINNED_IMAGE_REFERENCE.test(image);
}

/** The `sha256:<hex>` a pinned reference names (the part after `@`, or the local image id itself); undefined otherwise. */
export function pinnedImageDigest(image: unknown): string | undefined {
  if (!isPinnedImageReference(image)) return undefined;
  const at = image.lastIndexOf("@");
  return at >= 0 ? image.slice(at + 1) : image;
}

/**
 * The image of the managed localnet node: the official reference image unless `HARDKAS_KASPAD_IMAGE` names another
 * one. Another image is a CUSTOM node (a rusty-kaspa build of someone's own branch or fork): HardKAS runs it and proves
 * it by its digest, but never as the official release, and every identity record of it says `custom: true`.
 */
export function managedNodeImage(env: Readonly<Record<string, string | undefined>>): { image: string; custom: boolean } {
  const image = env.HARDKAS_KASPAD_IMAGE?.trim();
  if (!image || image === KASPAD_REFERENCE_IMAGE) return { image: KASPAD_REFERENCE_IMAGE, custom: false };
  // the official bytes under another name are still the official node
  return { image, custom: pinnedImageDigest(image) !== KASPAD_REFERENCE_DIGEST };
}

/**
 * The typed code of a node image that is not pinned by digest. Every path that runs a node from `HARDKAS_KASPAD_IMAGE`
 * refuses such an image with it before Docker is asked to run anything: `hardkas node start` (which also checks
 * `--image`), the node runner (`localnet start`, `node restart|reset`, `sdk.node.start`) and the simnet test harness.
 */
export const NODE_IMAGE_DIGEST_REQUIRED = "NODE_IMAGE_DIGEST_REQUIRED" as const;

/** Upstream Kaspa CPU miner, pinned by digest. */
export const CPUMINER_REFERENCE_IMAGE = "kaspanet/cpuminer@sha256:60f78ab2828ab24b249c99210eee5a2825303a5226154260dd021ff26d46748b";
