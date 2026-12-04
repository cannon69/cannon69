# The Credit Saver Pack

Get more work out of the same Claude plan. Four mods and a setup that puts all seven hacks from the video in place.

## Install in three steps

1. Download this pack (you have it).
2. Open Claude Code, drag the zip into the chat and type: **set this up**
   Claude installs the mods, checks your effort, model, connectors and instructions file, and adds the one-job-per-chat rule. It shows you every change first, and you say yes once.
3. Open a new chat and type `/usage-audit`. That's your audit: where your last 7 days went, your top 3 leaks and the fix for each.

## What's inside

- **Usage Audit.** Type `/usage-audit` and a pane shows where your usage went in the last 7 days, your top 3 leaks with the fix for each, and your heaviest chats. It works in the desktop app and the terminal, and it reads the chat files on your computer, so nothing is sent to Claude.
- **Effort Picker** suggests the effort for each message: low for quick questions, high when a mistake could cost you, xhigh for long jobs you hand off. It tips you when another model fits better. Nothing changes unless you press its button. `/effort-picker auto` lets it decide for you, and `/effort-picker off` stops it.
- **Handoff.** Type `/handoff` and Claude writes a short note (what's done, what's next, which files matter), then starts a fresh chat from it. It offers itself once a chat is 60% full.
- **Usage Meter** shows a line above the chat: how full the chat is, how much of your limits you've used, and whether the chat is still warm. Before a message would wake a big cold chat, it asks first: send anyway, start fresh or cancel.
- **CHEAT-SHEET.md** has the seven hacks on one page.
- **SETUP.md** holds the instructions Claude follows when you say "set this up".

Usage Audit, Effort Picker and Usage Meter cost nothing to run. Handoff uses one Claude message per handoff.

## Turn one off

`claude plugin disable <name>@credit-saver-pack`, for example `claude plugin disable usage-meter@credit-saver-pack`.

Made by Christian Peverelli, WeAreNoCode. More free resources: https://www.skool.com/wearenocode
