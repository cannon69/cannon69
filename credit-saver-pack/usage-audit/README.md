# Usage Audit

Type `/usage-audit` and a pane shows where your Claude usage went in the last 7 days:

- **Where it went.** Helpers, re-reading long chats, running commands, connectors, thinking, each with its share of the week.
- **Your top 3 leaks**, with one fix for each.
- **Your heaviest chats.**

It works in the desktop app and the terminal. It reads the chat files Claude Code keeps on this computer (`~/.claude/projects`), so it sends nothing to Claude and uses none of your plan. The numbers are approximate: they weigh what each message read, wrote and re-read, the way your plan's limits roughly do. Chats from other computers and from claude.ai on the web are not counted.

The first look reads a week of chats, which takes a few seconds. After that it only reads what changed. Press **Scan again** in the pane for a fresh count.

Made by Christian Peverelli, WeAreNoCode. More free resources: https://www.skool.com/wearenocode
