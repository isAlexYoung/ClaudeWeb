/**
 * The chat composer currently on screen, as plugins reach it through
 * `host.composer` (`composer-api-v1`). Chat registers it while mounted; with
 * no chat open the plugin calls report `false` / `null`.
 */
export type ComposerBridge = {
  sessionId: string | null;
  getText(): string;
  /** Appends after a separating space, like the composer buttons do. */
  insert(text: string): void;
  setText(text: string): void;
  focus(): void;
};

/** Longest text a plugin may put in the composer at once. */
export const COMPOSER_TEXT_MAX = 100_000;

let active: ComposerBridge | null = null;

/** Called by chat; returns the function that unregisters this composer (and only this one). */
export function registerComposerBridge(bridge: ComposerBridge): () => void {
  active = bridge;
  return () => {
    if (active === bridge) active = null;
  };
}

export function getComposerBridge(): ComposerBridge | null {
  return active;
}
