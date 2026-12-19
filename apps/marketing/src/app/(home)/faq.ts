import { HOME_PLANS } from "./plan-facts";

/** The home page's questions and answers: its FAQ section shows them, and its structured data repeats them for search engines and assistants. Converted from the page's design (page.tsx). */
export const FAQ = [
  { question: "What is Tuti?", answer: "Tuti is AI customer support software for small SaaS teams: a help center, AI answers, a shared inbox, a feedback board, a roadmap and a changelog in one tool. It keeps them in sync with the code you ship." },
  { question: "Can AI update my help articles from my code?", answer: "Yes. Connect your GitHub repository. When a pull request merges, Tuti AI rewrites the help articles that the change affects. It auto-publishes the updates it's sure of and drafts the rest for your approval. Your code has to be on GitHub." },
  { question: "Why do AI chatbots give customers wrong answers?", answer: "Most often because the article they read is out of date. Tuti AI answers from your articles and links the ones it used, so once they are current, that cause is gone. It can still get an answer wrong, and then a teammate steps in." },
  { question: "What is an AI knowledge base?", answer: "A knowledge base, or help center, that an AI reads to answer customers in their own words. It is only as good as its articles. That is why Tuti keeps them current." },
  { question: "Do I pay per seat, or for every AI answer?", answer: `Neither. Most help desk tools charge per seat. A Tuti plan is one price per project, with unlimited team members. AI answers come out of the plan's monthly credits, and ${HOME_PLANS[0].credits.toLocaleString("en")} credits buy about ${HOME_PLANS[0].answers.toLocaleString("en")} answers. If you run out, you can top up.` },
  { question: "Is it open source? Can I host it myself?", answer: "Yes to both. Tuti is open source under AGPL-3.0 with additional terms. Hosting it on your own servers is free, with no plan limits." },
  { question: "Can my customers still reach a person?", answer: "Yes. Tuti AI answers first, and a teammate takes over in the same conversation." },
  { question: "Do I need a help center if nobody reads docs?", answer: "Yes. Customers may not browse it, but they do ask. The same articles feed the AI answers in your widget and your inbox, so they get used either way. A help center won't end support by itself. Reporting shows the searches that found nothing, so you know what to write next." },
  { question: "How hard is it to move from the tool I use now?", answer: "Not hard. Tuti imports your team, contacts, feedback, changelog, help center and inbox from Featurebase, Intercom, Ferndesk, Canny, Frill, Nolt and UserJot, from a CSV, or from any help center by its address. Your old links redirect." },
  { question: "Do I need separate tools for support, feedback and the changelog?", answer: "No. In Tuti they share one source, which is why one merge can update an article, close a request and draft the changelog together." },
];
