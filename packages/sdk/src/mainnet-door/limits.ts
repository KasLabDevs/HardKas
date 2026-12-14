/**
 * MAINNET-ONE-DOOR-1 · how long the question of a mainnet send waits for its answer before it refuses (nothing sent).
 * A constant, not an option: no caller sets it (tests replace this module).
 */
export const MAINNET_QUESTION_TIMEOUT_MS = 180_000;

/** MAINNET-ONE-DOOR-1 · how long the mainnet send's own connection may take to open, and each request on it. */
export const MAINNET_DOOR_CONNECT_TIMEOUT_MS = 20_000;
export const MAINNET_DOOR_REQUEST_TIMEOUT_MS = 30_000;
