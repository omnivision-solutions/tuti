/**
 * Inbox › General's status line: how people can write to the team now. `messages`: the widget has its Messages tab;
 * `email`: an address people are told about reaches the Inbox (supportContact); `messagesOn`: Messages in the widget is
 * switched on (hidden on Widget when it's on but `messages` isn't); `serverEmail`: the server takes email.
 */
export function inboxStatus({ messages, email, messagesOn, serverEmail }: { messages: boolean; email: boolean; messagesOn: boolean; serverEmail: boolean }): string {
  if (messages) {
    return `People write to your team from the widget${email ? " and by email" : ""}.`;
  }
  if (email) {
    return "People write to your team by email.";
  }
  if (messagesOn) {
    return "Nobody can write in yet: Messages is hidden in the widget.";
  }
  return `Nobody can write in yet: turn on Messages${serverEmail ? " or forward your support email" : ""}.`;
}
