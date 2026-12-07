/**
 * Inbox › General's status line: how people can write to the team now. `messages`: the widget has its Messages tab;
 * `email`: an address people are told about reaches the Inbox (supportContact); `serverEmail`: the server takes email.
 */
export function inboxStatus({ messages, email, serverEmail }: { messages: boolean; email: boolean; serverEmail: boolean }): string {
  if (messages) {
    return `People write to your team from the widget${email ? " and by email" : ""}.`;
  }
  if (email) {
    return "People write to your team by email.";
  }
  return `Nobody can write in yet: turn on Messages${serverEmail ? " or forward your support email" : ""}.`;
}
