import { slackifyMarkdown } from "slackify-markdown";

/**
 * Claude replies in standard (GFM) Markdown; Slack renders its own `mrkdwn` dialect
 * (`*bold*` not `**bold**`, no heading syntax, `<url|text>` links, etc.). Without this,
 * headings/bold/links show up as literal `##`/`**`/`[text](url)` in the message.
 *
 * Falls back to the raw text on conversion failure (e.g. transient unclosed markdown
 * mid-stream) so a parser hiccup never breaks the reply.
 */
export function toSlackMrkdwn(markdown: string): string {
  if (!markdown) return markdown;
  try {
    return slackifyMarkdown(markdown).trim();
  } catch {
    return markdown;
  }
}
