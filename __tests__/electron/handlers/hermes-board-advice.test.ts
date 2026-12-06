/**
 * What the Kanban says when Tars cannot talk to the Hermes gateway: the board's advice, said by main.
 *
 * The board, and every page that reaches the gateway through viaGateway (electron/handlers/hermes-handlers.ts: the
 * schedules, the gateway's MCP servers and memory providers), read the rejection's own text to choose its advice
 * (src/components/KanbanBoard/hermes-error.ts): an errno, "timeout", "CERT", "Invalid gateway URL". Through the IPC
 * wrapper (electron/core/ipc-handle.ts) that text no longer crosses, so every failure read "Could not reach Hermes".
 * Main says the advice now, chosen by the cause's code (errorCode, electron/utils/answer-error.ts), never by the
 * error's words, and the window shows it as it is.
 *
 * How it fails, written before the change:
 * 1. Nothing listening at the gateway's address, or a host that does not resolve, reads "Tars could not finish that"
 *    and a clause, and the advice is lost: Hermes does not answer at its address, so start it or check the address
 *    in Settings.
 * 2. A gateway that goes quiet loses its advice: it did not answer in time, and may be offline or out of reach.
 * 3. A certificate the system refuses loses its advice: check the certificate, or use http for a tunnelled port.
 * 4. An address in Settings that is not a URL reads "Invalid gateway URL", or the generic sentence. It must say in
 *    Tars's words, with no code, that the address set in Settings is not a valid one, and to correct it there; never
 *    repeating what was typed, which can hold anything.
 * 5. The advice names more of the gateway than its host and port: a path, or the name and password a URL can hold.
 * 6. A Kanban call that fails for a cause with no advice says "Tars could not finish that." instead of its own
 *    sentence (the board read, a task added, changed, read or deleted, a comment added), or the error's words.
 * 7. The error is lost to the log: whatever the window reads, the error itself is logged whole.
 */
