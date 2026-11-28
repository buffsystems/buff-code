Open one of the user's own saved chat plugins for changing: its files are copied into a draft folder, and the saved plugin stays as it is until the user confirms the change through `chat_plugin_save`. The user is not asked. A draft of that plugin left from before is replaced by the fresh copy. A built-in plugin cannot be changed — make a new one with `chat_plugin_draft` under another id and other blocks. Self-setup mode only.

Call it when the user asked to change a plugin that is already saved, before you touch its files. A plugin that `chat_plugin_list` shows as a draft is not saved yet: edit that draft's files directly, or rewrite it with `chat_plugin_draft`.

- id: the plugin.

Returns the draft's folder and its files. Change them there with your file tools, then run `chat_plugin_test`.
