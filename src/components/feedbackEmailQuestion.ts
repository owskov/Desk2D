/**
 * "Add your email?" question in the Feedback dialog (FeedbackDialog only — not the result feedback card or the website).
 *
 * Send Bug Report / Send Feature Request with an empty contact field first asks whether the user wants to add an email
 * so we can reply. A typed but invalid address is not "empty": it is sent as before and the server's answer is shown.
 */

/** Text keys of the question, in src/locales/ui/*.json. */
export const FEEDBACK_NO_EMAIL_KEYS = {
  title: 'feedback.noEmail.title',
  text: 'feedback.noEmail.text',
  add: 'feedback.noEmail.add',
  send: 'feedback.noEmail.send',
} as const;

/** True when Send should ask "Add your email?" first: the contact field is empty or only spaces. */
export function needsContactEmailQuestion(contactEmail: string): boolean {
  return contactEmail.trim() === '';
}
