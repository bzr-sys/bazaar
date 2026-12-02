import { CalendarInvite, EmailMessage } from "../types/index.js";
import type { API } from "./raw.js";

/**
 * The class that encapsulates the email API
 *
 * @internal
 */
export class EmailAPI {
  private api: API;

  constructor(api: API) {
    this.api = api;
  }

  /**
   * Send a normal email, one per recipient. Every recipient must be your
   * connected contact, in a team or org with you, or a user of this app.
   */
  async sendMessage(emailMessage: EmailMessage) {
    return this.api.emailSendMessage(emailMessage);
  }

  /**
   * Send an email with a calendar invite, one per recipient, each naming
   * only its recipient and you. Recipients as for {@link sendMessage}.
   */
  async sendCalendarInvite(calendarInvite: CalendarInvite) {
    return this.api.emailSendCalendarInvite(calendarInvite);
  }
}
