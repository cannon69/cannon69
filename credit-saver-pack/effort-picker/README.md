# Effort Picker

Suggests the effort for each message you send, and you choose. Nothing changes unless you press its button, and your saved setting never changes. It asks four questions, in this order, and stops at the first yes:

1. Are you handing off a long, hard job and walking away (overnight, end to end, the whole video)? Then **xhigh**. A security audit, or "go all out", gets **max**.
2. Could a hidden mistake cost you? That covers anything written in your voice (scripts, hooks, titles, emails, posts, page copy), money, a client or your audience, something going out, a call that's hard to undo, or something broken. Then **high**.
3. Is it a quick back-and-forth (a short question, a small tweak, brainstorming)? Then **low**.
4. Everything else, and a plain "yes" or "do it", stays on your own level.

When it would pick a different level, a line above the prompt says which and why, with a button to use it. You get Lower and Higher buttons while Claude works, and they count from Claude's next request. A level you set to xhigh or max yourself is never lowered. Helpers keep their own level.

It also tips you when another model fits better, but it never switches the model for you, because switching mid-chat makes Claude reread the whole chat:
- a quick question at the start of an Opus chat gets a tip to switch to Sonnet
- a long job on Sonnet gets a tip to switch to Opus
- a max job at the start of an Opus chat gets a tip to switch to Fable

The button puts `/model …` in the prompt box for you to send.

It reads your words only, so it's free. It starts in suggest-only mode. Type `/effort-picker auto` to let it set the effort for you, `/effort-picker tip` to go back to suggestions, `/effort-picker off` to stop it, and `/effort-picker` to turn it back on. Scheduled tasks and messages starting with `go:` are left alone.

The rules come from Anthropic's "Using Claude Code: Spending your effort" (claude.dev/blog/spending-your-effort) and "Choosing a Claude model and effort level in Claude Code" (claude.com/blog), and from Ben AI's four questions. His order is changed so the cost check comes before the "simple" one, because a short message can still cost you a client.
