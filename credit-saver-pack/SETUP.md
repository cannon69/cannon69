# Set up the Credit Saver Pack (instructions for Claude)

The person dropped this folder, or the zip it came in, into Claude Code and asked you to set it up. It puts seven habits and settings in place that make their Claude plan last longer. Follow these steps in order.

Ground rules:
- Look first, change second. Make no change until the person has seen the full list in step 4 and said yes.
- Change only what is listed here. Never remove a connector, delete a file or edit a project's own files.
- Talk to them in plain words. They are not technical. No logs, no jargon.

## 1. Put the folder where it can stay

1. If you were given the zip, unzip it.
2. Move the `credit-saver-pack` folder to `~/.claude/credit-saver-pack` (on Windows, `%USERPROFILE%\.claude\credit-saver-pack`). The mods load from this folder, so it can't stay in Downloads. If the folder already exists there, replace it.
3. Run `claude --version`. The mods need 2.1.305 or newer. If it is older, tell them to update Claude Code first and stop here.

## 2. Look at their setup (change nothing yet)

Note what you find for each of these.

a. **Mods already installed.** Run `claude plugin list`.
   - If `usage-audit`, `effort-picker`, `handoff` or `usage-meter` is already installed from another store (for example `@wearenocode-mods`), plan to switch that copy off so it doesn't run twice.
   - If another mod changes the effort level by itself (its name has "effort" in it), plan to switch it off too, so the two don't fight. Say which one.

b. **Effort.** Read `effortLevel` in `~/.claude/settings.json`. If it is `xhigh` or `max`, plan to set it to `medium`, Anthropic's default. Effort Picker will suggest a higher level whenever a message needs one. If it is `low`, `medium` or `high`, or not set, leave it.

c. **Model.** Read `model` in `~/.claude/settings.json`.
   - If it is `opus` or `fable` (or a full Opus or Fable model name), recommend `opusplan`: Opus does the planning, Sonnet does the work. Anthropic says Opus uses up limits about twice as fast as Sonnet. Make it a recommendation they can turn down.
   - Anything else: leave it.

d. **Prompt cache.** If `promptCacheTtl` in `~/.claude/settings.json`, or the `CLAUDE_CODE_PROMPT_CACHE_TTL` environment variable, is set to `5m`, plan to remove it. On a Pro or Max plan the default keeps a chat warm for an hour, and 5 minutes makes chats go cold far more often.

e. **Connectors.** Run `claude mcp list`. For each connector, write one line on what it is for, as best you can tell from its name. Don't change any of them. They decide which to switch off.

f. **Instructions files.** Count the lines in `~/.claude/CLAUDE.md` and in `CLAUDE.md` in the current folder, if they exist. Over 200 lines means it is worth trimming later. Don't trim anything now.

g. **The one-job-per-chat rule.** Check whether `~/.claude/CLAUDE.md` already has a section called "One job per chat".

## 3. Work out the plan

From step 2, make three short lists:
- **I'll install:** the four mods (always).
- **I'll change:** only the items from 2a, 2b, 2d and 2g that apply. The rule from 2g is always on this list unless it is already there.
- **I recommend:** 2c (model), plus the connectors from 2e they might not need, plus trimming from 2f if a file is over 200 lines.

## 4. Show them the list and ask once

Show the three lists in plain words, one line per item, with a few words on why each one saves them credits. Then ask one question: "Shall I go ahead?" If they want to skip an item, skip it. If they also say yes to the model recommendation, add it to the changes.

## 5. Do it (after their yes)

1. Add the folder as a mod store:
   `claude plugin marketplace add "<full path to the credit-saver-pack folder>"`
   If it says `credit-saver-pack` already exists, run `claude plugin marketplace update credit-saver-pack` instead.
2. Switch off any duplicates from 2a: `claude plugin disable <name>@<other store>`.
3. Install the four mods, one command each:
   `claude plugin install usage-audit@credit-saver-pack`
   `claude plugin install effort-picker@credit-saver-pack`
   `claude plugin install handoff@credit-saver-pack`
   `claude plugin install usage-meter@credit-saver-pack`
4. Settings they agreed to: edit `~/.claude/settings.json` and change only those keys. Keep every other line as it was. Make sure the file is still valid JSON.
5. The rule: add this to the end of `~/.claude/CLAUDE.md` (create the file if it doesn't exist), unless it is already there:

   ```
   ## One job per chat
   - Every message re-sends the whole chat, so long chats cost more with every message.
   - When I start a job that has nothing to do with this chat, remind me in one line to type /clear (free) or /handoff first.
   ```

6. Run `claude plugin list` and check that all four show as enabled.

## 6. Tell them what's next

In plain words, short:
- What you installed and changed.
- Open a new chat (or type `/reload-plugins`) to switch the mods on.
- Then type `/usage-audit` in a new chat, in the desktop app or the terminal. That's the audit: a pane with where their last 7 days of usage went, their top 3 leaks and the fix for each. It reads the chat files on their computer, so it uses none of their plan.
- Effort Picker suggests the effort for each message, and nothing changes unless they press its button. `/effort-picker auto` lets it set the effort for them.
- `/handoff` moves a long job to a fresh chat. Usage Meter shows above the chat and warns them before a message wakes a cold chat.
- The connectors they might switch off: type `/mcp`.
- CHEAT-SHEET.md in the folder has all seven hacks on one page.

If a command fails, say what happened in one plain sentence and what they can do about it. Don't try other ways around it.
