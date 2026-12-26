import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { MessageAttachments } from "./message-attachments";

const dropped = (imported: string | boolean) => renderToStaticMarkup(createElement(MessageAttachments, { attachments: [], dropped: 1, imported }));

test("files an import couldn't bring are said under their message, in English: from the tool it names (the team's inbox), or none", () => {
  expect(dropped("Ferndesk")).toContain("1 attachment wasn&#x27;t brought across from Ferndesk.");
  expect(dropped(true)).toContain("1 attachment wasn&#x27;t brought across.");
  expect(dropped(false)).toContain("1 attachment wasn&#x27;t kept: this server has no file storage.");
});

test("the widget says the list's name and what wasn't brought across in its reader's language (`words`), else English", () => {
  const html = renderToStaticMarkup(
    createElement(MessageAttachments, {
      attachments: [{ id: "a1", filename: "report.pdf", contentType: "application/pdf", size: 1000, url: "https://files.example/report.pdf" }] as never,
      dropped: 1,
      imported: true,
      words: { attachments: "Anhänge", dropped: "1 Anhang wurde nicht übernommen." },
    }),
  );
  expect(html).toContain('aria-label="Anhänge"');
  expect(html).toContain("1 Anhang wurde nicht übernommen.");
  expect(html).not.toContain("brought across");
});

test("a picture is its small copy, opening the picture itself, in a space of its size before it's there; without one, the picture as it was sent", () => {
  const picture = { id: "a1", filename: "photo.jpg", size: 3_000_000, image: true, url: "https://files.example/photo" };
  const html = (attachment: object) => renderToStaticMarkup(createElement(MessageAttachments, { attachments: [{ ...picture, ...attachment }], dropped: 0 }));
  const small = html({ previewUrl: "https://files.example/photo-preview", width: 4000, height: 2000 });
  expect(small).toContain('href="https://files.example/photo"');
  expect(small).toContain('src="https://files.example/photo-preview"');
  expect(small).toContain('width="4000" height="2000" style="width:calc(min(4000px, (12rem - 2px) * 2) + 2px)"');

  const sent = html({ previewUrl: null, width: null, height: null });
  expect(sent).toContain('src="https://files.example/photo"');
  expect(sent).not.toContain("style=");
});
