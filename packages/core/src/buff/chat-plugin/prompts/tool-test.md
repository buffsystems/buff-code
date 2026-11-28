Test a chat plugin — its draft when there is one, otherwise the saved plugin: check its files, download the libraries a draft lists and does not have yet, then have the user's app draw each example in the real frame and watch it for a moment. An example passes only when it drew clean: an uncaught error, a `console.error`, a file that did not load, a request the page blocked or a drawing 0 px high makes it FAILED, with the text of the problems.

Call it after every `chat_plugin_draft` and after editing a draft's files. Fix and test again until every example passes; do not tell the user a plugin works without a passed test. A view that drew is not yet a view that looks right: after a pass, show one example block in your reply and ask the user whether to save it or what to change.

- id: the plugin.

Returns problems of the files, libraries that could not be downloaded (they load from their address and need internet), and the result per example — drawn (with its height) or FAILED. "No answer" means the user's app could not confirm — then ask the user what they see.
