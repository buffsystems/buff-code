Write the draft of a chat plugin: a visual drawn in the user's chats in place of a fenced code block. Nothing is saved and the user is not asked: a draft's blocks are drawn as the visual, so you can test it and show it, but other chats are not offered it until `chat_plugin_save`. Calling it again with the same id replaces the whole draft. Self-setup mode only.

Call it after `chat_plugin_guide` and after the user agreed to what the visual should show — for a new plugin, or to rewrite a draft whole. To change a plugin that is already saved, call `chat_plugin_edit` instead: it gives you the saved files to edit. Then run `chat_plugin_test`.

- id: the plugin's folder name (lowercase Latin letters, digits, hyphen); not a built-in plugin's id.
- name, summary: for the user, in the user's language — the summary is the one line they read in Settings: what the visual shows, in at most 200 characters; not when to use it, nothing addressed to a model.
- description: for the model that decides when to use it, never shown to the user — it is always in the prompt, so it says what the visual shows and when to use it, in at most 800 characters; the user's language.
- blocks: names of the code blocks it draws — specific lowercase words (`sales-funnel`), never a programming language's name, never a block another plugin draws.
- view: the whole page fragment.
- guide: how a model writes the block; loaded by the model only when it draws one.
- references: for a large plugin, files the guide points to as `guide/<name>.md`, each `{ name, text }`; otherwise empty.
- text: the console script, or empty.
- examples: each `{ name, block }` where `block` is the whole fenced code block, with demo data.
- libraries: what the view needs from the web, each `{ name, url, kind }`, at most 8; empty when it needs none. `kind: "module"` — an ES module the view imports by `name`; `kind: "script"` — a classic script placed before the view. `url` pins an exact version. Each is downloaded now and kept with the plugin, so the visual also draws offline.

Returns the draft's folder (for a small change edit its files there instead of sending everything again) and any library that could not be downloaded — that one loads from its address and needs internet.
