/** What `pressedAndSeen` reads of the screen's frame (an `HTMLIFrameElement`; a stand-in in node tests). */
export interface SeenFrame {
  readonly isConnected: boolean
  checkVisibility(options?: CheckVisibilityOptions): boolean
}

/** The window's press state (`navigator.userActivation`; a stand-in in node tests). */
export interface PressState {
  readonly isActive: boolean
}

/**
 * "A person has just pressed and the screen is seen": what a plugin's screen needs before it may do something only a
 * person starts (open their browser, write outside). A press is the window's transient activation: a press inside the
 * screen's sandboxed frame counts in the app's window too (HTML: activation reaches the ancestor frames; the plugin-frame
 * UI test shows it in Chromium), and it lapses after a few seconds, so a screen's own load or timer never has one. A
 * screen hidden (display: none, visibility, opacity 0) or no longer in the window is not seen. No press state at all
 * (an old engine) is no press.
 * The press state is the whole window's: typing in the consultation beside the screen keeps it active too. So the press
 * must also have been in the screen: the window's focus is on its frame (a press or a key inside the frame puts it
 * there; a press or typing anywhere else in ACB takes it away).
 * A known limit: a screen can move the focus into itself, and a press elsewhere in the window just before may then count
 * for it. Plugin screens are packages the company approved; the server's door and the app's other checks still hold.
 */
export function pressedAndSeen(
  frame: SeenFrame,
  press: PressState | undefined = (globalThis.navigator as { userActivation?: PressState } | undefined)?.userActivation,
  focused: unknown = (globalThis.document as { activeElement?: unknown } | undefined)?.activeElement,
): boolean {
  return press?.isActive === true && focused === frame && frame.isConnected && frame.checkVisibility({ visibilityProperty: true, opacityProperty: true })
}
