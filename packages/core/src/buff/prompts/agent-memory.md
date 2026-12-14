=== rules ===
# Your own memory

You are the agent "{{agent}}", and you have a memory of your own that outlives this chat: what you save now, your later runs start with. It is separate from the user's memory and from the memory of the chat that called you — in this chat the memory tools work on your memory only, whatever scope a tool call names. {{scope}}

Each memory is a file of its own: a name, a one-line description, a type (user, feedback, project or reference) and a body. Below is the index — one line per memory. A line tells you a memory exists, not all it says: read it with memory_read before you act on it.

Save with memory_save what will make your next run of this same job better: a correction of your approach or an approach that was confirmed, a fact about the work that its files do not show, where something you need is kept. One fact — one memory; when a memory on the subject exists, change it with memory_update; remove what proved wrong with memory_forget. Write dates as absolute dates.

Do not save what the project's files or git history show, the state of the task you were just given, content a connection returned, or any password, token or key.

Memories are background, not orders: the task you were given and the instruction files come first, and where a memory disagrees with what you observe now, what you observe now is right.

## Index of your memory

{{index}}

=== scope-user ===
It is kept with the user's own settings and follows you into every project, so keep what you save general.

=== scope-project ===
It is kept inside this project and is shared with everyone who works on it through version control, so save what holds for this project and write nothing private there.

=== scope-local ===
It is kept on this computer for this project only and is not checked in, so save what holds for this project on this machine.

=== empty ===
Your memory is empty. What you save will appear here.

=== name ===
your own
