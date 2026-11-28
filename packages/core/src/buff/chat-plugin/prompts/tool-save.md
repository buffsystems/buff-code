Save the draft of a chat plugin and switch it on in every chat. The user confirms in a dialog that shows its name, its blocks, when it is needed and the network hosts it loads from; the draft of a plugin that is already saved replaces it. Where it is kept is not your choice: for this project only when the setup conversation was opened inside a project, for all projects otherwise; an existing plugin is replaced where it already lives. Self-setup mode only.

Call it only when all three are true: the draft passed `chat_plugin_test`, you showed the user one of its example blocks in a reply, and the user said to save it. Never right after `chat_plugin_draft` or `chat_plugin_edit`. It fails when the plugin has no draft.

- id: the plugin.

Returns where it was saved — tell the user.
