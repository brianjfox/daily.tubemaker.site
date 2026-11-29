/** A refused owner action, answered with its status and a plain message (and whether to ask to confirm). */
export class ActionError extends Error {
  constructor(message: string, public status: 400 | 404 | 409 = 409, public needsConfirm = false) {
    super(message);
  }
}
