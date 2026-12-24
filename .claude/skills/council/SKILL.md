---
name: council
description: Send a design or product question to the council, a fixed panel of seven models from three providers that each answer on their own and then blind-rate every answer. Use when asked to "send it to the council", "ask the council" or "council it", or for any design choice that should be judged by more than one model.
---

# The council

Seven models from three providers. Each one works on the task on its own; then each one rates every answer, blind.
One model's taste can't win by default.

| Seat | Model |
| --- | --- |
| 1 | Claude Opus 5.5 |
| 2 | Claude Opus 5.6 |
| 3 | Claude Fable 5.2 |
| 4 | GPT 6.3 Astra |
| 5 | GPT 6.2 Sol |
| 6 | Gemini 4 Carbon |
| 7 | Gemini 4 Neon |

Run every seat as its own delegated child task on that model, at high effort, all at once. If a seat's provider
fails (no output after the others finish, or a provider error), cancel it and run it again on another route to the
same model. Never swap in a different model without saying so.

## 1. Brief

Write one brief file, outside the repository (the T3 attachments folder, e.g. `attachments/<topic>-council/`):

- The job: who uses the thing, what they must get done, what's wrong today. Describe the problem, never the
  answer you expect.
- Real data for each scenario that matters. Real customer data stays out of the repository, PRs and issues.
- The frame to keep (the app's shell, fonts, colours) so answers compare on ideas, not branding.
- What to deliver: for designs, 2–3 designs per seat that differ in their core idea, each as self-contained
  HTML per scenario (1440×900, light), plus `ideas.md` with each design's idea in a few sentences.
- "Be creative" when it's design work; "work on your own, don't read other seats' folders" always.

Each seat writes only to its own folder (`designs/m1` … `designs/m7`). Seats never see who the others are.

## 2. Blind rating

1. Render every answer the same way (one PNG per page; the same width and mode).
2. Copy them under random codes (`X3F`, `K7Q`, …) into a `blind/` folder. Include today's version as one more
   unlabelled entry: it is the control. Keep the code → seat key in a file the raters aren't pointed to.
3. Give every seat the same rating brief: the job and scenarios again, then for each code a 1–10 score on the
   criteria that matter for the task (for a screen: glanceability, urgency first, calm, actionability, craft,
   overall), its best idea, its worst flaw, and a final top 3. Never tell raters a target score, whose work is whose,
   or that one entry is today's.
4. A seat may rate its own answer without knowing it; that's part of blind.

## 3. Tally and report

- Per entry: mean overall, its spread, and first-place votes. Note where a model's rating of its own work differs
  from the rest's.
- Report the top entries with screenshots, the ideas the raters liked across entries (often the winner is a mix),
  and the control's score.
- Nothing is built until the user picks. Then follow the build rules in AGENTS.md, and check the build against
  the picked mock.
